import { isLocalRepo } from '@control-room/shared';
import type { GitHubClient } from './types';

/**
 * Sends each call to the local-folder client when `repo` is an absolute path, and to the
 * configured GitHub client (live or fake) otherwise. The rest of the app only sees one client.
 */
export class RoutingGitHub implements GitHubClient {
  constructor(
    readonly remote: GitHubClient,
    readonly local: GitHubClient,
  ) {}

  get mode() {
    return this.remote.mode;
  }

  private for(repo: string) {
    return isLocalRepo(repo) ? this.local : this.remote;
  }

  cloneUrl: GitHubClient['cloneUrl'] = (repo) => this.for(repo).cloneUrl(repo);
  getRepo: GitHubClient['getRepo'] = (repo) => this.for(repo).getRepo(repo);
  ensureLabels: GitHubClient['ensureLabels'] = (repo) => this.for(repo).ensureLabels(repo);
  createIssue: GitHubClient['createIssue'] = (repo, input) => this.for(repo).createIssue(repo, input);
  setStatusLabel: GitHubClient['setStatusLabel'] = (repo, issue, label) =>
    this.for(repo).setStatusLabel(repo, issue, label);
  comment: GitHubClient['comment'] = (repo, n, body) => this.for(repo).comment(repo, n, body);
  closeIssue: GitHubClient['closeIssue'] = (repo, issue) => this.for(repo).closeIssue(repo, issue);
  createPullRequest: GitHubClient['createPullRequest'] = (repo, input) =>
    this.for(repo).createPullRequest(repo, input);
  findPullRequest: GitHubClient['findPullRequest'] = (repo, head) =>
    this.for(repo).findPullRequest(repo, head);
  getPullRequestFiles: GitHubClient['getPullRequestFiles'] = (repo, pr) =>
    this.for(repo).getPullRequestFiles(repo, pr);
  getChecks: GitHubClient['getChecks'] = (repo, pr) => this.for(repo).getChecks(repo, pr);
  mergePullRequest: GitHubClient['mergePullRequest'] = (repo, pr, title) =>
    this.for(repo).mergePullRequest(repo, pr, title);
  closePullRequest: GitHubClient['closePullRequest'] = (repo, pr) =>
    this.for(repo).closePullRequest(repo, pr);
  dismissReviews: NonNullable<GitHubClient['dismissReviews']> = async (repo, pr, logins, message) =>
    this.for(repo).dismissReviews?.(repo, pr, logins, message);
}
