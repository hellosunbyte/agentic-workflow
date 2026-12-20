/**
 * What the app needs from GitHub. Implemented by OctokitGitHub (live), FakeGitHub (offline) and
 * LocalGitHub (a repository directory on this machine); RoutingGitHub picks one per `repo`.
 */
export interface GitHubClient {
  readonly mode: 'live' | 'fake' | 'local';
  /** URL git can clone/push with (token embedded for live private repos). Never logged. */
  cloneUrl(repo: string): Promise<string>;
  getRepo(repo: string): Promise<{ defaultBranch: string; url: string }>;
  ensureLabels(repo: string): Promise<void>;

  createIssue(repo: string, input: { title: string; body: string; labels: string[] }): Promise<IssueRef>;
  /** Replaces the issue's status label (ready, in-progress, …); null removes all status labels. */
  setStatusLabel(repo: string, issue: number, label: string | null): Promise<void>;
  comment(repo: string, issueOrPr: number, body: string): Promise<void>;
  closeIssue(repo: string, issue: number): Promise<void>;

  createPullRequest(
    repo: string,
    input: { head: string; base: string; title: string; body: string },
  ): Promise<IssueRef>;
  /** Existing open PR for a branch, if any (developer re-runs push to the same branch). */
  findPullRequest(repo: string, head: string): Promise<IssueRef | null>;
  getPullRequestFiles(repo: string, pr: number): Promise<PrFile[]>;
  /** Combined CI state for the PR head; `none` when the repo has no CI. */
  getChecks(
    repo: string,
    pr: number,
  ): Promise<{ state: 'success' | 'failure' | 'pending' | 'none'; summary: string }>;
  /** `needsYou`: only the user can unblock it (e.g. uncommitted changes in a local folder). */
  mergePullRequest(
    repo: string,
    pr: number,
    title: string,
  ): Promise<{ merged: boolean; message: string; needsYou?: boolean }>;
  closePullRequest(repo: string, pr: number): Promise<void>;
  /** Withdraws the "changes requested" reviews these accounts still have open. Only GitHub has reviews. */
  dismissReviews?(repo: string, pr: number, logins: string[], message: string): Promise<void>;
}

/** A merge only the user can unblock; the merge gate asks them instead of reworking the PR. */
export class MergeBlockedError extends Error {
  readonly needsYou = true;
}

export interface IssueRef {
  number: number;
  url: string;
}

export interface PrFile {
  filename: string;
  status: 'added' | 'modified' | 'removed' | 'renamed' | string;
  additions: number;
  deletions: number;
  /** Unified diff for the file; may be missing for big/binary files. */
  patch?: string;
}

export const LABEL_COLORS: Record<string, { color: string; description: string }> = {
  ready: { color: '6e6e6e', description: 'Control Room: ready to be picked up' },
  'in-progress': { color: '4c9aff', description: 'Control Room: an agent is coding it' },
  'in-review': { color: 'e8a33d', description: 'Control Room: in QA or code review' },
  'needs-decision': { color: 'ff6f4e', description: 'Control Room: waiting for a human decision' },
  done: { color: '3cc47c', description: 'Control Room: merged' },
};

export function parseRepo(repo: string): { owner: string; repo: string } {
  const [owner, name] = repo.split('/');
  if (!owner || !name) throw new Error(`Invalid repo "${repo}", expected owner/name`);
  return { owner, repo: name };
}
