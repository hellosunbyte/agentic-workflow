import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STATUS_LABELS } from '@control-room/shared';
import { git } from '../lib/git';
import { MergeBlockedError, type GitHubClient, type IssueRef, type PrFile } from './types';

export interface TrackedIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  state: 'open' | 'closed';
  comments: string[];
  pr?: { head: string; base: string; merged: boolean };
}

export interface TrackedRepoState {
  next: number;
  issues: TrackedIssue[];
}

/**
 * Issues, labels and PRs kept in a JSON file per repository, on top of a real git repository
 * the agents clone and push to. Shared by FakeGitHub (a bare repo under DATA_DIR) and
 * LocalGitHub (the user's own repository directory).
 */
export abstract class JsonTrackedGitHub implements GitHubClient {
  abstract readonly mode: GitHubClient['mode'];
  /** Repository holding the branches (bare or not); diffs run here. */
  protected abstract gitDir(repo: string): string;
  protected abstract stateFile(repo: string): string;
  /** Pseudo URL for an issue or PR (there are no web pages). */
  protected abstract link(repo: string, kind: 'issues' | 'pull', n: number): string;
  /** Makes the squash commit checked out in `clone` (its HEAD) the new tip of `base`. */
  protected abstract publishMerge(repo: string, clone: string, base: string, pr: number): Promise<void>;

  abstract cloneUrl(repo: string): Promise<string>;
  abstract getRepo(repo: string): Promise<{ defaultBranch: string; url: string }>;
  abstract getChecks(
    repo: string,
    pr: number,
  ): Promise<{ state: 'success' | 'failure' | 'pending' | 'none'; summary: string }>;

  private cache = new Map<string, TrackedRepoState>();

  /** One shared state object per repo, so concurrent agents never save stale copies. */
  protected load(repo: string): TrackedRepoState {
    let state = this.cache.get(repo);
    if (!state) {
      const f = this.stateFile(repo);
      state = fs.existsSync(f)
        ? (JSON.parse(fs.readFileSync(f, 'utf8')) as TrackedRepoState)
        : { next: 1, issues: [] };
      this.cache.set(repo, state);
    }
    return state;
  }

  protected save(repo: string, s: TrackedRepoState) {
    fs.mkdirSync(path.dirname(this.stateFile(repo)), { recursive: true });
    fs.writeFileSync(this.stateFile(repo), JSON.stringify(s, null, 2));
  }

  protected issue(repo: string, n: number, s = this.load(repo)) {
    const i = s.issues.find((x) => x.number === n);
    if (!i) throw new Error(`#${n} not found in ${repo}`);
    return { s, i };
  }

  async ensureLabels(_repo: string) {}

  async createIssue(
    repo: string,
    input: { title: string; body: string; labels: string[] },
  ): Promise<IssueRef> {
    const s = this.load(repo);
    const number = s.next++;
    s.issues.push({ number, ...input, state: 'open', comments: [] });
    this.save(repo, s);
    return { number, url: this.link(repo, 'issues', number) };
  }

  async setStatusLabel(repo: string, n: number, label: string | null) {
    const { s, i } = this.issue(repo, n);
    i.labels = i.labels.filter((l) => !(STATUS_LABELS as readonly string[]).includes(l));
    if (label) i.labels.push(label);
    this.save(repo, s);
  }

  async comment(repo: string, n: number, body: string) {
    const { s, i } = this.issue(repo, n);
    i.comments.push(body);
    this.save(repo, s);
  }

  async closeIssue(repo: string, n: number) {
    const { s, i } = this.issue(repo, n);
    i.state = 'closed';
    this.save(repo, s);
  }

  async createPullRequest(repo: string, input: { head: string; base: string; title: string; body: string }) {
    const s = this.load(repo);
    const number = s.next++;
    s.issues.push({
      number,
      title: input.title,
      body: input.body,
      labels: [],
      state: 'open',
      comments: [],
      pr: { head: input.head, base: input.base, merged: false },
    });
    this.save(repo, s);
    return { number, url: this.link(repo, 'pull', number) };
  }

  async findPullRequest(repo: string, head: string) {
    const pr = this.load(repo).issues.find((i) => i.pr?.head === head && i.state === 'open');
    return pr ? { number: pr.number, url: this.link(repo, 'pull', pr.number) } : null;
  }

  async getPullRequestFiles(repo: string, n: number): Promise<PrFile[]> {
    const { i } = this.issue(repo, n);
    if (!i.pr) throw new Error(`#${n} is not a PR`);
    const dir = this.gitDir(repo);
    const range = `${i.pr.base}...${i.pr.head}`;
    const numstat = await git(['diff', '--numstat', range], dir);
    const names = await git(['diff', '--name-status', range], dir);
    const statusOf = new Map(
      names
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [st, ...rest] = l.split('\t');
          return [rest.at(-1)!, st!];
        }),
    );
    const files: PrFile[] = [];
    for (const line of numstat.split('\n').filter(Boolean)) {
      const [add, del, filename] = line.split('\t') as [string, string, string];
      const st = statusOf.get(filename) ?? 'M';
      files.push({
        filename,
        status: st.startsWith('A')
          ? 'added'
          : st.startsWith('D')
            ? 'removed'
            : st.startsWith('R')
              ? 'renamed'
              : 'modified',
        additions: Number(add) || 0,
        deletions: Number(del) || 0,
        patch: await git(['diff', range, '--', filename], dir),
      });
    }
    return files;
  }

  /** Squash-merges in a throwaway clone, then hands the commit to publishMerge. */
  async mergePullRequest(repo: string, n: number, title: string) {
    const { s, i } = this.issue(repo, n);
    if (!i.pr || i.state !== 'open') return { merged: false, message: 'Not an open PR', needsYou: true };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-merge-'));
    try {
      await git(['clone', '--quiet', '--branch', i.pr.base, this.gitDir(repo), tmp]);
      await git(['fetch', '--quiet', 'origin', i.pr.head], tmp);
      await git(['merge', '--squash', 'FETCH_HEAD'], tmp);
      if (await git(['diff', '--cached', '--name-only'], tmp)) {
        await git(['commit', '--quiet', '-m', `${title} (#${n})`], tmp);
        await this.publishMerge(repo, tmp, i.pr.base, n);
      }
    } catch (e) {
      const conflicts = await git(['diff', '--name-only', '--diff-filter=U'], tmp).catch(() => '');
      return {
        merged: false,
        message: (e as Error).message,
        needsYou: !conflicts || e instanceof MergeBlockedError,
      };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    i.pr.merged = true;
    i.state = 'closed';
    this.save(repo, s);
    return { merged: true, message: 'Merged' };
  }

  async closePullRequest(repo: string, n: number) {
    await this.closeIssue(repo, n);
  }

  /** Test helper. */
  snapshot(repo: string) {
    return this.load(repo);
  }
}
