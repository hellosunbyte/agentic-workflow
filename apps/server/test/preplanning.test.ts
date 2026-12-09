import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { Store } from '../src/db/store';
import { openDatabase } from '../src/db/database';
import { createEngine } from '../src/engine';
import { FakeGitHub } from '../src/github';
import { MockProvider } from '../src/providers';
import type { AgentRunRequest } from '../src/providers/types';
import { testContext } from './helpers';

const apps: FastifyInstance[] = [];
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const store of stores.splice(0)) store.db.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const ready = {
  status: 'ready',
  message: 'The focused release plan is ready.',
  milestones: [
    {
      title: 'First release',
      tasks: [
        {
          key: 't1',
          title: 'Build the editor',
          body: 'Implement the selected workflow.',
          acceptanceCriteria: ['Edits persist'],
          dependsOn: [],
        },
      ],
    },
  ],
};
type Reply = (req: AgentRunRequest) => string | Promise<string>;

async function setup(persist = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-discuss-'));
  dirs.push(dir);
  const ctx = testContext({ DATA_DIR: dir });
  const file = path.join(dir, 'app.db');
  if (persist) ctx.store = new Store(openDatabase(file), ctx.bus);
  stores.push(ctx.store);
  const github = new FakeGitHub(dir);
  const requests: AgentRunRequest[] = [];
  let reply: Reply = () => JSON.stringify(ready);
  const provider = new MockProvider({
    script: {
      planner: (req) => {
        requests.push(req);
        return reply(req);
      },
    },
  });
  const engine = createEngine(ctx.config, ctx.store, { github, providers: () => provider });
  Object.assign(ctx.hooks, engine.hooks);
  const app = await buildApp(ctx);
  apps.push(app);
  const create = (payload: Record<string, unknown> = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: {
        name: 'Editor',
        brief: 'Build a useful document editor.',
        repo: 'me/editor',
        generatePlan: false,
        discussFirst: true,
        ...payload,
      },
    });
  const waitFor = async (id: string, status: string) =>
    vi.waitFor(() => expect(ctx.store.getProject(id)!.status).toBe(status));
  return {
    ...ctx,
    app,
    engine,
    github,
    create,
    requests,
    waitFor,
    file,
    setReply: (next: Reply) => {
      reply = next;
    },
  };
}

describe('discussion before planning', () => {
  it('keeps initial ideas and followups in discussion even if the model returns a ready plan', async () => {
    const s = await setup();
    s.setReply(() =>
      JSON.stringify({
        ...ready,
        message: 'Option A is local-first; option B adds cloud sync. What trade-off fits your users?',
      }),
    );
    const created = await s.create();
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(created.json().status).toBe('discussing');
    await s.waitFor(id, 'discussion');
    expect(s.store.listTasks(id)).toEqual([]);
    expect(s.store.listMilestones(id)).toEqual([]);
    expect(s.store.listEvents(id).some((event) => event.type === 'plan.ready')).toBe(false);
    expect(s.store.listPlanMessages(id)).toMatchObject([
      { role: 'user', kind: 'brief', content: 'Build a useful document editor.' },
      {
        role: 'assistant',
        content: 'Option A is local-first; option B adds cloud sync. What trade-off fits your users?',
      },
    ]);
    expect(s.store.listPlannerNotifications()).toMatchObject([{ kind: 'discussion' }]);
    s.setReply(() =>
      JSON.stringify({
        status: 'ready',
        message: 'I recommend keeping the first version local-first.',
        milestones: [],
      }),
    );
    const post = await s.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/plan/messages`,
      payload: { content: 'Use local-first storage. Please go ahead and implement it.' },
    });
    expect(post.statusCode).toBe(202);
    await s.waitFor(id, 'discussion');
    expect(s.requests.at(-1)!.systemPrompt).toContain('This is discussion only.');
    expect(s.requests.at(-1)!.prompt).toContain('Use local-first storage.');
    expect(s.store.listTasks(id)).toEqual([]);
    expect((await s.app.inject({ method: 'POST', url: `/api/projects/${id}/plan/approve` })).statusCode).toBe(
      409,
    );
    expect(
      (
        await s.app.inject({
          method: 'POST',
          url: `/api/projects/${id}/tasks`,
          payload: { title: 'Premature task' },
        })
      ).statusCode,
    ).toBe(409);
    await expect(s.engine.planner.approve(id)).rejects.toThrow('No plan');

    s.setReply(() => JSON.stringify(ready));
    expect((await s.app.inject({ method: 'POST', url: `/api/projects/${id}/plan` })).statusCode).toBe(202);
    await s.waitFor(id, 'plan_review');
    expect(s.requests.at(-1)!.systemPrompt).not.toContain('This is discussion only.');
    expect(s.requests.at(-1)!.prompt).toContain('Option A is local-first');
    expect(s.requests.at(-1)!.prompt).toContain('Use local-first storage.');
    expect(s.store.listTasks(id)).toHaveLength(1);
    expect(s.github.snapshot('me/editor').issues).toHaveLength(0);
    expect(s.store.listPlannerNotifications()).toMatchObject([{ kind: 'ready' }]);
  });

  it('allows skipping an unanswered discussion question without bypassing planning clarification', async () => {
    const s = await setup();
    s.setReply((req) =>
      JSON.stringify({
        status: 'needs_input',
        message: req.systemPrompt.includes('This is discussion only.')
          ? 'Would you prefer local-first or cloud-first?'
          : 'Which authentication provider must the final plan use?',
      }),
    );
    const id = (await s.create()).json().id as string;
    await s.waitFor(id, 'discussion');
    expect(s.store.isPlanWaiting(id)).toBe(false);
    expect((await s.app.inject({ method: 'POST', url: `/api/projects/${id}/plan` })).statusCode).toBe(202);
    await s.waitFor(id, 'plan_waiting');
    expect(s.store.isPlanWaiting(id)).toBe(true);
    expect((await s.app.inject({ method: 'POST', url: `/api/projects/${id}/plan` })).statusCode).toBe(409);
    expect(s.store.listTasks(id)).toEqual([]);
    s.setReply(() => JSON.stringify(ready));
    await s.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/plan/messages`,
      payload: { content: 'Use Auth0.' },
    });
    await s.waitFor(id, 'plan_review');
  });

  it('skips an in-flight discussion safely even when its provider ignores cancellation and emits late progress', async () => {
    const s = await setup();
    let finishDiscussion!: (text: string) => void;
    let finishPlan!: (text: string) => void;
    let oldRequest!: AgentRunRequest;
    s.setReply((req) =>
      req.systemPrompt.includes('This is discussion only.')
        ? new Promise((resolve) => {
            oldRequest = req;
            finishDiscussion = resolve;
          })
        : new Promise((resolve) => {
            finishPlan = resolve;
          }),
    );
    const id = (await s.create()).json().id as string;
    await vi.waitFor(() => expect(finishDiscussion).toBeTypeOf('function'));
    const oldRun = s.store.listRuns(id)[0]!.id;
    const planner = s.store.listAgents(id).find((agent) => agent.role === 'planner')!;
    expect(
      (
        await s.app.inject({
          method: 'PATCH',
          url: `/api/projects/${id}`,
          payload: { brief: 'Changed while discussing' },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await s.app.inject({
          method: 'POST',
          url: `/api/projects/${id}/plan/messages`,
          payload: { content: 'Overlapping discussion' },
        })
      ).statusCode,
    ).toBe(409);
    expect((await s.app.inject({ method: 'POST', url: `/api/projects/${id}/plan` })).statusCode).toBe(202);
    await vi.waitFor(() => expect(finishPlan).toBeTypeOf('function'));
    expect(oldRequest.signal!.aborted).toBe(true);
    oldRequest.onProgress?.('Late old discussion activity');
    finishDiscussion(JSON.stringify({ ...ready, message: 'This stale reply must not be saved.' }));
    await vi.waitFor(() =>
      expect(s.store.listRuns(id).find((run) => run.id === oldRun)!.status).toBe('cancelled'),
    );
    expect(s.store.getProject(id)!.status).toBe('planning');
    expect(s.engine.runner.isBusy(planner.id)).toBe(true);
    expect(s.store.getAgent(planner.id)!.activity).toBe('Writing the plan');
    expect(s.store.listPlanMessages(id)).toHaveLength(1);
    expect(s.store.listEvents(id).some((event) => event.type === 'plan.failed')).toBe(false);
    expect((await s.app.inject({ method: 'POST', url: `/api/projects/${id}/plan` })).statusCode).toBe(409);
    finishPlan(JSON.stringify(ready));
    await s.waitFor(id, 'plan_review');
    expect(s.store.listTasks(id)).toHaveLength(1);
    expect(s.store.listPlanMessages(id).some((message) => message.content.includes('stale reply'))).toBe(
      false,
    );
  });

  it('skips before initial repository preparation completes without starting the old discussion provider', async () => {
    const s = await setup();
    let release!: (cwd: string) => void;
    vi.spyOn(s.engine.workspace, 'sync').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const id = (await s.create()).json().id as string;
    expect((await s.app.inject({ method: 'POST', url: `/api/projects/${id}/plan` })).statusCode).toBe(202);
    await s.waitFor(id, 'plan_review');
    release(s.engine.workspace.mainDir(id));
    await vi.waitFor(() => expect(s.requests).toHaveLength(1));
    expect(s.requests[0]!.systemPrompt).not.toContain('This is discussion only.');
    expect(s.store.getProject(id)!.status).toBe('plan_review');
    expect(s.store.listTasks(id)).toHaveLength(1);
  });

  it('keeps discussion mode through failures, retry and database restart instead of marking a plan ready', async () => {
    const s = await setup(true);
    s.setReply(() => 'An invalid initial response');
    const id = (await s.create()).json().id as string;
    await s.waitFor(id, 'discussion');
    expect(s.store.listPlannerNotifications()).toMatchObject([{ kind: 'error' }]);
    s.setReply(() =>
      JSON.stringify({
        status: 'discussion',
        message: 'We can use local-first storage or a hosted database.',
      }),
    );
    await s.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/plan/messages`,
      payload: { content: 'Please compare the options again.' },
    });
    await s.waitFor(id, 'discussion');
    expect(s.store.listPlannerNotifications()).toMatchObject([{ kind: 'discussion' }]);
    s.store.updateProject(id, { status: 'discussing' });
    s.store.updateAgent(s.store.listAgents(id)[0]!.id, { status: 'working' });
    const reopened = new Store(openDatabase(s.file));
    stores.push(reopened);
    const restarted = createEngine(s.config, reopened, {
      github: s.github,
      providers: () => new MockProvider(),
    });
    restarted.dispatcher.recover();
    expect(reopened.getProject(id)!.status).toBe('discussion');
    expect(reopened.listTasks(id)).toEqual([]);
    expect(reopened.listPlanMessages(id)).toMatchObject([
      { kind: 'brief', content: 'Build a useful document editor.' },
      { role: 'user', content: 'Please compare the options again.' },
      { role: 'assistant', content: 'We can use local-first storage or a hosted database.' },
    ]);
    expect(reopened.listPlannerNotifications().some((notification) => notification.kind === 'ready')).toBe(
      false,
    );
    await restarted.planner.generate(id);
    expect(reopened.getProject(id)!.status).toBe('plan_review');
    expect(reopened.listTasks(id)[0]!.body).toContain('Please compare the options again.');
  });

  it('the mock offers options, carries discussion decisions into planning and keeps API generation defaults compatible', async () => {
    const s = await setup();
    s.setReply(async (req) => (await new MockProvider().run(req)).text);
    const id = (await s.create()).json().id as string;
    await s.waitFor(id, 'discussion');
    expect(s.store.listPlanMessages(id).at(-1)!.content).toContain('Two possible directions');
    await s.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/plan/messages`,
      payload: { content: 'Choose the focused offline-first release.' },
    });
    await s.waitFor(id, 'discussion');
    expect(s.store.listTasks(id)).toEqual([]);
    await s.app.inject({ method: 'POST', url: `/api/projects/${id}/plan` });
    await s.waitFor(id, 'plan_review');
    expect(s.store.listTasks(id)[0]!.body).toContain('Choose the focused offline-first release.');

    const direct = await s.create({ generatePlan: true, discussFirst: false });
    const directId = direct.json().id as string;
    await s.waitFor(directId, 'plan_review');
    expect(s.store.listEvents(directId).some((event) => event.type === 'plan.discussed')).toBe(false);
    const draft = await s.create({ generatePlan: false, discussFirst: false });
    expect(draft.json().status).toBe('draft');
    expect(s.store.listRuns(draft.json().id)).toEqual([]);
  });
});
