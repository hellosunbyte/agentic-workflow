import { createPrivateKey, createSign } from 'node:crypto';
import { isLocalRepo, type Agent, type GitHubApp, type Project } from '@control-room/shared';
import type { Store } from '../db/store';
import { GitError } from '../lib/git';
import type { Secrets } from '../lib/secrets';
import { OctokitGitHub } from './octokit';
import { parseRepo, type GitHubClient } from './types';

const API = 'https://api.github.com';
const TIMEOUT_MS = 30_000;
/** Installation tokens last an hour; stop using one this long before it ends. */
const EXPIRY_MARGIN_MS = 10 * 60_000;

export class GitHubAppError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

export interface AppInfo {
  appId: string;
  name: string;
  slug: string;
  url: string;
  owner: string;
  permissions: Record<string, string>;
}

/** A GitHub client that acts as a bot, which can also leave formal reviews. */
export interface BotClient extends GitHubClient {
  reviewPullRequest(
    repo: string,
    pr: number,
    verdict: 'approve' | 'request_changes',
    body: string,
  ): Promise<void>;
}

/** How one agent acts on GitHub when it has its own App. */
export interface Bot {
  client: BotClient;
  /** For commits and pushes; handed to git through its environment, so it is never saved on disk. */
  git: { name: string; email: string; pushUrl: string };
}

/** Picks the identity an agent acts with; null = the shared account. */
export interface AgentIdentities {
  for(agent: Agent | null, project: Project): Promise<Bot | null>;
  /** GitHub turned the agent's bot away; the shared account is about to do the action instead. */
  refused(agent: Agent, project: Project, error: Error): void;
}

/** Whether GitHub said no to the account itself, so nothing happened and another account may try. */
function isRefusal(e: unknown): e is Error {
  if (e instanceof GitError)
    return /error: 40[13]\b|authentication failed|permission to .* denied|write access to repository not granted|refusing to allow|repository not found/i.test(
      e.stderr,
    );
  return e instanceof Error && [401, 403, 404].includes((e as { status?: number }).status ?? 0);
}

/** Does something as the agent's bot, or as the shared account (null) without one or if GitHub refuses it. */
export async function actAs<T>(
  identities: AgentIdentities | undefined,
  agent: Agent | null,
  project: Project,
  action: (bot: Bot | null) => Promise<T>,
): Promise<T> {
  const bot = (await identities?.for(agent, project)) ?? null;
  if (!bot) return action(null);
  try {
    return await action(bot);
  } catch (e) {
    if (!isRefusal(e)) throw e;
    identities!.refused(agent!, project, e);
    return action(null);
  }
}

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** The short-lived token an App signs with its private key to identify itself. */
export function appJwt(appId: string, privateKey: string, now = Date.now()): string {
  const s = Math.floor(now / 1000);
  // Backdated a minute for clock drift; GitHub allows a lifetime of at most 10 minutes.
  const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: s - 60, exp: s + 8 * 60, iss: appId })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(privateKey, 'base64url')}`;
}

export function isRsaPrivateKey(pem: string): boolean {
  try {
    return createPrivateKey(pem).asymmetricKeyType === 'rsa';
  } catch {
    return false;
  }
}

async function request<T>(
  path: string,
  opts: { method?: string; token?: string; body?: object } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'control-room',
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new GitHubAppError(`Could not reach GitHub: ${(e as Error).message}`);
  }
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new GitHubAppError(data.message ?? `GitHub answered ${res.status}`, res.status);
  return data as T;
}

interface RawApp {
  id: number;
  name: string;
  slug: string;
  html_url: string;
  owner?: { login?: string } | null;
  permissions?: Record<string, string>;
}

const toInfo = (a: RawApp): AppInfo => ({
  appId: String(a.id),
  name: a.name,
  slug: a.slug,
  url: a.html_url,
  owner: a.owner?.login ?? '',
  permissions: a.permissions ?? {},
});

/** Looks up an App with its key, which also proves the two belong together. */
export async function fetchApp(appId: string, privateKey: string): Promise<AppInfo> {
  return toInfo(await request<RawApp>('/app', { token: appJwt(appId, privateKey) }));
}

/** Last step of GitHub's "create from a manifest" flow: swaps the one-time code for the App and its key. */
export async function convertManifest(code: string): Promise<{ info: AppInfo; privateKey: string }> {
  const data = await request<RawApp & { pem: string }>(
    `/app-manifests/${encodeURIComponent(code)}/conversions`,
    { method: 'POST' },
  );
  return { info: toInfo(data), privateKey: data.pem };
}

interface Installation {
  id: number;
  account?: { login?: string } | null;
  /** What the account has accepted, which can lag behind what the App asks for. */
  permissions?: Record<string, string>;
}

function findInstallation(repo: string, token: string) {
  const r = parseRepo(repo);
  return request<Installation>(
    `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}/installation`,
    { token },
  ).catch((e: GitHubAppError) => {
    if (e.status === 404) return null;
    throw e;
  });
}

/** Saved Apps, and the installation tokens made from them. */
export class GitHubApps implements AgentIdentities {
  private tokens = new Map<string, { token: string; expires: number }>();
  private botIds = new Map<string, number>();
  private lastProblem = new Map<string, string>();

  constructor(
    private store: Store,
    private secrets: Secrets,
    /** Apps only exist on the real GitHub; offline mode keeps the stand-in. */
    private live: boolean,
  ) {}

  private jwt(app: GitHubApp): string {
    let key: string;
    try {
      key = this.secrets.decrypt(this.store.getGitHubAppKey(app.id));
    } catch {
      throw new GitHubAppError(
        `The saved private key for ${app.name} can't be read (secret key changed?); add the App again`,
      );
    }
    return appJwt(app.appId, key);
  }

  /** Drops cached tokens, e.g. after the App was reinstalled or its permissions changed. */
  forget(id: string) {
    for (const k of this.tokens.keys()) if (k.startsWith(`${id}:`)) this.tokens.delete(k);
    for (const k of this.lastProblem.keys()) if (k.startsWith(`${id}:`)) this.lastProblem.delete(k);
  }

  private problem(key: string, agent: Agent, project: Project, message: string) {
    if (this.lastProblem.get(key) === message) return;
    this.lastProblem.set(key, message);
    this.store.addEvent({
      projectId: project.id,
      agentId: agent.id,
      type: 'github.error',
      message: `${agent.name} is using the shared GitHub account: ${message}`,
    });
  }

  refused(agent: Agent, project: Project, error: Error) {
    const app = this.store.githubAppFor(agent);
    if (!app) return;
    // A new token picks up permissions accepted since this one was made.
    this.tokens.delete(this.tokenKey(app, project.repo));
    const why = error instanceof GitError ? error.stderr.trim() : error.message;
    this.problem(
      `${app.id}:${agent.id}:${project.id}:refused`,
      agent,
      project,
      `GitHub refused ${app.name} (${why.replace(/\s+/g, ' ').slice(0, 300)}). Press Test in Staff → GitHub`,
    );
  }

  private tokenKey(app: GitHubApp, repo: string) {
    return `${app.id}:${app.updatedAt}:${repo}`;
  }

  /** A token limited to this one repository. */
  private async token(app: GitHubApp, repo: string): Promise<string> {
    const cacheKey = this.tokenKey(app, repo);
    const cached = this.tokens.get(cacheKey);
    if (cached && cached.expires - EXPIRY_MARGIN_MS > Date.now()) return cached.token;
    const jwt = this.jwt(app);
    const installation = await findInstallation(repo, jwt);
    if (!installation) throw new GitHubAppError(`${app.name} is not installed on ${repo}`, 404);
    const made = await request<{ token: string; expires_at: string }>(
      `/app/installations/${installation.id}/access_tokens`,
      { method: 'POST', token: jwt, body: { repositories: [parseRepo(repo).repo] } },
    );
    this.tokens.set(cacheKey, { token: made.token, expires: Date.parse(made.expires_at) });
    return made.token;
  }

  /** GitHub links commits to the bot through this address. */
  private async email(app: GitHubApp, token: string): Promise<string> {
    const login = `${app.slug}[bot]`;
    if (!this.botIds.has(app.slug)) {
      const user = await request<{ id: number }>(`/users/${encodeURIComponent(login)}`, { token }).catch(
        () => null,
      );
      if (user) this.botIds.set(app.slug, user.id);
    }
    const id = this.botIds.get(app.slug);
    return `${id ? `${id}+` : ''}${login}@users.noreply.github.com`;
  }

  /**
   * An App that can't be used (not installed, key revoked) must not stop the project: the agent
   * acts through the shared account and the activity log says why, once per problem.
   */
  async for(agent: Agent | null, project: Project): Promise<Bot | null> {
    if (!this.live || !agent || isLocalRepo(project.repo)) return null;
    const app = this.store.githubAppFor(agent);
    if (!app) return null;
    const key = `${app.id}:${agent.id}:${project.id}`;
    try {
      const token = await this.token(app, project.repo);
      const client = new OctokitGitHub(token);
      const git = {
        name: agent.name,
        email: await this.email(app, token),
        pushUrl: await client.cloneUrl(project.repo),
      };
      this.lastProblem.delete(key);
      return { client, git };
    } catch (e) {
      this.problem(key, agent, project, (e as Error).message);
      return null;
    }
  }

  /** `granted`: the permissions accepted where the App is used, or everywhere if no project uses it yet. */
  async inspect(app: GitHubApp, repos: string[]) {
    this.forget(app.id);
    const jwt = this.jwt(app);
    const installations = await request<Installation[]>('/app/installations?per_page=100', { token: jwt });
    const missingRepos: string[] = [];
    const used: Installation[] = [];
    for (const repo of repos) {
      const found = await findInstallation(repo, jwt);
      if (found) used.push(found);
      else missingRepos.push(repo);
    }
    return {
      granted: (used.length ? used : installations).map((i) => i.permissions ?? {}),
      accounts: installations.map((i) => i.account?.login).filter((l): l is string => !!l),
      missingRepos,
    };
  }
}
