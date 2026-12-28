import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { createEngine } from '../src/engine';
import { FakeGitHub } from '../src/github';
import { git } from '../src/lib/git';
import { ApiError, chatCompletion } from '../src/lib/openai-compat';
import { resetTime, UsageLimitError, usageLimitFrom } from '../src/lib/usage-limit';
import { MockProvider, type AgentRunRequest } from '../src/providers';
import { ClaudeProvider } from '../src/providers/claude';
import { ensureTeam } from '../src/services/team';
import { testContext } from './helpers';

const sdk = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: sdk.query }));

const MINUTE = 60_000;
const dirs: string[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 28, 20, 0) }));
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe('usageLimitFrom', () => {
  it.each([
    "You've hit your session limit · resets 11:30pm",
    "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again at 11:30 PM.",
    'Your workspace is out of credits. Add credits to continue.',
    'You hit your spend cap set in your workspace. Increase your spend cap to continue.',
    'exceeded retry limit, last status: 429 Too Many Requests',
    'Gemini run via agy failed: Quota exceeded',
    'You have exhausted your capacity on this model. Your quota will reset after 12h3m4s.',
    'Credit balance is too low',
  ])('recognises: %s', (message) => {
    expect(usageLimitFrom(new Error(message))).toBeInstanceOf(UsageLimitError);
  });

  it.each([
    'This content was flagged for possible cybersecurity risk.',
    'The agent did not return a JSON result',
    'Gemini run ended without a result. Antigravity returned an empty response; check agy sign-in, quota and read permissions.',
    'exceeded retry limit, last status: 500 Internal Server Error',
    'Setup command failed (npm ci): line 429',
  ])('leaves other failures alone: %s', (message) => {
    expect(usageLimitFrom(new Error(message))).toBeNull();
  });

  it('goes by the status of an API error, not its wording', () => {
    const wrapped = (status: number, message: string) =>
      new Error(message, { cause: new ApiError(message, status) });
    expect(usageLimitFrom(wrapped(429, 'slow down'))).not.toBeNull();
    expect(usageLimitFrom(wrapped(402, 'payment required'))).not.toBeNull();
    expect(usageLimitFrom(wrapped(400, 'usage limit of the context window'))).toBeNull();
  });
});

describe('resetTime', () => {
  const now = new Date(2026, 11, 28, 20, 0);
  it.each([
    ['resets 11:30pm', new Date(2026, 11, 28, 23, 30)],
    ['resets 3am', new Date(2026, 11, 29, 3, 0)],
    ['resets 7:58pm', new Date(2026, 11, 28, 19, 58)], // just now, not tomorrow
    ['or try again at Dec 30th, 2026 3:05 PM.', new Date(2026, 11, 30, 15, 5)],
    ['resets Jan 2 at 9am', new Date(2027, 0, 2, 9, 0)],
    ['will reset after 1h2m3s', new Date(now.getTime() + 3_723_000)],
    ['try again in 2 days 3 hours', new Date(now.getTime() + 51 * 60 * MINUTE)],
    ['resets at 2026-12-29T01:00:00Z', new Date('2026-12-29T01:00:00Z')],
  ])('%s', (text, expected) => {
    expect(resetTime(text, now)).toEqual(expected);
  });

  it('is unknown when the message has no time', () => {
    expect(resetTime('Quota exceeded after 5 steps', now)).toBeUndefined();
  });
});

describe('Claude', () => {
  const request: AgentRunRequest = {
    role: 'developer',
    systemPrompt: '',
    prompt: '',
    cwd: '/tmp',
    access: 'write',
  };

  it('reports a used-up plan with its reset time instead of returning it as the answer', async () => {
    const onProgress = vi.fn();
    const resetsAt = new Date(2026, 11, 28, 23, 30);
    sdk.query.mockImplementation(async function* () {
      yield {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: +resetsAt / 1000 },
      };
      const content = [{ type: 'text', text: 'limit' }];
      yield { type: 'assistant', parent_tool_use_id: null, error: 'rate_limit', message: { content } };
      yield { type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit" };
    });
    const error = await new ClaudeProvider().run({ ...request, onProgress }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UsageLimitError);
    expect(error).toMatchObject({ message: "You've hit your session limit", resetsAt, modelOnly: false });
    expect(onProgress).not.toHaveBeenCalled();
  });

  it('reports other API errors with their own message', async () => {
    sdk.query.mockImplementation(async function* () {
      yield { type: 'result', subtype: 'success', is_error: true, result: 'API Error: Overloaded' };
    });
    const error = await new ClaudeProvider().run(request).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(UsageLimitError);
    expect(error).toMatchObject({ message: 'API Error: Overloaded' });
  });
});

it('an API quota that resets much later is reported at once, without retries', async () => {
  const fetchImpl = vi.fn(async () =>
    Response.json({ error: { message: 'Daily quota' } }, { status: 429, headers: { 'retry-after': '3600' } }),
  );
  const connection = { kind: 'nvidia' as const, baseUrl: 'https://api.test/v1', apiKey: 'k' };
  const error = await chatCompletion(connection, {}, { fetchImpl }).catch((e: unknown) => e);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(usageLimitFrom(error)?.resetsAt).toEqual(new Date(Date.now() + 3_600_000));
});

/** A project whose Claude agents are refused while `account.limit` is set. */
async function setup({ plan = true, qa = 'claude' as 'claude' | 'codex' } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-limit-'));
  dirs.push(dataDir);
  const ctx = testContext({ DATA_DIR: dataDir });
  const github = new FakeGitHub(dataDir);
  const mock = new MockProvider();
  const account = { limit: null as UsageLimitError | null, before: (_: AgentRunRequest) => {} };
  const runs: AgentRunRequest[] = [];
  const claude = {
    id: 'claude' as const,
    run: async (req: AgentRunRequest) => {
      runs.push(req);
      if (!account.limit) return mock.run(req);
      account.before(req);
      throw account.limit;
    },
  };
  const engine = createEngine(ctx.config, ctx.store, {
    github,
    providers: (id) => (id === 'claude' ? claude : mock),
  });
  const project = ctx.store.createProject({
    name: 'Todo',
    brief: 'Show a list of todos. Let users add todos. Let users complete todos. Save todos locally.',
    repo: 'me/todo',
    settings: { providers: { qa: { provider: qa } } },
  });
  ensureTeam(ctx.store, project);
  if (plan) {
    await engine.planner.generate(project.id);
    await engine.planner.approve(project.id);
  }
  runs.length = 0;
  const tick = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      await engine.dispatcher.tick();
      await engine.dispatcher.idle();
      for (const a of ctx.store.listAgents(project.id)) await engine.runner.wait(a.id);
    }
  };
  const events = (type: string) => ctx.store.listEvents(project.id, 1000).filter((e) => e.type === type);
  const statuses = () => ctx.store.listTasks(project.id).map((t) => t.status);
  return { ...ctx, engine, github, project, account, runs, tick, events, statuses };
}

const until = (ms: number) => new UsageLimitError("You've hit your session limit", new Date(Date.now() + ms));

describe('A project whose account runs out', () => {
  it('pauses without failing any task, says so once, and finishes by itself after the reset', async () => {
    const s = await setup();
    s.account.limit = until(3 * 60 * MINUTE);
    await s.tick(10);
    const tried = s.runs.length;
    expect(tried).toBeLessThanOrEqual(3); // at most the developers already starting
    later(60 * MINUTE);
    await s.tick(5);
    expect(s.runs).toHaveLength(tried);

    expect(s.statuses()).toEqual(['ready', 'ready', 'ready', 'ready']);
    expect(s.store.listDecisions({ projectId: s.project.id })).toEqual([]);
    expect(s.store.listAgents(s.project.id).every((a) => a.status === 'idle')).toBe(true);
    expect(s.events('usage.limited').map((e) => e.message)).toEqual([
      'Claude usage limit reached, resets 11:00 PM. Agents using it are paused and will continue by themselves.',
    ]);
    expect(s.store.listRuns(s.project.id)[0]).toMatchObject({
      status: 'error',
      summary: "You've hit your session limit",
    });
    const [limit] = s.engine.hooks.usageLimits!(s.project.id);
    expect(limit).toMatchObject({ id: 'claude', label: 'Claude' });
    // Everyone but the planner, whose work is over; and nobody while you have the project paused.
    const team = s.store.listAgents(s.project.id).filter((a) => a.role !== 'planner');
    expect(limit!.agentIds).toEqual(team.map((a) => a.id));
    s.store.updateAgent(team[0]!.id, { status: 'waiting' });
    expect(s.engine.hooks.usageLimits!(s.project.id)[0]!.agentIds).not.toContain(team[0]!.id);
    s.store.updateAgent(team[0]!.id, { status: 'idle' });
    s.store.updateProject(s.project.id, { running: false });
    expect(s.engine.hooks.usageLimits!(s.project.id)).toEqual([]);
    s.store.updateProject(s.project.id, { running: true });

    s.account.limit = null;
    later(121 * MINUTE);
    await s.tick(40);
    expect(s.statuses()).toEqual(['done', 'done', 'done', 'done']);
    expect(s.engine.hooks.usageLimits!(s.project.id)).toEqual([]);
  });

  it('keeps agents on other accounts working', async () => {
    const s = await setup({ qa: 'codex' });
    await s.engine.dispatcher.tick();
    await s.engine.dispatcher.idle();
    expect(s.statuses()).toContain('qa');
    s.account.limit = until(60 * MINUTE);
    await s.tick(8);
    expect(s.statuses()).not.toContain('qa');
    expect(s.statuses()).toContain('review');
  });

  it('without a reset time, checks again at growing intervals and still says so once', async () => {
    const s = await setup();
    s.account.limit = new UsageLimitError('Quota exceeded');
    await s.tick(3);
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      const [limit] = s.engine.hooks.usageLimits!(s.project.id);
      expect(limit!.resetsAt).toBeNull();
      waits.push(Math.round((Date.parse(limit!.until) - Date.now()) / MINUTE));
      later(Date.parse(limit!.until) - Date.now() + 1000);
      await s.tick(2);
    }
    expect(waits).toEqual([2, 4, 8, 16, 30, 30]);
    expect(s.events('usage.limited')).toHaveLength(1);
    expect(s.store.listDecisions({ projectId: s.project.id })).toEqual([]);
  });

  it('keeps the unfinished work and hands it to the next attempt', async () => {
    const s = await setup();
    s.account.before = (req) => fs.writeFileSync(path.join(req.cwd, 'half-done.ts'), 'export {};\n');
    s.account.limit = until(60 * MINUTE);
    await s.tick(2);
    const [task] = s.store.listTasks(s.project.id);
    const repo = await s.github.cloneUrl('me/todo');
    expect(await git(['show', `${task!.branch}:half-done.ts`], repo)).toBe('export {};');
    expect(task!.prNumber).toBeNull();

    s.account.limit = null;
    s.runs.length = 0;
    later(61 * MINUTE);
    await s.tick();
    const retry = s.runs.find((r) => r.prompt.includes(`Issue: #${task!.issueNumber}`))!;
    expect(retry.prompt).toContain('Its unfinished work is already on this branch');
    await s.tick(40);
    expect(await git(['show', 'main:half-done.ts'], repo)).toBe('export {};');
  });

  it('is still paused after a restart', async () => {
    const s = await setup();
    s.account.limit = until(60 * MINUTE);
    await s.tick();
    const tried = s.runs.length;
    const restarted = createEngine(s.config, s.store, {
      github: s.github,
      providers: () => new MockProvider(),
    });
    restarted.dispatcher.recover();
    await restarted.dispatcher.tick();
    await restarted.dispatcher.idle();
    expect(s.runs).toHaveLength(tried);
    expect(s.statuses()).toEqual(['ready', 'ready', 'ready', 'ready']);
  });

  it('tries again early when you ask', async () => {
    const s = await setup();
    s.account.limit = until(60 * MINUTE);
    await s.tick();
    const app = await buildApp({ ...s, hooks: s.engine.hooks });
    const url = `/api/projects/${s.project.id}`;
    const { limits } = (await app.inject({ url })).json();
    expect(limits).toMatchObject([{ id: 'claude', message: "You've hit your session limit" }]);

    s.account.limit = null;
    const retry = () =>
      app.inject({ method: 'POST', url: `${url}/usage-limits/retry`, payload: { limitId: 'claude' } });
    expect((await retry()).statusCode).toBe(204);
    expect((await app.inject({ url })).json().limits).toEqual([]);
    expect((await retry()).statusCode).toBe(409);
    await s.tick(40);
    expect(s.statuses()).toEqual(['done', 'done', 'done', 'done']);
    await app.close();
  });
});

describe('A planner whose account runs out', () => {
  it('answers the discussion by itself after the reset', async () => {
    const s = await setup({ plan: false });
    s.account.limit = until(60 * MINUTE);
    await s.engine.planner.discuss(s.project.id);
    expect(s.store.getProject(s.project.id)!.status).toBe('discussion');
    expect(s.events('plan.limited')[0]!.message).toMatch(
      /^Claude usage limit reached, resets 9:00 PM\. .+ will/,
    );
    expect(s.events('plan.failed')).toEqual([]);
    const planner = s.store.listAgents(s.project.id).find((a) => a.role === 'planner')!;
    expect(s.engine.hooks.usageLimits!(s.project.id)[0]!.agentIds).toEqual([planner.id]);

    await s.tick(3);
    expect(s.runs).toHaveLength(1);
    s.account.limit = null;
    later(61 * MINUTE);
    await s.tick(3);
    expect(s.runs).toHaveLength(2);
    expect(s.store.listPlanMessages(s.project.id).at(-1)).toMatchObject({ role: 'assistant' });
    expect(s.store.getProject(s.project.id)!.status).toBe('discussion');
  });

  it('finishes writing the plan by itself after the reset', async () => {
    const s = await setup({ plan: false });
    s.account.limit = until(60 * MINUTE);
    await s.engine.planner.generate(s.project.id);
    expect(s.store.getProject(s.project.id)!.status).toBe('draft');
    s.account.limit = null;
    later(61 * MINUTE);
    await s.tick(2);
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
    expect(s.runs).toHaveLength(2);
  });
});
