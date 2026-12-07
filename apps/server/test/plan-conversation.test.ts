import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { openDatabase } from '../src/db/database';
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
    expect(s.requests.at(-1)!.systemPrompt).toContain('For questions or discussion');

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
    expect(s.store.getProject(s.project.id)!.status).toBe('draft');
    expect(s.store.listTasks(s.project.id)).toEqual([]);
    expect(s.store.listPlanMessages(s.project.id)).toMatchObject([
      { role: 'user', content: 'Help me clarify the requirements first.' },
      { role: 'assistant', content: 'Should the editor support offline work?' },
    ]);
    s.setReply(() => JSON.stringify(initialPlan));
    await s.engine.planner.generate(s.project.id);
    expect(s.requests.at(-1)!.prompt).toContain('Should the editor support offline work?');
    expect(s.store.getProject(s.project.id)!.status).toBe('plan_review');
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
    expect(s.store.listPlanMessages(s.project.id).filter((m) => m.role === 'user')).toHaveLength(1);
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
    await vi.waitFor(() => expect(s.store.getProject(s.project.id)!.status).toBe('planning'));
    expect((await s.send('Replace all tasks')).statusCode).toBe(409);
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
    expect(s.store.listPlanMessages(s.project.id)).toEqual([]);
    expect(s.store.getProject(s.project.id)!.status).toBe('draft');
  });

  it('persists messages across database reopen and recovers an interrupted planner', async () => {
    const s = await setup();
    const file = path.join(dirs.at(-1)!, 'history.db');
    const first = new Store(openDatabase(file));
    const project = first.createProject({ name: 'Stored', brief: 'b', repo: 'a/b' });
    ensureTeam(first, project);
    const task = first.createTask({ projectId: project.id, title: 'Keep this task' });
    first.addPlanMessage(project.id, 'user', 'Please revise this.');
    first.updateProject(project.id, { status: 'planning' });
    first.db.close();
    const reopened = new Store(openDatabase(file));
    const engine = createEngine(s.config, reopened, {
      github: s.github,
      providers: () => new MockProvider(),
    });
    engine.dispatcher.recover();
    expect(reopened.getProject(project.id)!.status).toBe('plan_review');
    expect(reopened.getTask(task.id)!.title).toBe('Keep this task');
    expect(reopened.listPlanMessages(project.id)).toMatchObject([
      { role: 'user', content: 'Please revise this.' },
    ]);
    expect(reopened.listEvents(project.id)[0]).toMatchObject({ type: 'plan.failed' });
    await engine.planner.reply(project.id);
    expect(reopened.getProject(project.id)!.status).toBe('plan_review');
    reopened.deleteProject(project.id);
    expect(reopened.listPlanMessages(project.id)).toEqual([]);
    reopened.db.close();
  });
});

describe('plan Markdown download', () => {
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
