import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createEngine } from '../src/engine';
import { FakeGitHub } from '../src/github';
import type { AgentProvider } from '../src/providers';
import { ensureTeam } from '../src/services/team';
import { testContext } from './helpers';
import { buildApp } from '../src/app';
import { answerDecision } from '../src/services/decisions';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup(timeout = 10000) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-cancel-'));
  dirs.push(dataDir);
  const ctx = testContext({ DATA_DIR: dataDir, AGENT_RUN_TIMEOUT_MS: String(timeout) });
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  const provider: AgentProvider = {
    id: 'mock',
    run: async (req) => {
      began();
      return new Promise((_resolve, reject) => {
        req.signal!.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), {
          once: true,
        });
      });
    },
  };
  const engine = createEngine(ctx.config, ctx.store, {
    github: new FakeGitHub(dataDir),
    providers: () => provider,
  });
  const project = ctx.store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
  ensureTeam(ctx.store, project);
  return { ...ctx, engine, project, started };
}

it('times out provider turns and records a recoverable task failure', async () => {
  const s = setup(20);
  const task = s.store.createTask({ projectId: s.project.id, title: 'T' });
  await s.engine.tracker.publishPlan(s.project.id);
  const dev = s.store.listAgents(s.project.id).find((a) => a.role === 'developer')!;
  await s.engine.pipeline.develop(dev, s.store.getTask(task.id)!);
  expect(s.store.getTask(task.id)!.status).toBe('ready');
  expect(s.store.listRuns(s.project.id)[0]!.summary).toContain('timed out');
  expect(s.engine.runner.isBusy(dev.id)).toBe(false);
});

it('cancels a coding task and waits for cleanup without opening a PR', async () => {
  const s = setup();
  const task = s.store.createTask({ projectId: s.project.id, title: 'T' });
  await s.engine.tracker.publishPlan(s.project.id);
  s.store.updateProject(s.project.id, { status: 'active', running: true });
  await s.engine.dispatcher.tick();
  await s.started;
  await s.engine.hooks.cancelTask!(task.id);
  expect(s.store.getTask(task.id)).toMatchObject({ status: 'cancelled', prNumber: null });
  expect(s.store.listAgents(s.project.id).every((a) => a.status === 'idle')).toBe(true);
  expect(fs.readdirSync(path.join(s.config.dataDir, 'repos', s.project.id, 'wt'))).toEqual([]);
});

it('stops a planner turn without losing the saved conversation', async () => {
  const s = setup();
  const turn = s.engine.planner.generate(s.project.id);
  await s.started;
  await s.engine.hooks.stopPlanner!(s.project.id);
  await turn;
  expect(s.store.getProject(s.project.id)!.status).toBe('draft');
  expect(s.store.listPlanMessages(s.project.id)).toHaveLength(1);
  expect(s.store.listAgents(s.project.id).find((a) => a.role === 'planner')!.status).toBe('idle');
});

it('shutdown kills a running setup command and waits for worktree cleanup', async () => {
  const s = setup();
  const marker = path.join(s.config.dataDir, 'setup-started');
  const task = s.store.createTask({ projectId: s.project.id, title: 'T' });
  await s.engine.tracker.publishPlan(s.project.id);
  s.store.updateProject(s.project.id, {
    status: 'active',
    running: true,
    settings: { setupCommand: `touch '${marker}' && sleep 30` },
  });
  await s.engine.dispatcher.tick();
  await vi.waitFor(() => expect(fs.existsSync(marker)).toBe(true));
  await s.engine.stop();
  expect(s.store.listRuns(s.project.id)).toHaveLength(0);
  expect(s.store.getTask(task.id)!.status).toBe('ready');
  expect(fs.readdirSync(path.join(s.config.dataDir, 'repos', s.project.id, 'wt'))).toEqual([]);
});

it('project deletion waits for active task cleanup, blocks new work, and removes its workspace', async () => {
  const s = setup();
  const task = s.store.createTask({ projectId: s.project.id, title: 'T' });
  await s.engine.tracker.publishPlan(s.project.id);
  s.store.updateProject(s.project.id, { status: 'active', running: true });
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    release = resolve;
  });
  const remove = s.engine.workspace.removeWorktree.bind(s.engine.workspace);
  vi.spyOn(s.engine.workspace, 'removeWorktree').mockImplementation(async (project, dir) => {
    await cleanup;
    await remove(project, dir);
  });
  const openPr = vi.spyOn(s.engine.github, 'createPullRequest');
  await s.engine.dispatcher.tick();
  await s.started;
  const app = await buildApp({ ...s, hooks: s.engine.hooks });
  const deletion = app.inject({ method: 'DELETE', url: `/api/projects/${s.project.id}` });
  // Start inject's lazy promise before checking its in-flight state.
  const response = deletion.then((r) => r);
  await vi.waitFor(() => expect(s.engine.hooks.isProjectDeleting!(s.project.id)).toBe(true));
  expect(s.store.getProject(s.project.id)).toBeTruthy();
  expect((await app.inject({ method: 'POST', url: `/api/tasks/${task.id}/cancel` })).statusCode).toBe(409);
  // Callers outside HTTP (Telegram answers) are refused too.
  expect(() => s.engine.hooks.cancelTask!(task.id)).toThrow('deletion is in progress');
  const decision = s.store.createDecision({
    projectId: s.project.id,
    taskId: task.id,
    agentId: null,
    kind: 'merge',
    from: 'Merge gate',
    ref: 'PR #1',
    title: 'Merge?',
    context: '',
    options: [{ label: 'Merge now', detail: '', action: 'merge' }],
    recommended: 0,
  });
  await expect(answerDecision(s.store, s.engine.hooks, decision.id, 0, '', 'telegram')).rejects.toThrow(
    'deletion is in progress',
  );
  expect(s.store.getDecision(decision.id)!.status).toBe('open');
  release();
  expect((await response).statusCode).toBe(204);
  expect(s.store.getProject(s.project.id)).toBeNull();
  expect(fs.existsSync(path.join(s.config.dataDir, 'repos', s.project.id))).toBe(false);
  expect(openPr).not.toHaveBeenCalled();
  await app.close();
});

it('project deletion also stops and waits for planner work', async () => {
  const s = setup();
  const turn = s.engine.hooks.generatePlan!(s.project.id);
  await s.started;
  await s.engine.hooks.deleteProject!(s.project.id);
  await turn;
  expect(s.store.getProject(s.project.id)).toBeNull();
  expect(fs.existsSync(path.join(s.config.dataDir, 'repos', s.project.id))).toBe(false);
});

it('does not merge after a task is cancelled while the CI recheck is in flight', async () => {
  const s = setup();
  const task = s.store.createTask({ projectId: s.project.id, title: 'T', status: 'review' });
  s.store.updateTask(task.id, { prNumber: 1 });
  let finishChecks!: (checks: { state: 'success'; summary: string }) => void;
  vi.spyOn(s.engine.github, 'getPullRequestFiles').mockResolvedValue([]);
  vi.spyOn(s.engine.github, 'getChecks').mockImplementation(
    () =>
      new Promise((resolve) => {
        finishChecks = resolve;
      }),
  );
  const merge = vi.spyOn(s.engine.github, 'mergePullRequest');
  const checking = s.engine.gate.handle(s.store.getTask(task.id)!, {
    verdict: 'approve',
    summary: 'Good',
    comments: [],
    interfaceChange: false,
    risk: 'low',
  });
  const cancel = s.engine.hooks.cancelTask!(task.id);
  finishChecks({ state: 'success', summary: 'Passed' });
  await Promise.all([checking, cancel]);
  expect(merge).not.toHaveBeenCalled();
  expect(s.store.getTask(task.id)!.status).toBe('cancelled');
});
