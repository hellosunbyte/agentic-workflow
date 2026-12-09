import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createEngine } from '../src/engine';
import { FakeGitHub } from '../src/github';
import type { AgentProvider } from '../src/providers';
import { ensureTeam } from '../src/services/team';
import { testContext } from './helpers';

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
