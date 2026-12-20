import type { AgentRole } from './types';

/**
 * GitHub Apps give agents their own identity on GitHub (`your-reviewer[bot]`). One App can be
 * shared by several agents. Agents without one act through the server's GITHUB_TOKEN.
 */
export interface GitHubApp {
  id: string;
  /** GitHub's numeric App ID. */
  appId: string;
  name: string;
  /** The bot posts as `<slug>[bot]`. */
  slug: string;
  /** The App's page on GitHub. */
  url: string;
  /** Account that owns the App. */
  owner: string;
  createdAt: string;
  updatedAt: string;
}

/** An agent of the auto-created team, as listed in Staff. */
export interface DefaultAgent {
  role: AgentRole;
  name: string;
  githubAppId: string | null;
  /** Projects where this agent is on the team now. */
  projectIds: string[];
}

export type GitHubAppTest =
  | { ok: true; accounts: string[]; missingRepos: string[]; missingPermissions: string[] }
  | { ok: false; error: string };

/** GitHub's limit. */
export const GITHUB_APP_NAME_MAX = 34;

type Level = 'read' | 'write';
export type GitHubAppPermissions = Partial<
  Record<'contents' | 'issues' | 'pull_requests' | 'workflows' | 'metadata', Level>
>;

const ROLE_PERMISSIONS: Record<AgentRole, GitHubAppPermissions> = {
  planner: { issues: 'write' },
  // GitHub refuses pushes that touch .github/workflows without `workflows`.
  developer: { contents: 'write', issues: 'write', pull_requests: 'write', workflows: 'write' },
  qa: { contents: 'read', pull_requests: 'write' },
  reviewer: { contents: 'read', pull_requests: 'write' },
};

/** The least an App needs for every role that uses it. */
export function githubAppPermissions(roles: readonly AgentRole[]): GitHubAppPermissions {
  const all: GitHubAppPermissions = { metadata: 'read' };
  for (const role of roles)
    for (const [k, v] of Object.entries(ROLE_PERMISSIONS[role]) as [keyof GitHubAppPermissions, Level][])
      if (all[k] !== 'write') all[k] = v;
  return all;
}

export const botLogin = (app: Pick<GitHubApp, 'slug'>) => `${app.slug}[bot]`;
