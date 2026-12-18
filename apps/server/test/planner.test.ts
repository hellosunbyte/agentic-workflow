import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeGitHub } from '../src/github';
import { MockProvider } from '../src/providers';
import { createEngine } from '../src/engine';
import { ensureTeam } from '../src/services/team';
import { extractJson } from '../src/agents/output';
import { testContext } from './helpers';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup(script?: NonNullable<ConstructorParameters<typeof MockProvider>[0]>['script']) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-plan-'));
  dirs.push(dataDir);
  const ctx = testContext({ DATA_DIR: dataDir });
  const github = new FakeGitHub(dataDir);
  const mock = new MockProvider({ script });
  const engine = createEngine(ctx.config, ctx.store, { github, providers: () => mock });
  const project = ctx.store.createProject({
    name: 'Game',
    brief: 'Port the renderer to WebGL2. Add keyboard input. Save games in IndexedDB.',
    repo: 'me/game',
  });
  ensureTeam(ctx.store, project);
  return { ...ctx, engine, github, project };
}

describe('extractJson', () => {
  it('takes the last json fence, or the last object', () => {
    expect(extractJson('a ```json\n{"a":1}\n``` b ```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson('result: {"ok": {"x": 1}} done')).toEqual({ ok: { x: 1 } });
    expect(() => extractJson('no json')).toThrow();
  });
});

describe('Planner', () => {
  it('turns the brief into a draft plan, then publishes issues on approval', async () => {
    const { store, engine, github, project } = setup();
    await engine.planner.generate(project.id);

    const p = store.getProject(project.id)!;
    expect(p.status).toBe('plan_review');
    const tasks = store.listTasks(project.id);
    expect(tasks.length).toBe(3);
    expect(tasks.every((t) => t.status === 'draft')).toBe(true);
    expect(tasks[2]!.dependsOn).toEqual([tasks[1]!.id]);
    expect(store.listMilestones(project.id).map((m) => m.title)).toEqual([
      'Foundations',
      'Complete the brief',
    ]);
    expect(store.listRuns(project.id)[0]).toMatchObject({ role: 'planner', status: 'ok' });

    await engine.planner.approve(project.id);
    expect(store.getProject(project.id)).toMatchObject({ status: 'active', running: true });
    expect(store.listTasks(project.id).every((t) => t.status === 'ready' && t.issueNumber)).toBe(true);
    expect(github.snapshot('me/game').issues).toHaveLength(3);
  });

  it('regenerating replaces the draft plan', async () => {
    const { store, engine, project } = setup();
    await engine.planner.generate(project.id);
    await engine.planner.generate(project.id);
    expect(store.listTasks(project.id)).toHaveLength(3);
    expect(store.listMilestones(project.id)).toHaveLength(2);
  });

  it('goes back to draft and logs why when the plan is unusable', async () => {
    const { store, engine, project } = setup({ planner: () => 'I could not do it.' });
    await engine.planner.generate(project.id);
    expect(store.getProject(project.id)!.status).toBe('draft');
    expect(store.listEvents(project.id)[0]).toMatchObject({ type: 'plan.failed' });
  });
});
