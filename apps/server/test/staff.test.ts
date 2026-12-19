import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { AgentRunner } from '../src/agents/runner';
import { secretsFor } from '../src/context';
import { Secrets } from '../src/lib/secrets';
import { claudeEnv } from '../src/providers/claude';
import { testContext } from './helpers';

async function setup() {
  const ctx = testContext({ SECRETS_KEY: 'test-secret' });
  const app = await buildApp(ctx);
  const post = async (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  const put = async (url: string, payload: object) => app.inject({ method: 'PUT', url, payload });
  return { ctx, app, post, put };
}

const member = (over: Record<string, unknown> = {}) => ({
  name: 'Ada',
  role: 'developer',
  engine: 'api',
  model: 'meta/llama-3.3-70b-instruct',
  instructions: '# Rules\n- Write tests',
  ...over,
});

describe('Secrets', () => {
  it('round-trips and refuses another key', () => {
    const a = new Secrets({ secretsKey: 'one' });
    const enc = a.encrypt('sk-or-v1-abcdef');
    expect(enc).not.toContain('abcdef');
    expect(a.decrypt(enc)).toBe('sk-or-v1-abcdef');
    expect(() => new Secrets({ secretsKey: 'two' }).decrypt(enc)).toThrow();
    expect(a.encrypt('')).toBe('');
  });

  it('creates an owner-only key file when no key is configured', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-secrets-'));
    const keyFile = path.join(dir, 'secret.key');
    const enc = new Secrets({ keyFile }).encrypt('hello');
    expect(fs.statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(new Secrets({ keyFile }).decrypt(enc)).toBe('hello');
  });
});

describe('Connections API', () => {
  it('stores the key encrypted and never returns it', async () => {
    const { ctx, app, post } = await setup();
    const res = await post('/api/connections', { name: 'NV', kind: 'nvidia', apiKey: 'nvapi-secret-1234' });
    expect(res.statusCode).toBe(201);
    const c = res.json();
    expect(c).toMatchObject({
      kind: 'nvidia',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      hasKey: true,
      keyHint: '1234',
    });
    expect(JSON.stringify(c)).not.toContain('nvapi-secret');
    expect(JSON.stringify((await app.inject('/api/connections')).json())).not.toContain('nvapi-secret');
    const stored = ctx.store.getConnectionKey(c.id);
    expect(stored).not.toContain('nvapi');
    expect(secretsFor(ctx).decrypt(stored)).toBe('nvapi-secret-1234');

    // Editing without a key keeps it; an empty key removes it.
    await app.inject({ method: 'PATCH', url: `/api/connections/${c.id}`, payload: { name: 'NVIDIA' } });
    expect(secretsFor(ctx).decrypt(ctx.store.getConnectionKey(c.id))).toBe('nvapi-secret-1234');
    const cleared = await app.inject({
      method: 'PATCH',
      url: `/api/connections/${c.id}`,
      payload: { apiKey: '' },
    });
    expect(cleared.json()).toMatchObject({ name: 'NVIDIA', hasKey: false, keyHint: '' });
  });

  it('requires a key for hosted providers but not local ones', async () => {
    const { post } = await setup();
    expect((await post('/api/connections', { name: 'OR', kind: 'openrouter' })).statusCode).toBe(400);
    expect((await post('/api/connections', { name: 'Local', kind: 'ollama' })).statusCode).toBe(201);
    expect((await post('/api/connections', { name: 'X', kind: 'custom' })).statusCode).toBe(400);
    expect(
      (await post('/api/connections', { name: 'X', kind: 'custom', baseUrl: 'ftp://nope' })).statusCode,
    ).toBe(400);
  });

  it('refuses to delete a connection in use', async () => {
    const { app, post } = await setup();
    const c = (await post('/api/connections', { name: 'OR', kind: 'openrouter', apiKey: 'sk-or-1' })).json();
    await post('/api/staff', member({ connectionId: c.id }));
    const del = await app.inject({ method: 'DELETE', url: `/api/connections/${c.id}` });
    expect(del.statusCode).toBe(409);
    expect(del.json().error).toContain('Ada');
  });
});

describe('Staff API', () => {
  it('validates engine, connection and model together', async () => {
    const { post } = await setup();
    const nv = (await post('/api/connections', { name: 'NV', kind: 'nvidia', apiKey: 'k-12345678' })).json();
    const noConn = await post('/api/staff', member());
    expect(noConn.statusCode).toBe(400);
    const noModel = await post('/api/staff', member({ connectionId: nv.id, model: '' }));
    expect(noModel.statusCode).toBe(400);
    const claudeOnNvidia = await post(
      '/api/staff',
      member({ engine: 'claude', model: '', connectionId: nv.id }),
    );
    expect(claudeOnNvidia.statusCode).toBe(400);
    expect(claudeOnNvidia.json().error).toMatch(/can't run on/);
    const ok = await post('/api/staff', member({ connectionId: nv.id }));
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ name: 'Ada', engine: 'api', projectIds: [] });
    const dup = await post('/api/staff', member({ connectionId: nv.id, name: 'ada' }));
    expect(dup.statusCode).toBe(409);
    // A CLI engine works without a connection (machine sign-in).
    expect(
      (await post('/api/staff', member({ name: 'Cli', engine: 'claude', model: 'opus' }))).statusCode,
    ).toBe(201);
  });

  it('staffs a role on a project and restores the default team when removed', async () => {
    const { app, post, put } = await setup();
    const c = (await post('/api/connections', { name: 'OR', kind: 'openrouter', apiKey: 'sk-or-1' })).json();
    const ada = (await post('/api/staff', member({ connectionId: c.id }))).json();
    const grace = (await post('/api/staff', member({ name: 'Grace', connectionId: c.id }))).json();
    const quinn = (
      await post('/api/staff', member({ name: 'Quinn', role: 'qa', connectionId: c.id }))
    ).json();
    const project = (
      await post('/api/projects', { name: 'P', brief: 'b', repo: 'me/p', generatePlan: false })
    ).json();

    const res = await put(`/api/projects/${project.id}/staff`, { staffIds: [ada.id, grace.id, quinn.id] });
    expect(res.statusCode).toBe(200);
    const detail = (await app.inject(`/api/projects/${project.id}`)).json();
    const byRole = (role: string) => detail.agents.filter((a: { role: string }) => a.role === role);
    expect(byRole('developer').map((a: { name: string }) => a.name)).toEqual(['Ada', 'Grace']);
    expect(byRole('qa').map((a: { name: string }) => a.name)).toEqual(['Quinn']);
    expect(byRole('planner')).toHaveLength(1);
    expect(byRole('planner')[0].staffId).toBeNull();
    expect(detail.staff.map((m: { name: string }) => m.name).sort()).toEqual(['Ada', 'Grace', 'Quinn']);
    expect((await app.inject(`/api/staff/${ada.id}`)).json().projectIds).toEqual([project.id]);

    // Renaming flows to the project agent.
    await put(`/api/staff/${ada.id}`, { ...member({ connectionId: c.id }), name: 'Ada L.' });
    const renamed = (await app.inject(`/api/projects/${project.id}`)).json();
    expect(renamed.agents.some((a: { name: string }) => a.name === 'Ada L.')).toBe(true);

    // Deleting a member and clearing the team brings the default team back.
    await app.inject({ method: 'DELETE', url: `/api/staff/${quinn.id}` });
    await put(`/api/projects/${project.id}/staff`, { staffIds: [] });
    const after = (await app.inject(`/api/projects/${project.id}`)).json();
    expect(after.agents).toHaveLength(6);
    expect(after.agents.every((a: { staffId: string | null }) => a.staffId === null)).toBe(true);
  });

  it('allows one planner and refuses to remove a busy member', async () => {
    const { ctx, app, post, put } = await setup();
    const p1 = (await post('/api/staff', member({ name: 'P1', role: 'planner', engine: 'mock' }))).json();
    const p2 = (await post('/api/staff', member({ name: 'P2', role: 'planner', engine: 'mock' }))).json();
    const project = (
      await post('/api/projects', {
        name: 'P',
        brief: 'b',
        repo: 'me/p',
        generatePlan: false,
        staffIds: [p1.id],
      })
    ).json();
    expect((await put(`/api/projects/${project.id}/staff`, { staffIds: [p1.id, p2.id] })).statusCode).toBe(
      400,
    );
    const planner = ctx.store.listAgents(project.id).find((a) => a.role === 'planner')!;
    expect(planner.staffId).toBe(p1.id);
    ctx.store.updateAgent(planner.id, { status: 'working' });
    expect((await put(`/api/projects/${project.id}/staff`, { staffIds: [] })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `/api/staff/${p1.id}` })).statusCode).toBe(409);
  });

  it('refuses to remove a member the engine has busy before the database shows it', async () => {
    const { ctx, app, post, put } = await setup();
    const p1 = (await post('/api/staff', member({ name: 'P1', role: 'planner', engine: 'mock' }))).json();
    const project = (
      await post('/api/projects', {
        name: 'P',
        brief: 'b',
        repo: 'me/p',
        generatePlan: false,
        staffIds: [p1.id],
      })
    ).json();
    const planner = ctx.store.listAgents(project.id).find((a) => a.staffId === p1.id)!;
    expect(planner.status).toBe('idle');
    ctx.hooks.isAgentBusy = (id) => id === planner.id;
    expect((await put(`/api/projects/${project.id}/staff`, { staffIds: [] })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `/api/staff/${p1.id}` })).statusCode).toBe(409);
    expect(ctx.store.getAgent(planner.id)).toBeTruthy();
  });
});

describe('Connection test', () => {
  it('sends a saved key only to the URL it was saved for', async () => {
    const { post } = await setup();
    const c = (
      await post('/api/connections', { name: 'OR', kind: 'openrouter', apiKey: 'sk-or-saved' })
    ).json();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json({ data: [] }));
    try {
      const moved = await post('/api/connections/test', {
        id: c.id,
        kind: 'openrouter',
        baseUrl: 'https://attacker.example/v1',
      });
      expect(moved.json()).toMatchObject({ ok: false });
      const otherKind = await post('/api/connections/test', {
        id: c.id,
        kind: 'openai',
        baseUrl: 'https://openrouter.ai/api/v1',
      });
      expect(otherKind.json()).toMatchObject({ ok: false });
      expect(fetchSpy).not.toHaveBeenCalled();

      const same = await post('/api/connections/test', {
        id: c.id,
        kind: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1/',
      });
      expect(same.json()).toMatchObject({ ok: true, models: 0 });
      const [url, init] = fetchSpy.mock.calls[0]!;
      expect(String(url)).toBe('https://openrouter.ai/api/v1/models');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-or-saved');

      // A key typed in the dialog may go to a new URL: it is the caller's own.
      const typed = await post('/api/connections/test', {
        id: c.id,
        kind: 'openrouter',
        baseUrl: 'https://other.example/v1',
        apiKey: 'sk-typed',
      });
      expect(typed.json()).toMatchObject({ ok: true });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('refuses to move a saved key to a new provider or URL without the key', async () => {
    const { ctx, app, post } = await setup();
    const c = (
      await post('/api/connections', { name: 'OR', kind: 'openrouter', apiKey: 'sk-or-saved' })
    ).json();
    const patch = (payload: object) =>
      app.inject({ method: 'PATCH', url: `/api/connections/${c.id}`, payload });

    expect((await patch({ baseUrl: 'https://attacker.example/v1' })).statusCode).toBe(400);
    expect((await patch({ kind: 'openai' })).statusCode).toBe(400);
    expect(ctx.store.getConnection(c.id)).toMatchObject({ kind: 'openrouter', baseUrl: c.baseUrl });

    // Same server (a trailing slash aside) keeps the key; a new URL with a new key, or with the key removed, is fine.
    expect((await patch({ name: 'OpenRouter', baseUrl: `${c.baseUrl}/` })).statusCode).toBe(200);
    expect(secretsFor(ctx).decrypt(ctx.store.getConnectionKey(c.id))).toBe('sk-or-saved');
    const moved = await patch({ baseUrl: 'https://gateway.example/v1', apiKey: 'sk-new' });
    expect(moved.statusCode).toBe(200);
    expect(secretsFor(ctx).decrypt(ctx.store.getConnectionKey(c.id))).toBe('sk-new');
    const cleared = await patch({ baseUrl: 'https://other.example/v1', apiKey: '' });
    expect(cleared.json()).toMatchObject({ hasKey: false });
  });
});

describe('Runner with Staff', () => {
  it('runs a member on their engine, model, decrypted key and instructions', async () => {
    const { ctx, post, put } = await setup();
    const c = (
      await post('/api/connections', { name: 'OR', kind: 'openrouter', apiKey: 'sk-or-xyz' })
    ).json();
    const ada = (await post('/api/staff', member({ connectionId: c.id, effort: 'high' }))).json();
    const project = (
      await post('/api/projects', { name: 'P', brief: 'b', repo: 'me/p', generatePlan: false })
    ).json();
    await put(`/api/projects/${project.id}/staff`, { staffIds: [ada.id] });

    const run = vi.fn().mockResolvedValue({ text: 'Done', inputTokens: 0, outputTokens: 0 });
    const providers = vi.fn(() => ({ id: 'api' as const, run }));
    const runner = new AgentRunner(ctx.store, providers, ctx.config, secretsFor(ctx));
    const agent = ctx.store.listAgents(project.id).find((a) => a.staffId === ada.id)!;
    await runner.run(agent, {
      taskId: null,
      systemPrompt: 'ROLE',
      prompt: 'Do it',
      cwd: '/tmp',
      access: 'write',
      activity: 'Coding',
    });
    expect(providers).toHaveBeenCalledWith('api');
    const req = run.mock.calls[0]![0];
    expect(req).toMatchObject({
      model: 'meta/llama-3.3-70b-instruct',
      effort: 'high',
      connection: { kind: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-xyz' },
    });
    expect(req).not.toHaveProperty('pricing');
    expect(req.systemPrompt).toMatch(/^ROLE\n\n## Your instructions as Ada/);
    expect(req.systemPrompt).toContain('- Write tests');
    expect(ctx.store.listRuns(project.id)[0]).toMatchObject({
      provider: 'api',
      model: 'meta/llama-3.3-70b-instruct',
    });

    // Auto agents still use the project's choice.
    const planner = ctx.store.listAgents(project.id).find((a) => a.role === 'planner')!;
    expect(runner.setupFor(ctx.store.getProject(project.id)!, planner)).toEqual({
      choice: { provider: 'claude' },
      instructions: '',
    });
  });

  it('gives Claude Code an Anthropic key or an OpenRouter token', () => {
    const anthropic = claudeEnv(
      { kind: 'anthropic', baseUrl: '', apiKey: 'sk-ant' },
      { ANTHROPIC_AUTH_TOKEN: 'x' },
    );
    expect(anthropic).toMatchObject({
      ANTHROPIC_API_KEY: 'sk-ant',
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    });
    expect(anthropic.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    const or = claudeEnv({ kind: 'openrouter', baseUrl: '', apiKey: 'sk-or' }, {});
    expect(or).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: 'sk-or',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
    });
    expect(() => claudeEnv({ kind: 'nvidia', baseUrl: '', apiKey: 'k' }, {})).toThrow();
  });
});
