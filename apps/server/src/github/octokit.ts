import { Octokit } from '@octokit/rest';
import { STATUS_LABELS } from '@control-room/shared';
import { LABEL_COLORS, parseRepo, type GitHubClient, type IssueRef, type PrFile } from './types';

const GITHUB_REQUEST_TIMEOUT_MS = 60_000;

/** GitHub over a personal access token or a GitHub App's installation token (needs repo contents, issues, pull requests, checks). */
export class OctokitGitHub implements GitHubClient {
  readonly mode = 'live' as const;
  private octokit: Octokit;

  constructor(private token: string) {
    this.octokit = new Octokit({
      auth: token,
      userAgent: 'control-room',
      // A hung request would otherwise hold merges, cancels and deletes that wait for it.
      request: {
        fetch: (url: string, init: RequestInit = {}) => {
          const timeout = AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS);
          return fetch(url, {
            ...init,
            signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
          });
        },
      },
    });
  }

  async cloneUrl(repo: string) {
    const { owner, repo: name } = parseRepo(repo);
    return `https://x-access-token:${this.token}@github.com/${owner}/${name}.git`;
  }

  async getRepo(repo: string) {
    const { data } = await this.octokit.repos.get(parseRepo(repo));
    return { defaultBranch: data.default_branch, url: data.html_url };
  }

  async ensureLabels(repo: string) {
    const r = parseRepo(repo);
    const existing = new Set(
      (await this.octokit.paginate(this.octokit.issues.listLabelsForRepo, { ...r, per_page: 100 })).map(
        (l) => l.name,
      ),
    );
    for (const name of STATUS_LABELS) {
      if (existing.has(name)) continue;
      await this.octokit.issues.createLabel({ ...r, name, ...LABEL_COLORS[name]! });
    }
  }

  async createIssue(
    repo: string,
    input: { title: string; body: string; labels: string[] },
  ): Promise<IssueRef> {
    const { data } = await this.octokit.issues.create({ ...parseRepo(repo), ...input });
    return { number: data.number, url: data.html_url };
  }

  async setStatusLabel(repo: string, issue: number, label: string | null) {
    const r = parseRepo(repo);
    const { data } = await this.octokit.issues.listLabelsOnIssue({ ...r, issue_number: issue });
    const keep = data.map((l) => l.name).filter((n) => !(STATUS_LABELS as readonly string[]).includes(n));
    await this.octokit.issues.setLabels({
      ...r,
      issue_number: issue,
      labels: label ? [...keep, label] : keep,
    });
  }

  async comment(repo: string, issueOrPr: number, body: string) {
    await this.octokit.issues.createComment({ ...parseRepo(repo), issue_number: issueOrPr, body });
  }

  async closeIssue(repo: string, issue: number) {
    await this.octokit.issues.update({ ...parseRepo(repo), issue_number: issue, state: 'closed' });
  }

  async createPullRequest(repo: string, input: { head: string; base: string; title: string; body: string }) {
    const { data } = await this.octokit.pulls.create({ ...parseRepo(repo), ...input });
    return { number: data.number, url: data.html_url };
  }

  async findPullRequest(repo: string, head: string): Promise<IssueRef | null> {
    const r = parseRepo(repo);
    const { data } = await this.octokit.pulls.list({ ...r, head: `${r.owner}:${head}`, state: 'open' });
    const pr = data[0];
    return pr ? { number: pr.number, url: pr.html_url } : null;
  }

  async getPullRequestFiles(repo: string, pr: number): Promise<PrFile[]> {
    const files = await this.octokit.paginate(this.octokit.pulls.listFiles, {
      ...parseRepo(repo),
      pull_number: pr,
      per_page: 100,
    });
    return files.map((f) => ({
      filename: f.filename,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      patch: f.patch,
    }));
  }

  async getChecks(repo: string, pr: number) {
    const r = parseRepo(repo);
    const { data: p } = await this.octokit.pulls.get({ ...r, pull_number: pr });
    const { data } = await this.octokit.checks.listForRef({ ...r, ref: p.head.sha, per_page: 100 });
    const runs = data.check_runs;
    if (runs.length === 0) return { state: 'none' as const, summary: 'No CI checks' };
    const pending = runs.filter((c) => c.status !== 'completed');
    const failed = runs.filter(
      (c) => c.status === 'completed' && !['success', 'neutral', 'skipped'].includes(c.conclusion ?? ''),
    );
    if (failed.length)
      return { state: 'failure' as const, summary: `Failed: ${failed.map((c) => c.name).join(', ')}` };
    if (pending.length)
      return { state: 'pending' as const, summary: `Running: ${pending.map((c) => c.name).join(', ')}` };
    return { state: 'success' as const, summary: `${runs.length} checks passed` };
  }

  async mergePullRequest(repo: string, pr: number, title: string) {
    try {
      const { data } = await this.octokit.pulls.merge({
        ...parseRepo(repo),
        pull_number: pr,
        merge_method: 'squash',
        commit_title: title,
      });
      if (data.merged) return { merged: true, message: data.message };
      return this.mergeFailure(repo, pr, data.message);
    } catch (e) {
      const status = (e as { status?: number }).status;
      return this.mergeFailure(repo, pr, (e as Error).message, status === 405 || status === 409);
    }
  }

  private async mergeFailure(repo: string, pr: number, message: string, mayConflict = true) {
    if (!mayConflict) return { merged: false, message, needsYou: true };
    // Only confirmed conflicts are useful developer work; protection, auth and API failures need you.
    const pull = await this.octokit.pulls.get({ ...parseRepo(repo), pull_number: pr }).catch(() => null);
    const conflict = pull?.data.mergeable === false && pull.data.mergeable_state === 'dirty';
    return { merged: false, message, needsYou: !conflict };
  }

  /** A formal review. GitHub refuses one from the account that opened the PR. */
  async reviewPullRequest(repo: string, pr: number, verdict: 'approve' | 'request_changes', body: string) {
    await this.octokit.pulls.createReview({
      ...parseRepo(repo),
      pull_number: pr,
      event: verdict === 'approve' ? 'APPROVE' : 'REQUEST_CHANGES',
      body,
    });
  }

  async dismissReviews(repo: string, pr: number, logins: string[], message: string) {
    const r = { ...parseRepo(repo), pull_number: pr };
    const reviews = await this.octokit.paginate(this.octokit.pulls.listReviews, { ...r, per_page: 100 });
    for (const login of logins) {
      // Oldest first. An approval replaces the same account's earlier request; a comment doesn't.
      const own = reviews.filter((v) => v.user?.login === login && v.state !== 'COMMENTED');
      if (own.at(-1)?.state === 'APPROVED') continue;
      for (const v of own)
        if (v.state === 'CHANGES_REQUESTED')
          await this.octokit.pulls.dismissReview({ ...r, review_id: v.id, message });
    }
  }

  async closePullRequest(repo: string, pr: number) {
    await this.octokit.pulls.update({ ...parseRepo(repo), pull_number: pr, state: 'closed' });
  }
}
