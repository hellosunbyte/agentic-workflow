import type { Config } from '../config';
import { FakeGitHub } from './fake';
import { LocalGitHub } from './local';
import { OctokitGitHub } from './octokit';
import { RoutingGitHub } from './routing';
import type { GitHubClient } from './types';

/** Local-folder projects (absolute path) go to LocalGitHub, owner/name ones to GitHub. */
export function createGitHub(config: Config): GitHubClient {
  return new RoutingGitHub(createRemote(config), new LocalGitHub(config.dataDir));
}

function createRemote(config: Config): GitHubClient {
  if (config.GITHUB_MODE === 'fake') return new FakeGitHub(config.dataDir);
  if (config.GITHUB_TOKEN) return new OctokitGitHub(config.GITHUB_TOKEN);
  // Let the app start without a token; every GitHub call explains what's missing.
  return new Proxy({ mode: 'live' } as GitHubClient, {
    get(target, prop) {
      if (prop === 'mode') return target.mode;
      if (prop === 'then') return undefined;
      return async () => {
        throw new Error(
          'GITHUB_TOKEN is not set. Add it to .env (or use GITHUB_MODE=fake for a local demo).',
        );
      };
    },
  });
}

export { FakeGitHub } from './fake';
export { LocalGitHub } from './local';
export { RoutingGitHub } from './routing';
export { actAs, GitHubApps, type AgentIdentities, type Bot } from './apps';
export { Tracker, issueBody } from './tracker';
export type { GitHubClient, PrFile, IssueRef } from './types';
