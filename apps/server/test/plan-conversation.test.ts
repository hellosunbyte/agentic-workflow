import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { buildApp } from '../src/app';
import { migrate, openDatabase } from '../src/db/database';
import { migrations } from '../src/db/migrations';
import { Store } from '../src/db/store';
import { createEngine } from '../src/engine';
import { FakeGitHub } from '../src/github';
import { MockProvider } from '../src/providers';
import type { AgentRunRequest } from '../src/providers/types';
import { ensureTeam } from '../src/services/team';
import { testContext } from './helpers';

const dirs: string[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const initialPlan = {
  message: 'I planned the initial release. What would you like to change?',
  milestones: [
    {
      title: 'First release',
      tasks: [
        {
          key: 't1',
          title: 'Build the editor',
          body: 'Add editing.',
          acceptanceCriteria: ['Saves drafts'],
          dependsOn: [],
        },
        {
          key: 't2',
          title: 'Publish documents',
          body: 'Add publishing.',
          acceptanceCriteria: ['Publishes drafts'],
          dependsOn: ['t1'],
        },
      ],
    },
  ],
};

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-chat-'));
  dirs.push(dir);
  const ctx = testContext({ DATA_DIR: dir });
  const github = new FakeGitHub(dir);
  const requests: AgentRunRequest[] = [];
  let reply: () => string | Promise<string> = () => JSON.stringify(initialPlan);
  const mock = new MockProvider({
    script: {
      planner: (req) => {
        requests.push(req);
        return reply();
      },
    },
  });
  const engine = createEngine(ctx.config, ctx.store, { github, providers: () => mock });
  Object.assign(ctx.hooks, engine.hooks);
  const project = ctx.store.createProject({
    name: 'My editor',
    brief: 'Build a document editor.',
    repo: 'me/editor',
  });
  ensureTeam(ctx.store, project);
  const app = await buildApp(ctx);
  apps.push(app);
  const url = `/api/projects/${project.id}`;
  const send = (content: string) =>
    app.inject({ method: 'POST', url: `${url}/plan/messages`, payload: { content } });
  const finished = async () =>
    vi.waitFor(() => expect(ctx.store.getProject(project.id)!.status).not.toBe('planning'));
  return {
    ...ctx,
    app,
    project,
    engine,
    github,
    url,
    send,
    finished,
    requests,
    setReply: (next: typeof reply) => {
      reply = next;
    },
  };
}

describe('planner conversation', () => {
  it('answers questions without changing tasks, then revises the current manually edited plan', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    expect((await s.app.inject(`${s.url}/plan/messages`)).json()).toMatchObject([
      { role: 'user', kind: 'brief', content: s.project.brief },
      { role: 'assistant', content: initialPlan.message },
    ]);
    const tasks = s.store.listTasks(s.project.id);
    s.store.updateTask(tasks[0]!.id, { title: 'Build the accessible editor' });
    s.setReply(() =>
      JSON.stringify({ message: 'Publishing depends on the editor so there is a document to publish.' }),
    );
    expect((await s.send('Why does publishing depend on the editor?')).statusCode).toBe(202);
    await s.finished();
    expect(s.store.listTasks(s.project.id).map((t) => t.id)).toEqual(tasks.map((t) => t.id));
    expect(s.store.listTasks(s.project.id)[0]!.title).toBe('Build the accessible editor');
    expect(s.requests.at(-1)!.prompt).toContain('Build the accessible editor');
    expect(s.requests.at(-1)!.prompt).toContain(tasks[0]!.id);
    expect(s.requests.at(-1)!.systemPrompt).toContain('without changing the plan');

    s.setReply(() =>
      JSON.stringify({
        message: 'I kept the accessible editor and added PDF export.',
        milestones: [
          {
            ...initialPlan.milestones[0],
            tasks: [
              { ...initialPlan.milestones[0]!.tasks[0], title: 'Build the accessible editor' },
              { ...initialPlan.milestones[0]!.tasks[1], title: 'Export to PDF' },
            ],
          },
        ],
      }),
    );
    await s.send('Replace publishing with PDF export.');
    await s.finished();
    const revised = s.store.listTasks(s.project.id);
    expect(revised.map((t) => t.title)).toEqual(['Build the accessible editor', 'Export to PDF']);
    expect(revised[1]!.dependsOn).toEqual([revised[0]!.id]);
    expect(revised.every((t) => t.status === 'draft')).toBe(true);
    expect(s.github.snapshot('me/editor').issues).toHaveLength(0);
    expect(s.store.getProject(s.project.id)).toMatchObject({ status: 'plan_review', running: false });
    const messages = (await s.app.inject(`${s.url}/plan/messages`)).json();
    expect(messages.map((m: { role: string }) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(s.requests.at(-1)!.prompt).toContain('Why does publishing depend on the editor?');
    expect(s.requests.at(-1)!.prompt).toContain(initialPlan.message);
  });

  it('can discuss requirements before the first plan without manufacturing tasks', async () => {
    const s = await setup();
    s.setReply(() => JSON.stringify({ message: 'Should the editor support offline work?' }));
    expect((await s.send('Help me clarify the requirements first.')).statusCode).toBe(202);
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_waiting');
    expect(s.store.listTasks(s.project.id)).toEqual([]);
    expect(s.store.listPlanMessages(s.project.id)).toMatchObject([
      { role: 'user', kind: 'brief', content: s.project.brief },
      { role: 'user', content: 'Help me clarify the requirements first.' },
      { role: 'assistant', content: 'Should the editor support offline work?' },
    ]);
    s.setReply(() => JSON.stringify(initialPlan));
    await s.send('Yes, support offline work.');
    await s.finished();
    expect(s.requests.at(-1)!.prompt).toContain('Should the editor support offline work?');
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
  });

  it('pauses initial generation for successive questions and only notifies ready after the answers', async () => {
    const s = await setup();
    s.setReply(() => JSON.stringify({ status: 'needs_input', message: 'Should the editor work offline?' }));
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan` })).statusCode).toBe(202);
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_waiting');
    expect(s.store.listAgents(s.project.id).find((a) => a.role === 'planner')).toMatchObject({
      status: 'waiting',
    });
    expect(s.store.listTasks(s.project.id)).toEqual([]);
    expect(s.github.snapshot('me/editor').issues).toHaveLength(0);
    const first = (await s.app.inject('/api/planner/notifications')).json();
    expect(first).toMatchObject([
      {
        projectId: s.project.id,
        projectName: s.project.name,
        kind: 'question',
        message: 'Should the editor work offline?',
      },
    ]);
    expect((await s.app.inject('/api/planner/notifications')).json()).toEqual(first);
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan` })).statusCode).toBe(409);
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan/approve` })).statusCode).toBe(409);
    await expect(s.engine.planner.approve(s.project.id)).rejects.toThrow('No plan');
    const runCount = s.store.listRuns(s.project.id).length;
    await s.engine.planner.generate(s.project.id);
    expect(s.store.listRuns(s.project.id)).toHaveLength(runCount);

    s.setReply(() =>
      JSON.stringify({
        ...initialPlan,
        status: 'needs_input',
        message: 'Should offline changes sync across devices?',
      }),
    );
    await s.send('Yes, it should work offline.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_waiting');
    // Even an over-eager response containing tasks must not finalize them while asking a question.
    expect(s.store.listTasks(s.project.id)).toEqual([]);
    const second = (await s.app.inject('/api/planner/notifications')).json();
    expect(second).toMatchObject([
      { kind: 'question', message: 'Should offline changes sync across devices?' },
    ]);
    expect(second[0].id).not.toBe(first[0].id);

    s.setReply(() => JSON.stringify({ ...initialPlan, status: 'ready' }));
    await s.send('Yes, sync when the connection returns.');
    await s.finished();
    expect(s.requests.at(-1)!.prompt).toContain('Should the editor work offline?');
    expect(s.requests.at(-1)!.prompt).toContain('Yes, it should work offline.');
    expect(s.requests.at(-1)!.prompt).toContain('Should offline changes sync across devices?');
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
    const ready = (await s.app.inject('/api/planner/notifications')).json();
    expect(ready).toMatchObject([{ kind: 'ready', message: initialPlan.message }]);
    expect((await s.app.inject('/api/planner/notifications')).json()).toEqual(ready);
    expect(s.store.listPlanMessages(s.project.id)[0]).toMatchObject({
      kind: 'brief',
      role: 'user',
      content: s.project.brief,
    });
    expect(s.store.listTasks(s.project.id)).toHaveLength(2);
    await s.engine.planner.approve(s.project.id);
    expect((await s.app.inject('/api/planner/notifications')).json()).toEqual([]);
  });

  it('keeps a previous draft unapproved through clarification failures and discussion-only answers', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    const tasks = s.store.listTasks(s.project.id);
    s.setReply(() => JSON.stringify({ status: 'needs_input', message: 'Which export format do you want?' }));
    await s.send('Change the publishing step.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_waiting');
    expect(s.store.listTasks(s.project.id)).toEqual(tasks);
    s.setReply(() => 'A malformed result');
    await s.send('PDF please.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_waiting');
    expect(s.store.listTasks(s.project.id)).toEqual(tasks);
    const failed = (await s.app.inject('/api/planner/notifications')).json();
    expect(failed.map((n: { kind: string }) => n.kind).sort()).toEqual(['error', 'question']);
    s.setReply(() => JSON.stringify({ status: 'discussion', message: 'PDF is a portable format.' }));
    await s.send('Please continue.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_waiting');
    expect((await s.app.inject('/api/planner/notifications')).json()).toMatchObject([{ kind: 'question' }]);
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan/approve` })).statusCode).toBe(409);
    // The durable question guard also protects callers if an old/stale state says review.
    s.store.updateProject(s.project.id, { status: 'plan_review' });
    expect((await s.app.inject('/api/planner/notifications')).json()).toMatchObject([{ kind: 'question' }]);
    await expect(s.engine.planner.approve(s.project.id)).rejects.toThrow('No plan');
  });

  it('the default mock asks its brief questions and resumes from persisted answers', async () => {
    const s = await setup();
    s.store.updateProject(s.project.id, {
      brief: 'Build an editor. Should it work offline? Which file format should it export?',
    });
    s.setReply(async () => (await new MockProvider().run(s.requests.at(-1)!)).text);
    await s.engine.planner.generate(s.project.id);
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_waiting');
    expect(s.store.listPlanMessages(s.project.id).at(-1)!.content).toContain('Should it work offline?');
    await s.send('Yes, support offline editing.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_waiting');
    expect(s.store.listPlanMessages(s.project.id).at(-1)!.content).toContain(
      'Which file format should it export?',
    );
    await s.send('Export PDF files.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
    const tasks = s.store.listTasks(s.project.id);
    expect(tasks).toHaveLength(3);
    expect(tasks.every((t) => !t.title.endsWith('?'))).toBe(true);
    expect(tasks[1]!.body).toContain('Yes, support offline editing.');
    expect(tasks[2]!.body).toContain('Export PDF files.');
  });

  it('treats question tasks in legacy or ready output as clarification instead of a finished plan', async () => {
    const s = await setup();
    s.setReply(() =>
      JSON.stringify({
        ...initialPlan,
        status: 'ready',
        milestones: [
          {
            title: 'Clarification',
            tasks: [
              { ...initialPlan.milestones[0]!.tasks[0], title: 'Which payment provider should we use?' },
            ],
          },
        ],
      }),
    );
    await s.engine.planner.generate(s.project.id);
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_waiting');
    expect(s.store.listTasks(s.project.id)).toEqual([]);
    expect(s.store.listPlanMessages(s.project.id).at(-1)!.content).toContain(
      'Which payment provider should we use?',
    );
    expect(s.store.listPlannerNotifications()).toMatchObject([{ kind: 'question' }]);
    s.setReply(() => JSON.stringify(initialPlan));
    await s.send('Use Stripe.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
  });

  it('preserves question-like manual task titles through recovery, chat, revision and approval', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    const title = 'Should we support CSV export?';
    const created = await s.app.inject({ method: 'POST', url: `${s.url}/tasks`, payload: { title } });
    expect(created.statusCode).toBe(201);
    const tasks = s.store.listTasks(s.project.id);
    s.engine.dispatcher.recover();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
    expect(s.store.isPlanWaiting(s.project.id)).toBe(false);
    s.setReply(() => JSON.stringify({ status: 'ready', message: 'The saved plan is unchanged.' }));
    await s.send('Is the plan ready?');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
    expect(s.store.listTasks(s.project.id)).toEqual(tasks);
    s.setReply(() =>
      JSON.stringify({
        status: 'ready',
        message: 'Renamed the milestone and kept your task.',
        milestones: [
          {
            title: 'Updated release',
            tasks: tasks.map((task, i) => ({
              key: `t${i}`,
              title: task.title,
              body: task.body,
              acceptanceCriteria: task.acceptanceCriteria,
              dependsOn: [],
            })),
          },
        ],
      }),
    );
    await s.send('Rename the milestone; keep all tasks.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
    expect(s.store.listTasks(s.project.id).map((task) => task.title)).toContain(title);
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan/approve` })).statusCode).toBe(200);
    expect(s.github.snapshot('me/editor').issues.map((issue) => issue.title)).toContain(title);
  });

  it('revises tasks at the manual edit limits without truncating their contents', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    const task = s.store.listTasks(s.project.id)[0]!;
    const body = 'x'.repeat(20000);
    const acceptanceCriteria = Array.from({ length: 30 }, (_, i) =>
      i === 0 ? '' : `${i}: ${'y'.repeat(490)}`,
    );
    expect(
      (
        await s.app.inject({
          method: 'PATCH',
          url: `/api/tasks/${task.id}`,
          payload: { body, acceptanceCriteria },
        })
      ).statusCode,
    ).toBe(200);
    for (const payload of [
      { body: `${body}x` },
      { acceptanceCriteria: [...acceptanceCriteria, 'extra'] },
      { acceptanceCriteria: ['x'.repeat(501)] },
    ]) {
      expect(
        (await s.app.inject({ method: 'PATCH', url: `/api/tasks/${task.id}`, payload })).statusCode,
      ).toBe(400);
    }
    s.setReply(() =>
      JSON.stringify({
        status: 'ready',
        message: 'Renamed the milestone.',
        milestones: [
          {
            ...initialPlan.milestones[0],
            title: 'Edited release',
            tasks: [
              { ...initialPlan.milestones[0]!.tasks[0], body, acceptanceCriteria },
              initialPlan.milestones[0]!.tasks[1],
            ],
          },
        ],
      }),
    );
    await s.send('Rename the milestone and preserve my edits.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
    expect(s.store.listTasks(s.project.id)[0]).toMatchObject({ body, acceptanceCriteria });
    expect(s.store.listMilestones(s.project.id)[0]!.title).toBe('Edited release');
  });

  it('backfills older conversations with one first brief and preserves its history when the brief changes', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (const migration of migrations.slice(0, 2)) db.exec(migration);
    db.pragma('user_version = 2');
    db.prepare(
      "INSERT INTO projects (id, name, brief, repo, settings, brief_updated_at, created_at, updated_at) VALUES ('old', 'Old project', 'Original brief', 'me/old', '{}', '2026-01-01', '2026-01-01', '2026-01-01')",
    ).run();
    db.prepare(
      "INSERT INTO plan_messages (id, project_id, role, content, created_at) VALUES ('reply', 'old', 'assistant', 'An existing reply', '2026-01-02')",
    ).run();
    migrate(db);
    const store = new Store(db);
    expect(store.listPlanMessages('old')).toMatchObject([
      { kind: 'brief', role: 'user', content: 'Original brief' },
      { role: 'assistant', content: 'An existing reply' },
    ]);
    migrate(db);
    expect(store.listPlanMessages('old')).toHaveLength(2);
    store.updateProject('old', { brief: 'A revised brief' });
    expect(store.listPlanMessages('old')[0]).toMatchObject({ kind: 'brief', content: 'Original brief' });
    expect(store.listPlanMessages('old').at(-1)!.content).toBe('Project brief updated:\nA revised brief');
    expect(store.getProject('old')!.brief).toBe('A revised brief');
    db.close();
  });

  it('keeps the existing plan and conversation when a revision fails, and permits retry', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    const before = s.store.listTasks(s.project.id);
    s.setReply(() => 'Not valid JSON');
    await s.send('Add PDF export.');
    await s.finished();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
    expect(s.store.listTasks(s.project.id)).toEqual(before);
    expect(s.store.listEvents(s.project.id)[0]).toMatchObject({ type: 'plan.failed' });
    expect(s.store.listPlanMessages(s.project.id).at(-1)).toMatchObject({
      role: 'user',
      content: 'Add PDF export.',
    });
    s.setReply(() => JSON.stringify({ message: 'Do you want PDF export in the first release?' }));
    expect((await s.send('Please try that again.')).statusCode).toBe(202);
    await s.finished();
    expect(s.store.listPlanMessages(s.project.id).at(-1)!.content).toContain('PDF export');
    expect(s.requests.at(-1)!.prompt).toContain('Add PDF export.');
  });

  it('rejects overlapping turns, approval and manual edits until the reply finishes', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    let finish!: (text: string) => void;
    s.setReply(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await s.send('Explain the plan.');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const task = s.store.listTasks(s.project.id)[0]!;
    for (const request of [
      { method: 'POST' as const, url: `${s.url}/plan/messages`, payload: { content: 'Another request' } },
      { method: 'POST' as const, url: `${s.url}/plan` },
      { method: 'POST' as const, url: `${s.url}/plan/approve` },
      { method: 'POST' as const, url: `${s.url}/tasks`, payload: { title: 'New task' } },
      { method: 'PATCH' as const, url: `/api/tasks/${task.id}`, payload: { title: 'Edit' } },
      { method: 'DELETE' as const, url: `/api/tasks/${task.id}` },
      { method: 'PATCH' as const, url: s.url, payload: { brief: 'Changed brief' } },
    ])
      expect((await s.app.inject(request)).statusCode).toBe(409);
    expect(s.store.listPlanMessages(s.project.id).filter((m) => m.role === 'user' && !m.kind)).toHaveLength(
      1,
    );
    finish(JSON.stringify({ message: 'Here is why I ordered the work this way.' }));
    await s.finished();
    expect(
      (await s.app.inject({ method: 'PATCH', url: `/api/tasks/${task.id}`, payload: { title: 'Edit' } }))
        .statusCode,
    ).toBe(200);
  });

  it('reserves approval before publishing so revisions cannot replace tasks during publication', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const publish = s.engine.tracker.publishPlan.bind(s.engine.tracker);
    vi.spyOn(s.engine.tracker, 'publishPlan').mockImplementation(async (id) => {
      await gate;
      return publish(id);
    });
    const approving = s.app.inject({ method: 'POST', url: `${s.url}/plan/approve` }).then((res) => res);
    await vi.waitFor(() => expect(s.store.getProject(s.project.id)!.status).toBe('publishing'));
    expect((await s.send('Replace all tasks')).statusCode).toBe(409);
    const task = s.store.listTasks(s.project.id)[0]!;
    for (const request of [
      { method: 'POST' as const, url: `${s.url}/plan` },
      { method: 'POST' as const, url: `${s.url}/tasks`, payload: { title: 'New task' } },
      { method: 'PATCH' as const, url: `/api/tasks/${task.id}`, payload: { title: 'Edit' } },
      { method: 'DELETE' as const, url: `/api/tasks/${task.id}` },
      { method: 'PATCH' as const, url: s.url, payload: { brief: 'Changed brief' } },
    ])
      expect((await s.app.inject(request)).statusCode).toBe(409);
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan/approve` })).statusCode).toBe(409);
    release();
    expect((await approving).statusCode).toBe(200);
    expect(s.store.getProject(s.project.id)!.status).toBe('active');
    expect((await s.send('Change the approved plan')).statusCode).toBe(409);
    expect((await s.app.inject(`${s.url}/plan/messages`)).statusCode).toBe(200);
  });

  it('protects partially published plans from replacement while permitting approval retry', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    const task = s.store.listTasks(s.project.id)[0]!;
    const publish = s.engine.tracker.publishPlan.bind(s.engine.tracker);
    vi.spyOn(s.engine.tracker, 'publishPlan')
      .mockImplementationOnce(async () => {
        s.store.updateTask(task.id, { status: 'ready', issueNumber: 1 });
        throw new Error('Network unavailable');
      })
      .mockImplementation(publish);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan/approve` })).statusCode).toBe(500);
    errorLog.mockRestore();
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
    expect((await s.send('Replace the plan')).statusCode).toBe(409);
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan` })).statusCode).toBe(409);
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan/approve` })).statusCode).toBe(200);
    expect(s.store.listTasks(s.project.id)).toHaveLength(2);
  });

  it('recovers interrupted approval separately and retries only the unpublished tasks', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    const [first, second] = s.store.listTasks(s.project.id);
    await s.engine.tracker.publishTask(first!.id);
    s.store.updateTask(first!.id, { status: 'ready' });
    s.store.updateProject(s.project.id, { status: 'publishing' });
    const messages = s.store.listPlanMessages(s.project.id);
    const requests = s.requests.length;
    s.engine.dispatcher.recover();
    expect(s.store.getProject(s.project.id)).toMatchObject({ status: 'plan_review', running: false });
    expect(s.store.getTask(first!.id)!.status).toBe('ready');
    expect(s.store.getTask(second!.id)!.status).toBe('draft');
    expect(s.store.listPlanMessages(s.project.id)).toEqual(messages);
    expect(
      s.store.listPlannerNotifications().find((notification) => notification.kind === 'error')?.message,
    ).toContain('retry approval to publish the remaining tasks');
    expect((await s.send('Replace tasks')).statusCode).toBe(409);
    expect((await s.app.inject({ method: 'POST', url: `${s.url}/plan/approve` })).statusCode).toBe(200);
    expect(s.github.snapshot('me/editor').issues).toHaveLength(2);
    expect(s.requests).toHaveLength(requests);
    expect(s.store.getProject(s.project.id)!.status).toBe('active');
  });

  it('validates messages and project existence without changing the conversation', async () => {
    const s = await setup();
    for (const content of ['', '   ', 'x'.repeat(5001)]) {
      expect((await s.send(content)).statusCode).toBe(400);
    }
    expect((await s.app.inject('/api/projects/missing/plan/messages')).statusCode).toBe(404);
    expect(
      (
        await s.app.inject({
          method: 'POST',
          url: '/api/projects/missing/plan/messages',
          payload: { content: 'Hi' },
        })
      ).statusCode,
    ).toBe(404);
    expect(s.store.listPlanMessages(s.project.id)).toMatchObject([
      { kind: 'brief', content: s.project.brief },
    ]);
    expect(s.store.getProject(s.project.id)!.status).toBe('draft');
  });

  it('persists messages across database reopen and recovers an interrupted planner', async () => {
    const s = await setup();
    const file = path.join(dirs.at(-1)!, 'history.db');
    const first = new Store(openDatabase(file));
    const project = first.createProject({ name: 'Stored', brief: 'b', repo: 'a/b' });
    ensureTeam(first, project);
    const task = first.createTask({ projectId: project.id, title: 'Keep this task' });
    first.addPlanMessage(project.id, 'assistant', 'Which export format should be supported?');
    first.addEvent({
      projectId: project.id,
      type: 'plan.question',
      message: 'Which export format should be supported?',
    });
    first.updateProject(project.id, { status: 'plan_waiting' });
    const questionId = first.listPlannerNotifications()[0]!.id;
    first.addPlanMessage(project.id, 'user', 'Please support PDF.');
    first.updateProject(project.id, { status: 'planning' });
    first.updateAgent(first.listAgents(project.id)[0]!.id, { status: 'working' });
    first.db.close();
    const reopened = new Store(openDatabase(file));
    const engine = createEngine(s.config, reopened, {
      github: s.github,
      providers: () => new MockProvider(),
    });
    engine.dispatcher.recover();
    expect(reopened.getProject(project.id)!.status).toBe('plan_waiting');
    expect(reopened.listAgents(project.id).find((a) => a.role === 'planner')!.status).toBe('waiting');
    expect(reopened.listPlannerNotifications().find((n) => n.kind === 'question')!.id).toBe(questionId);
    expect(reopened.getTask(task.id)!.title).toBe('Keep this task');
    expect(reopened.listPlanMessages(project.id)).toMatchObject([
      { role: 'user', kind: 'brief', content: project.brief },
      { role: 'assistant', content: 'Which export format should be supported?' },
      { role: 'user', content: 'Please support PDF.' },
    ]);
    expect(reopened.listEvents(project.id)[0]).toMatchObject({ type: 'plan.failed' });
    const recoveredApp = await buildApp({ ...s, store: reopened, hooks: engine.hooks });
    expect(
      (await recoveredApp.inject({ method: 'POST', url: `/api/projects/${project.id}/plan` })).statusCode,
    ).toBe(409);
    expect(
      (await recoveredApp.inject({ method: 'POST', url: `/api/projects/${project.id}/plan/approve` }))
        .statusCode,
    ).toBe(409);
    await recoveredApp.close();
    await engine.planner.reply(project.id);
    expect(reopened.getProject(project.id)!.status).toBe('plan_review');
    reopened.deleteProject(project.id);
    expect(reopened.listPlanMessages(project.id)).toEqual([]);
    reopened.db.close();
  });
});

describe('plan Markdown download', () => {
  it('numbers tasks in displayed milestone order and uses those numbers for dependencies', async () => {
    const s = await setup();
    const first = s.store.createMilestone(s.project.id, 'First', 0);
    const second = s.store.createMilestone(s.project.id, 'Second', 1);
    const later = s.store.createTask({
      projectId: s.project.id,
      milestoneId: second.id,
      title: 'Later milestone task',
    });
    const early = s.store.createTask({
      projectId: s.project.id,
      milestoneId: first.id,
      title: 'Added to first milestone',
    });
    const other = s.store.createTask({ projectId: s.project.id, title: 'Ungrouped task' });
    s.store.updateTask(later.id, { dependsOn: [early.id] });
    s.store.updateTask(other.id, { dependsOn: [later.id] });
    const res = await s.app.inject(`${s.url}/plan.md`);
    expect(res.statusCode).toBe(200);
    expect(res.body.match(/^### T\d+\..*$/gm)).toEqual([
      '### T1. Added to first milestone',
      '### T2. Later milestone task',
      '### T3. Ungrouped task',
    ]);
    expect(res.body).toContain('**Depends on:** T1: Added to first milestone');
    expect(res.body).toContain('**Depends on:** T2: Later milestone task');
  });

  it('exports the current manual edits, acceptance criteria and named dependencies', async () => {
    const s = await setup();
    await s.engine.planner.generate(s.project.id);
    const tasks = s.store.listTasks(s.project.id);
    s.store.updateTask(tasks[0]!.id, {
      title: 'Accessible editor',
      body: 'Use semantic controls.',
      acceptanceCriteria: ['Keyboard support', 'Screen reader support'],
    });
    const res = await s.app.inject(`${s.url}/plan.md`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="my-editor-plan.md"');
    for (const text of [
      '# My editor — Plan',
      'Build a document editor.',
      '## First release',
      'Accessible editor',
      'Use semantic controls.',
      '- [ ] Keyboard support',
      '**Depends on:** T1: Accessible editor',
    ]) {
      expect(res.body).toContain(text);
    }
    s.store.updateProject(s.project.id, { status: 'active' });
    expect((await s.app.inject(`${s.url}/plan.md`)).statusCode).toBe(200);
  });

  it('handles ungrouped tasks and unsafe filenames, and rejects missing plans', async () => {
    const s = await setup();
    expect((await s.app.inject(`${s.url}/plan.md`)).statusCode).toBe(409);
    expect((await s.app.inject('/api/projects/missing/plan.md')).statusCode).toBe(404);
    s.store.updateProject(s.project.id, { name: '../../"\r\n<script>' });
    s.store.createTask({ projectId: s.project.id, title: 'An ungrouped task' });
    const res = await s.app.inject(`${s.url}/plan.md`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="script-plan.md"');
    expect(res.body).toContain('## Other tasks');
    expect(res.body).toContain('An ungrouped task');
  });
});
