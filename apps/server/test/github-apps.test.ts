import { createVerify, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { githubAppPermissions, type Agent } from '@control-room/shared';
import { buildApp } from '../src/app';
import { githubAppsFor, secretsFor } from '../src/context';
import { createEngine } from '../src/engine';
import { FakeGitHub, Tracker, type AgentIdentities, type Bot, type GitHubClient } from '../src/github';
import { appJwt } from '../src/github/apps';
import { OctokitGitHub } from '../src/github/octokit';
import { git } from '../src/lib/git';
import { MockProvider } from '../src/providers/mock';
import { MergeGate } from '../src/workflow/merge-gate';
import { testContext } from './helpers';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
});

const rawApp = {
  id: 42,
  name: 'Acme Dev',
  slug: 'acme-dev',
  html_url: 'https://github.com/apps/acme-dev',
  owner: { login: 'acme' },
  permissions: {
    metadata: 'read',
    contents: 'write',
    issues: 'write',
    pull_requests: 'write',
    workflows: 'write',
  },
};

/** A stand-in for api.github.com. `installed`: repos the App can reach. */
function mockGitHub(installed: string[] = ['me/repo'], accepted: object = rawApp.permissions) {
  const calls: { path: string; method: string; auth: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const p = new URL(url).pathname;
      const headers = new Headers(init.headers);
      calls.push({
        path: p,
        method: init.method ?? 'GET',
        auth: headers.get('authorization') ?? '',
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (p === '/app') return json(rawApp);
      if (p === '/app-manifests/good/conversions') return json({ ...rawApp, pem: privateKey }, 201);
      if (p === '/app/installations')
        return json(installed.length ? [{ id: 7, account: { login: 'me' }, permissions: accepted }] : []);
      const repo = /^\/repos\/(.+)\/installation$/.exec(p)?.[1];
      if (repo)
        return installed.includes(repo)
          ? json({ id: 7, permissions: accepted })
          : json({ message: 'Not Found' }, 404);
      if (p === '/app/installations/7/access_tokens')
        return json({ token: 'ghs_bot', expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
      if (p.startsWith('/users/')) return json({ id: 99 });
      return json({ message: 'Not Found' }, 404);
    }),
  );
  return calls;
}

async function setup(env: Record<string, string> = {}) {
  const ctx = testContext({ SECRETS_KEY: 'test-secret', GITHUB_MODE: 'live', ...env });
  const app = await buildApp(ctx);
  const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, payload });
  return { ctx, app, send };
}

afterEach(() => vi.unstubAllGlobals());

describe('App credentials', () => {
  it('signs a short-lived RS256 token', () => {
    const [head, body, sig] = appJwt('42', privateKey, 1_000_000_000).split('.') as [string, string, string];
    expect(
      createVerify('RSA-SHA256').update(`${head}.${body}`).verify(publicKey, Buffer.from(sig, 'base64url')),
    ).toBe(true);
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    expect(claims.iss).toBe('42');
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
  });

  it('asks only for what the roles need', () => {
    expect(githubAppPermissions(['reviewer'])).toEqual({
      metadata: 'read',
      contents: 'read',
      pull_requests: 'write',
    });
    expect(githubAppPermissions(['developer', 'reviewer']).contents).toBe('write');
    expect(githubAppPermissions(['reviewer', 'developer']).contents).toBe('write');
  });
});

describe('GitHub Apps API', () => {
  it('saves an existing App encrypted, connects it and protects it while in use', async () => {
    mockGitHub();
    const { ctx, app, send } = await setup();
    const res = await send('POST', '/api/github-apps', {
      appId: '42',
      privateKey,
      assignTo: { role: 'developer', name: 'Nova' },
    });
    expect(res.statusCode).toBe(201);
    const saved = res.json();
    expect(saved).toMatchObject({ slug: 'acme-dev', owner: 'acme' });
    expect((await app.inject('/api/github-apps')).body).not.toContain('PRIVATE KEY');
    const stored = ctx.store.getGitHubAppKey(saved.id);
    expect(stored).not.toContain('PRIVATE KEY');
    expect(secretsFor(ctx).decrypt(stored)).toBe(privateKey.trim());

    const defaults = (await app.inject('/api/staff/defaults')).json();
    expect(defaults.map((a: { name: string }) => a.name)).toEqual([
      'Atlas',
      'Nova',
      'Rio',
      'Kai',
      'Vera',
      'Sage',
    ]);
    expect(defaults[1].githubAppId).toBe(saved.id);

    const again = await send('POST', '/api/github-apps', { appId: '42', privateKey });
    expect(again.json().id).toBe(saved.id);

    expect((await send('DELETE', `/api/github-apps/${saved.id}`)).statusCode).toBe(409);
    await send('PUT', '/api/staff/defaults', { role: 'developer', name: 'Nova', githubAppId: null });
    expect((await send('DELETE', `/api/github-apps/${saved.id}`)).statusCode).toBe(204);
  });

  it('rejects bad keys, unknown agents and unknown Apps', async () => {
    mockGitHub();
    const { send } = await setup();
    const bad = await send('POST', '/api/github-apps', { appId: '42', privateKey: 'nope' });
    expect(bad.statusCode).toBe(400);
    const put = (body: object) => send('PUT', '/api/staff/defaults', body);
    expect((await put({ role: 'qa', name: 'Nobody', githubAppId: null })).statusCode).toBe(404);
    expect((await put({ role: 'qa', name: 'Vera', githubAppId: 'gha_x' })).statusCode).toBe(400);
  });

  it('creates an App through GitHub and accepts the redirect only once', async () => {
    mockGitHub();
    const { ctx, app, send } = await setup();
    const staff = (
      await send('POST', '/api/staff', { name: 'Ada', role: 'reviewer', engine: 'claude' })
    ).json();
    const start = (
      await send('POST', '/api/github-apps/manifest', {
        name: 'Acme Dev',
        organization: 'acme',
        roles: ['reviewer'],
        origin: 'http://127.0.0.1:5173',
        assignTo: { staffId: staff.id },
      })
    ).json();
    expect(start.action).toMatch(/^https:\/\/github\.com\/organizations\/acme\/settings\/apps\/new\?state=/);
    expect(start.manifest).toMatchObject({
      public: false,
      redirect_url: 'http://127.0.0.1:5173/api/github-apps/callback',
      default_permissions: { contents: 'read', pull_requests: 'write' },
    });
    const state = new URL(start.action).searchParams.get('state')!;

    const forged = await app.inject('/api/github-apps/callback?code=good&state=guess');
    expect(forged.headers.location).toContain('/staff/github?error=');
    expect(ctx.store.listGitHubApps()).toHaveLength(0);

    const url = `/api/github-apps/callback?code=good&state=${state}`;
    expect((await app.inject(url)).headers.location).toBe(
      'https://github.com/apps/acme-dev/installations/new',
    );
    expect(ctx.store.getStaff(staff.id)!.githubAppId).toBe(ctx.store.listGitHubApps()[0]!.id);
    expect((await app.inject(url)).headers.location).toContain('/staff/github?error=');
  });

  it('reports repositories the App is missing from', async () => {
    mockGitHub(['me/other']);
    const { ctx, send } = await setup();
    const project = ctx.store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    ctx.store.createAgent({ projectId: project.id, role: 'developer', name: 'Nova' });
    const saved = (
      await send('POST', '/api/github-apps', {
        appId: '42',
        privateKey,
        assignTo: { role: 'developer', name: 'Nova' },
      })
    ).json();
    expect((await send('POST', `/api/github-apps/${saved.id}/test`)).json()).toEqual({
      ok: true,
      accounts: ['me'],
      missingRepos: ['me/repo'],
      missingPermissions: [],
    });
  });
});

describe('GitHub Apps API, after GitHub or the server changed', () => {
  it('reports permissions the installation has not accepted, whatever the App asks for', async () => {
    mockGitHub(undefined, { metadata: 'read', contents: 'read', issues: 'write', pull_requests: 'write' });
    const { ctx, send } = await setup();
    const project = ctx.store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    ctx.store.createAgent({ projectId: project.id, role: 'developer', name: 'Nova' });
    const body = { appId: '42', privateKey, assignTo: { role: 'developer', name: 'Nova' } };
    const saved = (await send('POST', '/api/github-apps', body)).json();
    expect((await send('POST', `/api/github-apps/${saved.id}/test`)).json()).toMatchObject({
      ok: true,
      missingRepos: [],
      missingPermissions: ['contents: write', 'workflows: write'],
    });
  });

  it('finishes creating an App after a restart', async () => {
    mockGitHub();
    const { ctx, send } = await setup();
    const start = (
      await send('POST', '/api/github-apps/manifest', {
        name: 'Acme Dev',
        roles: ['developer'],
        origin: 'http://127.0.0.1:5173',
        assignTo: { role: 'developer', name: 'Nova' },
      })
    ).json();
    const state = new URL(start.action).searchParams.get('state')!;
    const restarted = await buildApp({ ...ctx });
    const res = await restarted.inject(`/api/github-apps/callback?code=good&state=${state}`);
    expect(res.headers.location).toBe('https://github.com/apps/acme-dev/installations/new');
    expect(ctx.store.listDefaultAgentApps()).toMatchObject([{ role: 'developer', name: 'Nova' }]);
  });

  it('forgets a creation that took too long', async () => {
    const { ctx } = await setup();
    ctx.store.startGitHubAppFlow('late', Date.now() - 1, null);
    expect(ctx.store.takeGitHubAppFlow('late')).toBeNull();
  });
});

describe('Dismissing requested changes', () => {
  it('withdraws only what the given bots still have open', async () => {
    const review = (id: number, login: string, state: string) => ({ id, state, user: { login } });
    const dismissed: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const json = (v: unknown) =>
          new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
        if (init.method === 'PUT') {
          dismissed.push(new URL(url).pathname);
          return json({});
        }
        return json([
          review(1, 'a[bot]', 'CHANGES_REQUESTED'),
          review(2, 'b[bot]', 'CHANGES_REQUESTED'),
          review(3, 'someone', 'CHANGES_REQUESTED'),
          review(4, 'b[bot]', 'APPROVED'),
          review(5, 'a[bot]', 'COMMENTED'),
        ]);
      }),
    );
    await new OctokitGitHub('t').dismissReviews('me/repo', 3, ['a[bot]', 'b[bot]'], 'Merging');
    expect(dismissed).toEqual(['/repos/me/repo/pulls/3/reviews/1/dismissals']);
  });

  async function merging(dismiss: (store: ReturnType<typeof testContext>['store'], id: string) => void) {
    const { store, config } = testContext();
    const app = { appId: '1', name: 'A', slug: 'a', url: '', owner: '', privateKeyEnc: 'x' };
    store.saveGitHubApp(app);
    const project = store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    const { id } = store.createTask({ projectId: project.id, title: 'T', status: 'waiting' });
    store.updateTask(id, { prNumber: 1 });
    const calls: string[] = [];
    const github: GitHubClient = new FakeGitHub(config.dataDir);
    github.dismissReviews = async (_repo, _pr, logins) => {
      calls.push(`dismiss ${logins.join()}`);
      dismiss(store, id);
    };
    vi.spyOn(github, 'mergePullRequest').mockImplementation(async () => {
      calls.push('merge');
      return { merged: true, message: 'ok' };
    });
    const gate = new MergeGate(store, github, new Tracker(store, github));
    const merged = await gate.merge(store.getTask(id)!, 'you');
    return { merged, calls, events: store.listEvents(project.id).map((e) => e.message) };
  }

  it('happens before merging, and a failure is logged without stopping the merge', async () => {
    const { merged, calls, events } = await merging(() => {
      throw new Error('Must have admin rights');
    });
    expect(merged).toBe(true);
    expect(calls).toEqual(['dismiss a[bot]', 'merge']);
    expect(events.some((m) => m.includes('Could not dismiss') && m.includes('admin rights'))).toBe(true);
  });

  it('does not merge a task cancelled meanwhile', async () => {
    const { merged, calls } = await merging((store, id) => store.updateTask(id, { status: 'cancelled' }));
    expect(merged).toBe(false);
    expect(calls).toEqual(['dismiss a[bot]']);
  });
});

describe('Choosing an identity', () => {
  async function connected(installed?: string[], env?: Record<string, string>) {
    const calls = mockGitHub(installed);
    const { ctx, send } = await setup(env);
    await send('POST', '/api/github-apps', {
      appId: '42',
      privateKey,
      assignTo: { role: 'developer', name: 'Nova' },
    });
    const project = ctx.store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    const agent = (name: string) => ctx.store.createAgent({ projectId: project.id, role: 'developer', name });
    return { ctx, calls, project, nova: agent('Nova'), rio: agent('Rio'), apps: githubAppsFor(ctx) };
  }

  it('gives a connected agent a token for one repository and reuses it', async () => {
    const { apps, project, nova, rio, calls } = await connected();
    const bot = await apps.for(nova, project);
    expect(bot!.git).toEqual({
      name: 'Nova',
      email: '99+acme-dev[bot]@users.noreply.github.com',
      pushUrl: 'https://x-access-token:ghs_bot@github.com/me/repo.git',
    });
    await apps.for(nova, project);
    const made = calls.filter((c) => c.path.endsWith('/access_tokens'));
    expect(made).toHaveLength(1);
    expect(made[0]!.body).toEqual({ repositories: ['repo'] });
    expect(await apps.for(rio, project)).toBeNull();
    expect(await apps.for(null, project)).toBeNull();
    expect(await apps.for(nova, { ...project, repo: '/tmp/local' })).toBeNull();
  });

  it('falls back to the shared account and says why once', async () => {
    const { ctx, apps, project, nova } = await connected([]);
    expect(await apps.for(nova, project)).toBeNull();
    expect(await apps.for(nova, project)).toBeNull();
    const events = ctx.store.listEvents(project.id).filter((e) => e.type === 'github.error');
    expect(events).toHaveLength(1);
    expect(events[0]!.message).toContain('not installed on me/repo');
  });

  it('gets a new token after a refusal and says why once', async () => {
    const { ctx, apps, project, nova, calls } = await connected();
    for (let i = 0; i < 2; i++) {
      await apps.for(nova, project);
      apps.refused(nova, project, new Error('Resource not accessible by integration'));
    }
    expect(calls.filter((c) => c.path.endsWith('/access_tokens'))).toHaveLength(2);
    const events = ctx.store.listEvents(project.id).filter((e) => e.type === 'github.error');
    expect(events).toHaveLength(1);
    expect(events[0]!.message).toContain('Resource not accessible by integration');
  });

  it('is off in offline mode', async () => {
    const { apps, project, nova } = await connected(undefined, { GITHUB_MODE: 'fake' });
    expect(await apps.for(nova, project)).toBeNull();
  });
});

describe('Agents acting as bots', () => {
  async function run(reviewFails = false, refuse = false) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-bots-'));
    const ctx = testContext({ DATA_DIR: dataDir });
    const github = new FakeGitHub(dataDir);
    const pushUrl = await github.cloneUrl('me/repo');
    const acted: string[] = [];
    const refusals: string[] = [];
    const identities: AgentIdentities = {
      refused: (agent) => void refusals.push(agent.role),
      for: async (agent: Agent | null): Promise<Bot | null> => {
        if (!agent) return null;
        const client = new Proxy(github, {
          get(target, prop) {
            if (prop === 'reviewPullRequest')
              return async (_repo: string, _pr: number, verdict: string) => {
                if (reviewFails) throw new Error('Can not approve your own pull request');
                acted.push(`${agent.role}:${verdict}`);
              };
            const value = Reflect.get(target, prop, target) as unknown;
            if (typeof value !== 'function') return value;
            return (...args: unknown[]) => {
              if (refuse) throw Object.assign(new Error('Not accessible'), { status: 403 });
              acted.push(`${agent.role}:${String(prop)}`);
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        });
        return {
          client: client as unknown as Bot['client'],
          git: { name: agent.name, email: `${agent.role}@bots.test`, pushUrl },
        };
      },
    };
    const engine = createEngine(ctx.config, ctx.store, {
      github,
      providers: () => new MockProvider(),
      identities,
    });
    const { store } = ctx;
    const project = store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    const agent = (role: Agent['role'], name: string) =>
      store.createAgent({ projectId: project.id, role, name });
    const [dev, qa, reviewer] = [agent('developer', 'Nova'), agent('qa', 'Vera'), agent('reviewer', 'Sage')];
    const planner = agent('planner', 'Atlas');
    const { id } = store.createTask({ projectId: project.id, title: 'Add notes', status: 'draft' });
    await engine.tracker.publishPlan(project.id, planner);
    await engine.pipeline.develop(dev, store.getTask(id)!);
    const task = store.getTask(id)!;
    const author = await git(['log', '-1', '--format=%an <%ae>|%cn', task.branch!], pushUrl);
    const config = fs.readFileSync(path.join(engine.workspace.mainDir(project.id), '.git/config'), 'utf8');
    await engine.pipeline.test(qa, task);
    await engine.pipeline.review(reviewer, store.getTask(id)!);
    return { acted, refusals, author, config, store, id, project };
  }

  it('creates issues, commits, opens the PR and reviews as each agent', async () => {
    const { acted, author, config, store, id } = await run();
    expect(acted).toEqual([
      'planner:createIssue',
      'developer:createPullRequest',
      'qa:comment',
      'reviewer:approve',
    ]);
    expect(author).toBe('Nova <developer@bots.test>|Nova');
    expect(config).not.toContain('pushurl');
    expect(store.getTask(id)!.status).toBe('done');
  });

  it('uses the shared account for whatever GitHub refuses a bot', async () => {
    const { acted, refusals, store, id } = await run(true, true);
    expect(acted).toEqual([]);
    expect(refusals).toEqual(['planner', 'developer', 'qa', 'reviewer']);
    expect(store.getTask(id)).toMatchObject({ status: 'done', issueNumber: 1 });
    expect(store.getTask(id)!.prNumber).toBeTruthy();
  });

  it('comments when GitHub refuses the review', async () => {
    const { acted, store, project, id } = await run(true);
    expect(acted.at(-1)).toBe('reviewer:comment');
    expect(
      store.listEvents(project.id).some((e) => e.message.includes('commented instead of reviewing')),
    ).toBe(true);
    expect(store.getTask(id)!.status).toBe('done');
  });
});
