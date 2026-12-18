import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { testContext } from './helpers';

async function setup() {
  const ctx = testContext();
  const app = await buildApp(ctx);
  return { ctx, app };
}

describe('API', () => {
  it('keeps tasks out of the queue until issue publication succeeds and allows retry', async () => {
    const { ctx, app } = await setup();
    const p = ctx.store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    ctx.store.updateProject(p.id, { status: 'active', running: true });
    ctx.hooks.createIssueForTask = async (id) => {
      expect(ctx.store.getTask(id)!.status).toBe('draft');
      throw new Error('GitHub unavailable');
    };
    const response = await app.inject({
      method: 'POST',
      url: `/api/projects/${p.id}/tasks`,
      payload: { title: 'T' },
    });
    expect(response.statusCode).toBe(502);
    const [task] = ctx.store.listTasks(p.id);
    expect(task).toMatchObject({ status: 'draft', issueNumber: null });
    ctx.hooks.createIssueForTask = async (id) => {
      ctx.store.updateTask(id, { issueNumber: 7 });
    };
    const retry = await app.inject({ method: 'POST', url: `/api/tasks/${task!.id}/publish` });
    expect(retry.json()).toMatchObject({ status: 'ready', issueNumber: 7 });
  });

  it('health', async () => {
    const { app } = await setup();
    expect((await app.inject('/api/health')).json()).toEqual({ ok: true });
  });

  it('creates, lists, updates and deletes projects', async () => {
    const { app } = await setup();
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Skyrunner', brief: 'Port it', repo: 'me/skyrunner', generatePlan: false },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;

    const list = (await app.inject('/api/projects')).json();
    expect(list).toHaveLength(1);
    expect(list[0].stats.decisionsOpen).toBe(0);

    const detail = (await app.inject(`/api/projects/${id}`)).json();
    expect(detail.agents).toHaveLength(6);

    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${id}`,
      payload: { running: true, settings: { testCommand: 'npm test' } },
    });
    expect(patched.json().running).toBe(true);
    expect(patched.json().settings.testCommand).toBe('npm test');
    expect(patched.json().settings).not.toHaveProperty('weeklyBudgetUsd');

    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${id}` })).statusCode).toBe(204);
    expect((await app.inject(`/api/projects/${id}`)).statusCode).toBe(404);
  });

  it('validates input', async () => {
    const { app } = await setup();
    const res = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: '', repo: 'bad' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/name/);
  });

  it('creates and updates project roles with Gemini and preserves the model choice', async () => {
    const { app } = await setup();
    const choice = { provider: 'gemini', model: 'gemini-custom-model' };
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: {
        name: 'Gemini project',
        brief: 'Build it',
        repo: 'me/gemini',
        generatePlan: false,
        settings: { providers: { planner: choice, developer: choice, qa: choice, reviewer: choice } },
      },
    });
    expect(created.statusCode).toBe(201);
    const project = created.json();
    expect(Object.values(project.settings.providers)).toEqual([choice, choice, choice, choice]);
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: { settings: { providers: { reviewer: { provider: 'gemini', model: '' } } } },
    });
    expect(patched.statusCode).toBe(200);
    const detail = (await app.inject(`/api/projects/${project.id}`)).json();
    expect(detail.project.settings.providers.developer).toEqual(choice);
    expect(detail.project.settings.providers.reviewer).toEqual({ provider: 'gemini', model: '' });
  });

  it('persists thinking effort and normalizes older Gemini selections', async () => {
    const { app } = await setup();
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: {
        name: 'Models',
        brief: 'Build it',
        repo: 'me/models',
        generatePlan: false,
        settings: {
          providers: {
            planner: { provider: 'claude', model: 'opus', effort: 'max' },
            developer: { provider: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh' },
            qa: { provider: 'gemini', model: 'gemini-4-hydrogen-high' },
          },
        },
      },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    const settings = (await app.inject(`/api/projects/${id}`)).json().project.settings;
    expect(settings.providers.planner.effort).toBe('max');
    expect(settings.providers.developer.effort).toBe('xhigh');
    expect(settings.providers.qa).toEqual({ provider: 'gemini', model: 'gemini-4-hydrogen', effort: 'high' });
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${id}`,
      payload: {
        settings: { providers: { qa: { provider: 'gemini', model: 'gemini-4-argon', effort: 'medium' } } },
      },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().settings.providers.qa.effort).toBe('medium');
  });

  it.each([
    { provider: 'gemini', model: 'gemini-4-argon', effort: 'low' },
    { provider: 'gemini', model: 'gemini-pro-orchestrator', effort: 'high' },
    { provider: 'claude', model: 'opus', effort: 'unknown' },
  ])('rejects unsupported thinking effort: %j', async (choice) => {
    const { app } = await setup();
    const result = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: {
        name: 'Models',
        brief: 'Build it',
        repo: 'me/models',
        generatePlan: false,
        settings: { providers: { planner: choice } },
      },
    });
    expect(result.statusCode).toBe(400);
  });

  it('answers a decision once and calls the engine hook', async () => {
    const { app, ctx } = await setup();
    const p = ctx.store.createProject({ name: 'X', brief: 'b', repo: 'a/b' });
    const d = ctx.store.createDecision({
      projectId: p.id,
      taskId: null,
      agentId: null,
      kind: 'question',
      from: 'Rio',
      ref: 'task #19',
      title: 'MIDI or OGG?',
      context: '',
      options: [
        { label: 'OGG', detail: '', action: 'answer' },
        { label: 'MIDI', detail: '', action: 'answer' },
      ],
      recommended: 0,
    });
    const called: string[] = [];
    ctx.hooks.onDecisionAnswered = async (id) => void called.push(id);
    const res = await app.inject({
      method: 'POST',
      url: `/api/decisions/${d.id}/answer`,
      payload: { optionIndex: 1, note: 'ok' },
    });
    expect(res.json().answer).toEqual({ optionIndex: 1, note: 'ok' });
    expect(called).toEqual([d.id]);
    const again = await app.inject({
      method: 'POST',
      url: `/api/decisions/${d.id}/answer`,
      payload: { optionIndex: 0 },
    });
    expect(again.statusCode).toBe(409);
    expect((await app.inject('/api/overview')).json().decisionsOpen).toBe(0);
  });

  it('masks the telegram token', async () => {
    const { app } = await setup();
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { telegramBotToken: '123:secretABCD', telegramChatId: '42' },
    });
    const s = (await app.inject('/api/settings')).json();
    expect(s.telegramBotToken).toBe('••••ABCD');
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { telegramBotToken: '••••ABCD' } });
    expect((await app.inject('/api/settings')).json().telegramBotToken).toBe('••••ABCD');
  });

  it('edits and removes planned tasks, but not active ones', async () => {
    const { ctx, app } = await setup();
    const p = ctx.store.createProject({ name: 'X', brief: 'x', repo: 'me/x' });
    const a = ctx.store.createTask({ projectId: p.id, title: 'A', status: 'draft' });
    const b = ctx.store.createTask({ projectId: p.id, title: 'B', status: 'draft', dependsOn: [a.id] });
    const live = ctx.store.createTask({ projectId: p.id, title: 'C', status: 'coding' });

    const edited = await app.inject({ method: 'PATCH', url: `/api/tasks/${a.id}`, payload: { title: 'A2' } });
    expect(edited.json().title).toBe('A2');
    expect(
      (await app.inject({ method: 'PATCH', url: `/api/tasks/${live.id}`, payload: { title: 'Z' } }))
        .statusCode,
    ).toBe(409);

    expect((await app.inject({ method: 'DELETE', url: `/api/tasks/${a.id}` })).statusCode).toBe(204);
    expect(ctx.store.getTask(a.id)).toBeNull();
    expect(ctx.store.getTask(b.id)!.dependsOn).toEqual([]);
    expect((await app.inject({ method: 'DELETE', url: `/api/tasks/${live.id}` })).statusCode).toBe(409);
  });

  it.each(['ready', 'coding', 'qa', 'review', 'waiting'] as const)(
    'cancels %s tasks through the engine',
    async (status) => {
      const { ctx, app } = await setup();
      const cancelled: string[] = [];
      ctx.hooks.cancelTask = async (id) => {
        cancelled.push(id);
        ctx.store.updateTask(id, { status: 'cancelled' });
      };
      const p = ctx.store.createProject({ name: 'X', brief: 'x', repo: 'me/x' });
      const t = ctx.store.createTask({ projectId: p.id, title: 'A', status });
      const res = await app.inject({ method: 'POST', url: `/api/tasks/${t.id}/cancel` });
      expect(res.json().status).toBe('cancelled');
      expect(cancelled).toEqual([t.id]);
      expect((await app.inject({ method: 'POST', url: `/api/tasks/${t.id}/cancel` })).statusCode).toBe(409);
    },
  );
});
