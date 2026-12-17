import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeGitHub } from '../src/github';
import { MockProvider } from '../src/providers';
import { createEngine } from '../src/engine';
import { ensureTeam } from '../src/services/team';
import type { ReviewOutput } from '../src/agents/output';
import { git } from '../src/lib/git';
import { testContext } from './helpers';
import { answerDecision } from '../src/services/decisions';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function setup(
  script?: NonNullable<ConstructorParameters<typeof MockProvider>[0]>['script'],
  title = 'Add a todo list',
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-pipe-'));
  dirs.push(dataDir);
  const ctx = testContext({ DATA_DIR: dataDir });
  const github = new FakeGitHub(dataDir);
  const mock = new MockProvider({ script });
  const engine = createEngine(ctx.config, ctx.store, { github, providers: () => mock });
  const project = ctx.store.createProject({ name: 'Todo', brief: 'A todo app', repo: 'me/todo' });
  ensureTeam(ctx.store, project);
  const t = ctx.store.createTask({ projectId: project.id, title, acceptanceCriteria: ['Shows todos'] });
  await engine.tracker.publishPlan(project.id);
  ctx.store.updateProject(project.id, { status: 'active', running: true });
  const agents = ctx.store.listAgents(project.id);
  const dev = agents.find((a) => a.role === 'developer')!;
  const qa = agents.find((a) => a.role === 'qa')!;
  const reviewer = agents.find((a) => a.role === 'reviewer')!;
  const approvals: ReviewOutput[] = [];
  engine.pipeline.onApproved = async (_t, r) => void approvals.push(r);
  return {
    ...ctx,
    engine,
    github,
    project,
    task: ctx.store.getTask(t.id)!,
    dev,
    qa,
    reviewer,
    approvals,
    dataDir,
  };
}

describe('Pipeline', () => {
  it('holds repeated QA failures across engine restarts', async () => {
    const s = await setup({ qa: () => JSON.stringify({ result: 'fail', report: 'Still broken' }) });
    await s.engine.pipeline.develop(s.dev, s.task);
    for (let i = 0; i < 3; i++) {
      const engine = createEngine(s.config, s.store, {
        github: s.github,
        providers: () =>
          new MockProvider({
            script: { qa: () => JSON.stringify({ result: 'fail', report: 'Still broken' }) },
          }),
      });
      await engine.pipeline.test(s.qa, s.store.getTask(s.task.id)!);
    }
    expect(s.store.getTask(s.task.id)).toMatchObject({ status: 'waiting', qaFailures: 3 });
    expect(s.store.listDecisions({ status: 'open' })[0]!.options.map((o) => o.action)).toEqual([
      'retry',
      'close_task',
      'merge',
    ]);
    await answerDecision(
      s.store,
      s.engine.hooks,
      s.store.listDecisions({ status: 'open' })[0]!.id,
      0,
      'Retry',
    );
    expect(s.store.getTask(s.task.id)).toMatchObject({ status: 'ready', qaFailures: 0 });
  });

  it('asks instead of looping when rework on an existing PR makes no changes', async () => {
    const fallback = new MockProvider();
    let attempts = 0;
    const s = await setup({
      developer: async (req) =>
        ++attempts === 1
          ? (await fallback.run(req)).text
          : JSON.stringify({ status: 'done', summary: 'Nothing changed' }),
    });
    await s.engine.pipeline.develop(s.dev, s.task);
    await s.engine.pipeline.develop(s.dev, s.store.getTask(s.task.id)!);
    expect(s.store.getTask(s.task.id)!.status).toBe('waiting');
    expect(s.store.listDecisions({ status: 'open' })[0]!.title).toContain('without changing any files');
  });

  it('sends pushed WIP work to QA when the turn after a decision changes nothing', async () => {
    const fallback = new MockProvider();
    let attempts = 0;
    const s = await setup({
      developer: async (req) => {
        if (++attempts === 1) return (await fallback.run(req)).text;
        if (attempts === 2) {
          fs.writeFileSync(path.join(req.cwd, 'fix.md'), 'QA fix\n');
          return JSON.stringify({
            status: 'needs_decision',
            question: 'Which way?',
            context: 'Unclear',
            options: [
              { label: 'A', detail: 'a' },
              { label: 'B', detail: 'b' },
            ],
            recommendation: 0,
          });
        }
        return JSON.stringify({ status: 'done', summary: 'Fixes from before are complete' });
      },
    });
    await s.engine.pipeline.develop(s.dev, s.task);
    s.store.updateTask(s.task.id, { status: 'ready' });
    await s.engine.pipeline.develop(s.dev, s.store.getTask(s.task.id)!);
    expect(s.store.getTask(s.task.id)!.status).toBe('waiting');
    s.store.cancelDecision(s.store.listDecisions({ status: 'open' })[0]!.id);
    s.store.updateTask(s.task.id, { status: 'ready', resumeStatus: null });
    await s.engine.pipeline.develop(s.dev, s.store.getTask(s.task.id)!);
    expect(s.store.getTask(s.task.id)!.status).toBe('qa');
  });

  it('develops, opens a PR, passes QA and review, then hands over to the merge gate', async () => {
    const s = await setup();
    await s.engine.pipeline.develop(s.dev, s.task);
    let t = s.store.getTask(s.task.id)!;
    expect(t.status).toBe('qa');
    expect(t.prNumber).toBeTruthy();
    expect(t.branch).toBe('task/1-add-a-todo-list');
    expect(s.store.getAgent(s.dev.id)!.status).toBe('idle');
    const files = await s.github.getPullRequestFiles('me/todo', t.prNumber!);
    expect(files.map((f) => f.filename)).toEqual(['notes/task-1.md']);
    expect(s.github.snapshot('me/todo').issues[0]!.labels).toEqual(['in-review']);

    await s.engine.pipeline.test(s.qa, t);
    t = s.store.getTask(s.task.id)!;
    expect(t.status).toBe('review');

    await s.engine.pipeline.review(s.reviewer, t);
    expect(s.approvals).toHaveLength(1);
    expect(s.approvals[0]!.verdict).toBe('approve');
    expect(s.store.getTask(s.task.id)!.timeline.map((e) => e.stage)).toEqual([
      'Planned',
      'Coding',
      'QA tests',
      'Review',
    ]);
    expect(
      s.store
        .listRuns(s.project.id)
        .map((r) => r.role)
        .sort(),
    ).toEqual(['developer', 'qa', 'reviewer']);
  });

  it('asks you when the developer needs a decision, keeping the work on the branch', async () => {
    const s = await setup(undefined, 'Use OGG or MIDI?');
    await s.engine.pipeline.develop(s.dev, s.task);
    const t = s.store.getTask(s.task.id)!;
    expect(t.status).toBe('waiting');
    const [d] = s.store.listDecisions({ projectId: s.project.id, status: 'open' });
    expect(d).toMatchObject({
      kind: 'question',
      from: s.dev.name,
      title: 'Use OGG or MIDI?',
      recommended: 0,
    });
    expect(d!.options.map((o) => o.action)).toEqual(['answer', 'answer']);
    expect(s.store.getAgent(s.dev.id)!.status).toBe('idle');
    expect(s.github.snapshot('me/todo').issues[0]!.labels).toEqual(['needs-decision']);
  });

  it('sends a failing PR back to the developer with the QA report', async () => {
    const s = await setup({ qa: () => '```json\n{"result":"fail","report":"The list is empty"}\n```' });
    await s.engine.pipeline.develop(s.dev, s.task);
    await s.engine.pipeline.test(s.qa, s.store.getTask(s.task.id)!);
    const t = s.store.getTask(s.task.id)!;
    expect(t.status).toBe('ready');
    expect(t.notes.at(-1)).toContain('The list is empty');
  });

  it('runs the project test command and fails QA when it fails', async () => {
    const s = await setup();
    s.store.updateProject(s.project.id, { settings: { testCommand: 'echo boom && exit 3' } });
    await s.engine.pipeline.develop(s.dev, s.task);
    await s.engine.pipeline.test(s.qa, s.store.getTask(s.task.id)!);
    const t = s.store.getTask(s.task.id)!;
    expect(t.status).toBe('ready');
    expect(t.notes.at(-1)).toContain('failed');
  });

  it('continues the same branch on a fix round and updates the PR', async () => {
    const s = await setup({
      reviewer: () => '```json\n{"verdict":"request_changes","summary":"Add tests","comments":[]}\n```',
    });
    await s.engine.pipeline.develop(s.dev, s.task);
    await s.engine.pipeline.test(s.qa, s.store.getTask(s.task.id)!);
    await s.engine.pipeline.review(s.reviewer, s.store.getTask(s.task.id)!);
    let t = s.store.getTask(s.task.id)!;
    expect(t).toMatchObject({ status: 'ready', reviewRounds: 1 });
    const pr = t.prNumber;
    await s.engine.pipeline.develop(s.dev, t);
    t = s.store.getTask(s.task.id)!;
    expect(t.prNumber).toBe(pr);
    expect(t.status).toBe('qa');
    const bare = await s.github.cloneUrl('me/todo');
    expect(Number(await git(['rev-list', '--count', `main..${t.branch}`], bare))).toBe(2);
  });

  it('asks you after repeated failures', async () => {
    const s = await setup({ developer: () => 'no json here' });
    for (let i = 0; i < 3; i++) await s.engine.pipeline.develop(s.dev, s.store.getTask(s.task.id)!);
    expect(s.store.getTask(s.task.id)!.status).toBe('waiting');
    const [d] = s.store.listDecisions({ projectId: s.project.id, status: 'open' });
    expect(d!.options.map((o) => o.action)).toEqual(['retry', 'close_task']);
  });
});
