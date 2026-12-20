import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeGitHub } from '../src/github';
import { MockProvider } from '../src/providers';
import { createEngine } from '../src/engine';
import { ensureTeam, setProjectStaff } from '../src/services/team';
import { git } from '../src/lib/git';
import { testContext } from './helpers';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function setup(
  opts: {
    brief?: string;
    settings?: Parameters<ReturnType<typeof testContext>['store']['createProject']>[0]['settings'];
    mock?: ConstructorParameters<typeof MockProvider>[0];
  } = {},
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-disp-'));
  dirs.push(dataDir);
  const ctx = testContext({ DATA_DIR: dataDir });
  const github = new FakeGitHub(dataDir);
  const mock = new MockProvider(opts.mock);
  const engine = createEngine(ctx.config, ctx.store, { github, providers: () => mock });
  const project = ctx.store.createProject({
    name: 'Todo',
    brief:
      opts.brief ??
      'Show a list of todos. Let users add todos. Let users complete todos. Save todos locally.',
    repo: 'me/todo',
    settings: opts.settings,
  });
  ensureTeam(ctx.store, project);
  await engine.planner.generate(project.id);
  await engine.planner.approve(project.id);
  const runUntilSettled = async (max = 60) => {
    for (let i = 0; i < max; i++) {
      await engine.dispatcher.tick();
      await engine.dispatcher.idle();
      const p = ctx.store.getProject(project.id)!;
      const tasks = ctx.store.listTasks(project.id);
      if (p.status === 'done' || tasks.every((t) => ['done', 'waiting', 'cancelled'].includes(t.status))) {
        await engine.dispatcher.tick();
        return;
      }
    }
  };
  return { ...ctx, engine, github, project, runUntilSettled };
}

describe('Dispatcher', () => {
  it('recovers legacy queued tasks without issues as planned tasks that can be published', async () => {
    const s = await setup();
    const task = s.store.createTask({ projectId: s.project.id, title: 'Unpublished', status: 'ready' });
    s.engine.dispatcher.recover();
    expect(s.store.getTask(task.id)!.status).toBe('draft');
  });

  it('finishes a project when every task was cancelled', async () => {
    const s = await setup();
    for (const t of s.store.listTasks(s.project.id)) s.store.updateTask(t.id, { status: 'cancelled' });
    await s.engine.dispatcher.tick();
    expect(s.store.getProject(s.project.id)).toMatchObject({ status: 'done', running: false });
  });

  it('waits for the previous role to finish cleanup before handing off a task', async () => {
    const s = await setup({ settings: { maxConcurrency: 1 } });
    const [task] = s.store.listTasks(s.project.id);
    let release!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      release = resolve;
    });
    const develop = vi.spyOn(s.engine.pipeline, 'develop').mockImplementation(async (_agent, t) => {
      s.store.updateTask(t.id, { status: 'qa' });
      await cleanup;
    });
    const test = vi.spyOn(s.engine.pipeline, 'test').mockResolvedValue();
    await s.engine.dispatcher.tick();
    await s.engine.dispatcher.tick();
    expect(test).not.toHaveBeenCalled();
    release();
    await s.engine.dispatcher.idle();
    await s.engine.dispatcher.tick();
    expect(test).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: task!.id }));
    await s.engine.dispatcher.idle();
    develop.mockRestore();
  });

  // Many real git runs: close to the default 5 s when the whole suite runs in parallel.
  it('runs the whole plan to done: code, QA, review, auto-merge', { timeout: 15_000 }, async () => {
    const s = await setup();
    await s.runUntilSettled();
    const tasks = s.store.listTasks(s.project.id);
    expect(tasks.length).toBe(4);
    expect(tasks.every((t) => t.status === 'done')).toBe(true);
    expect(s.store.getProject(s.project.id)).toMatchObject({ status: 'done', running: false });
    const log = await git(['log', '--oneline', 'main'], await s.github.cloneUrl('me/todo'));
    expect(log.split('\n')).toHaveLength(5); // initial + 4 squash merges
    expect(s.store.projectStats(s.project.id)).toMatchObject({
      tasksDone: 4,
      shippedThisWeek: 4,
      decisionsOpen: 0,
    });
    expect(s.store.listAgents(s.project.id).every((a) => a.status === 'idle')).toBe(true);
  });

  it('respects max concurrency and dependencies', async () => {
    const s = await setup({ settings: { maxConcurrency: 1 } });
    await s.engine.dispatcher.tick();
    const coding = s.store.listTasks(s.project.id).filter((t) => t.status === 'coding');
    expect(coding).toHaveLength(1);
    await s.engine.dispatcher.idle();
    // task 3 depends on task 2 in the mock plan: never started before 2 is done
    await s.runUntilSettled();
    const [, t2, t3] = s.store.listTasks(s.project.id);
    const merged = (t: typeof t2) => t!.timeline.find((e) => e.stage === 'Merged')!.at;
    const started = (t: typeof t3) => t!.timeline.find((e) => e.stage === 'Coding')!.at;
    expect(started(t3) >= merged(t2)).toBe(true);
  });

  it('holds PRs that add dependencies for your decision', async () => {
    const s = await setup({
      brief: 'Add a date picker to the form.',
      mock: {
        script: {
          developer: (req) => {
            fs.writeFileSync(
              path.join(req.cwd, 'package.json'),
              '{\n  "dependencies": {\n    "date-fns": "^4.0.0"\n  }\n}\n',
            );
            return '```json\n{"status":"done","summary":"Added date-fns"}\n```';
          },
        },
      },
    });
    await s.runUntilSettled();
    const [t] = s.store.listTasks(s.project.id);
    expect(t!.status).toBe('waiting');
    const [d] = s.store.listDecisions({ projectId: s.project.id, status: 'open' });
    expect(d).toMatchObject({ kind: 'merge', from: 'Merge gate', recommended: 0 });
    expect(d!.context).toContain('date-fns');
  });

  it('does nothing while paused', async () => {
    const s = await setup();
    s.store.updateProject(s.project.id, { running: false });
    await s.engine.dispatcher.tick();
    expect(s.store.listTasks(s.project.id).every((t) => t.status === 'ready')).toBe(true);
  });

  it('works with a team from Staff, giving each QA member a different PR', async () => {
    const s = await setup();
    const qa = ['Quinn', 'Rae'].map((name) =>
      s.store.createStaff({
        name,
        role: 'qa',
        title: '',
        engine: 'mock',
        connectionId: null,
        model: '',
        instructions: '',
        githubAppId: null,
      }),
    );
    setProjectStaff(
      s.store,
      s.project,
      qa.map((m) => m.id),
    );
    const qaAgents = s.store.listAgents(s.project.id).filter((a) => a.role === 'qa');
    expect(qaAgents.map((a) => a.name)).toEqual(['Quinn', 'Rae']);

    // Hold several PRs in QA at once, then let one tick hand them out.
    for (const t of s.store.listTasks(s.project.id).slice(0, 2)) s.store.updateTask(t.id, { status: 'qa' });
    s.store.updateProject(s.project.id, { running: true });
    const started: string[] = [];
    const test = s.engine.pipeline.test.bind(s.engine.pipeline);
    s.engine.pipeline.test = async (agent, task) => {
      started.push(`${agent.name}:${task.id}`);
      return test(agent, task);
    };
    s.engine.pipeline.develop = async () => undefined;
    await s.engine.dispatcher.dispatch(s.store.getProject(s.project.id)!);
    await s.engine.dispatcher.idle();
    expect(started).toHaveLength(2);
    expect(new Set(started.map((x) => x.split(':')[0]))).toEqual(new Set(['Quinn', 'Rae']));
    expect(new Set(started.map((x) => x.split(':')[1])).size).toBe(2);
  });

  it('lets a busy auto agent finish when Staff take its role, then retires it', async () => {
    const s = await setup();
    const [first, second] = s.store.listTasks(s.project.id);
    s.store.updateTask(first!.id, { status: 'qa' });
    s.store.updateProject(s.project.id, { running: true });
    s.engine.pipeline.develop = async () => undefined;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const started: string[] = [];
    s.engine.pipeline.test = async (agent) => {
      started.push(agent.name);
      if (!agent.staffId) await gate;
    };
    await s.engine.dispatcher.dispatch(s.store.getProject(s.project.id)!);
    const auto = s.store.listAgents(s.project.id).find((a) => a.role === 'qa')!;
    expect(started).toEqual([auto.name]);
    expect(s.engine.dispatcher.isBusy(auto.id)).toBe(true);

    // Its database row still says idle; the busy check keeps it on the team.
    const quinn = s.store.createStaff({
      name: 'Quinn',
      role: 'qa',
      title: '',
      engine: 'mock',
      connectionId: null,
      model: '',
      instructions: '',
      githubAppId: null,
    });
    setProjectStaff(s.store, s.project, [quinn.id], s.engine.dispatcher.isBusy);
    expect(s.store.getAgent(auto.id)).toBeTruthy();

    // New QA work goes to Quinn only.
    s.store.updateTask(second!.id, { status: 'qa' });
    await s.engine.dispatcher.dispatch(s.store.getProject(s.project.id)!);
    expect(started).toEqual([auto.name, 'Quinn']);

    release();
    await s.engine.dispatcher.idle();
    expect(s.store.getAgent(auto.id)).toBeNull();
    expect(
      s.store
        .listAgents(s.project.id)
        .filter((a) => a.role === 'qa')
        .map((a) => a.name),
    ).toEqual(['Quinn']);
  });
});

describe('Dispatcher with Staff taking over', () => {
  const staffMember = (s: ReturnType<typeof testContext>, name: string, role: 'planner' | 'developer') =>
    s.store.createStaff({
      name,
      role,
      title: '',
      engine: 'mock',
      connectionId: null,
      model: '',
      instructions: '',
      githubAppId: null,
    });

  it('keeps to the concurrency limit while a replaced auto developer finishes', async () => {
    const s = await setup({ settings: { maxConcurrency: 1 } });
    s.store.updateProject(s.project.id, { running: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const started: string[] = [];
    s.engine.pipeline.develop = async (agent) => {
      started.push(agent.name);
      if (!agent.staffId) await gate;
    };
    await s.engine.dispatcher.dispatch(s.store.getProject(s.project.id)!);
    expect(started).toHaveLength(1);

    const ada = staffMember(s, 'Ada', 'developer');
    setProjectStaff(s.store, s.project, [ada.id], s.engine.dispatcher.isBusy);
    await s.engine.dispatcher.dispatch(s.store.getProject(s.project.id)!);
    expect(started).toHaveLength(1);

    release();
    await s.engine.dispatcher.idle();
    await s.engine.dispatcher.dispatch(s.store.getProject(s.project.id)!);
    expect(started).toContain('Ada');
  });

  it('stops whichever planner is running and retires a replaced auto planner after its turn', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-disp-'));
    dirs.push(dataDir);
    const ctx = testContext({ DATA_DIR: dataDir });
    let entered!: () => void;
    const running = new Promise<void>((r) => (entered = r));
    const mock = new MockProvider({
      script: {
        planner: (req) =>
          new Promise<string>((_, reject) => {
            entered();
            req.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
      },
    });
    const engine = createEngine(ctx.config, ctx.store, {
      github: new FakeGitHub(dataDir),
      providers: () => mock,
    });
    const project = ctx.store.createProject({ name: 'P', brief: 'Build a thing.', repo: 'me/p' });
    ensureTeam(ctx.store, project);
    const auto = ctx.store.listAgents(project.id).find((a) => a.role === 'planner')!;

    const turn = engine.hooks.generatePlan!(project.id).catch(() => undefined);
    await running;
    const sage = staffMember(ctx, 'Sage', 'planner');
    setProjectStaff(ctx.store, project, [sage.id], engine.hooks.isAgentBusy);
    expect(ctx.store.getAgent(auto.id)).toBeTruthy();

    await engine.hooks.stopPlanner!(project.id);
    await turn;
    expect(
      ctx.store
        .listAgents(project.id)
        .filter((a) => a.role === 'planner')
        .map((a) => a.name),
    ).toEqual(['Sage']);
  });
});
