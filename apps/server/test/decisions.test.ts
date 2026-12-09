import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeGitHub } from '../src/github';
import { MockProvider } from '../src/providers';
import { createEngine } from '../src/engine';
import { ensureTeam } from '../src/services/team';
import { answerDecision } from '../src/services/decisions';
import { TelegramNotifier } from '../src/services/telegram';
import { testContext } from './helpers';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const addDependency: NonNullable<ConstructorParameters<typeof MockProvider>[0]>['script'] = {
  developer: (req) => {
    fs.writeFileSync(
      path.join(req.cwd, 'package.json'),
      '{\n  "dependencies": {\n    "date-fns": "^4.0.0"\n  }\n}\n',
    );
    return '```json\n{"status":"done","summary":"Added date-fns"}\n```';
  },
};

async function setup(brief: string, mock?: ConstructorParameters<typeof MockProvider>[0]) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-dec-'));
  dirs.push(dataDir);
  const ctx = testContext({ DATA_DIR: dataDir });
  const github = new FakeGitHub(dataDir);
  const provider = new MockProvider(mock);
  const engine = createEngine(ctx.config, ctx.store, { github, providers: () => provider });
  const project = ctx.store.createProject({ name: 'Todo', brief, repo: 'me/todo' });
  ensureTeam(ctx.store, project);
  await engine.planner.generate(project.id);
  await engine.planner.approve(project.id);
  const settle = async () => {
    for (let i = 0; i < 40; i++) {
      await engine.dispatcher.tick();
      await engine.dispatcher.idle();
      const tasks = ctx.store.listTasks(project.id);
      if (tasks.every((t) => ['done', 'waiting', 'cancelled'].includes(t.status))) return;
    }
  };
  const answer = (index: number, note = '') => {
    const [d] = ctx.store.listDecisions({ projectId: project.id, status: 'open' });
    return answerDecision(ctx.store, engine.hooks, d!.id, index, note);
  };
  return { ...ctx, engine, github, project, settle, answer };
}

describe('Decisions', () => {
  it('reopens an answer when its action throws and allows a retry', async () => {
    const s = await setup('Add a date picker to the form.', { script: addDependency });
    await s.settle();
    const [d] = s.store.listDecisions({ status: 'open' });
    const merge = vi.spyOn(s.engine.gate, 'merge').mockRejectedValueOnce(new Error('Git unavailable'));
    await expect(s.answer(0)).rejects.toThrow('Git unavailable');
    expect(s.store.getDecision(d!.id)).toMatchObject({ status: 'open', answer: null, answeredAt: null });
    expect(s.store.getTask(d!.taskId!)!.status).toBe('waiting');
    await s.answer(0);
    expect(merge).toHaveBeenCalledTimes(2);
    expect(s.store.getDecision(d!.id)!.status).toBe('answered');
    expect(s.store.getTask(d!.taskId!)!.status).toBe('done');
  });

  it('a developer question waits for you, then resumes with your answer', async () => {
    const fallback = new MockProvider();
    const s = await setup('Store todos persistently.', {
      script: {
        developer: async (req) => {
          if (/Decision from you:/.test(req.prompt)) return (await fallback.run(req)).text;
          return JSON.stringify({
            status: 'needs_decision',
            question: 'The existing storage adapter is unavailable. Which replacement should I use?',
            context: 'Implementation uncovered a decision after planning.',
            options: [
              { label: 'Option A', detail: 'Local storage' },
              { label: 'Option B', detail: 'IndexedDB' },
            ],
            recommendation: 1,
          });
        },
      },
    });
    await s.settle();
    let [t] = s.store.listTasks(s.project.id);
    expect(t!.status).toBe('waiting');
    const [d] = s.store.listDecisions({ projectId: s.project.id, status: 'open' });
    expect(d).toMatchObject({ kind: 'question', options: [{ label: 'Option A' }, { label: 'Option B' }] });

    await s.answer(1, 'Use IndexedDB');
    t = s.store.getTask(t!.id) ?? undefined;
    expect(t!.notes.at(-1)).toContain('Decision from you');
    expect(t!.notes.at(-1)).toContain('Use IndexedDB');
    expect(t!.status).not.toBe('waiting');

    await s.settle();
    expect(s.store.getTask(t!.id)!.status).toBe('done');
    expect(s.store.listAgents(s.project.id).some((a) => a.status === 'waiting')).toBe(false);
  });

  it('a held PR is merged when you approve it', async () => {
    const s = await setup('Add a date picker to the form.', { script: addDependency });
    await s.settle();
    await s.answer(0);
    const [t] = s.store.listTasks(s.project.id);
    expect(t!.status).toBe('done');
    expect(t!.timeline.at(-1)).toMatchObject({ stage: 'Merged', note: 'Merged by you' });
    expect(s.store.listEvents(s.project.id).some((e) => e.type === 'task.merged')).toBe(true);
  });

  it('request changes sends the task back to the developer with your note', async () => {
    const s = await setup('Add a date picker to the form.', { script: addDependency });
    await s.settle();
    await s.answer(1, 'Use the native input instead');
    const [t] = s.store.listTasks(s.project.id);
    expect(t).toMatchObject({ status: 'ready', reviewRounds: 0 });
    expect(t!.notes.at(-1)).toBe('You requested changes: Use the native input instead');
  });

  it('closing the PR cancels the task', async () => {
    const s = await setup('Add a date picker to the form.', { script: addDependency });
    await s.settle();
    await s.answer(2);
    const [t] = s.store.listTasks(s.project.id);
    expect(t!.status).toBe('cancelled');
    expect(
      s.github
        .snapshot('me/todo')
        .issues.filter((i) => i.pr)
        .every((i) => i.state === 'closed'),
    ).toBe(true);
  });

  it('cannot be answered twice', async () => {
    const s = await setup('Add a date picker to the form.', { script: addDependency });
    await s.settle();
    const [d] = s.store.listDecisions({ projectId: s.project.id, status: 'open' });
    await s.answer(0);
    await expect(answerDecision(s.store, s.engine.hooks, d!.id, 1, '')).rejects.toThrow('already answered');
  });
});

describe('Telegram', () => {
  function telegram(chatId = '42') {
    const ctx = testContext({ TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_CHAT_ID: chatId });
    const calls: { method: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ method: String(url).split('/').at(-1)!, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true, result: [] }));
    }) as unknown as typeof fetch;
    const answered: string[] = [];
    const hooks = { onDecisionAnswered: async (id: string) => void answered.push(id) };
    const notifier = new TelegramNotifier(ctx.store, ctx.bus, ctx.config, hooks, fetchImpl);
    const project = ctx.store.createProject({ name: 'Todo', brief: 'x', repo: 'me/todo' });
    const decision = () =>
      ctx.store.createDecision({
        projectId: project.id,
        taskId: null,
        agentId: null,
        kind: 'question',
        from: 'Atlas',
        ref: 'plan',
        title: 'Which <db>?',
        context: 'Pick one',
        options: [
          { label: 'SQLite', detail: '', action: 'answer' },
          { label: 'Postgres', detail: '', action: 'answer' },
        ],
        recommended: 0,
      });
    return { ...ctx, notifier, calls, answered, decision };
  }

  it('sends each new decision once, with a button per option', async () => {
    const t = telegram();
    const d = t.decision();
    const event = t.store.listEvents(d.projectId).find((e) => e.type === 'decision.created')!;
    await t.notifier.onEvent(event);
    await t.notifier.onEvent(event);
    const sent = t.calls.filter((c) => c.method === 'sendMessage');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.chat_id).toBe('42');
    expect(sent[0]!.body.text).toContain('Which &lt;db&gt;?');
    expect(sent[0]!.body.reply_markup).toEqual({
      inline_keyboard: [
        [{ text: '1. SQLite', callback_data: `d:${d.id}:0` }],
        [{ text: '2. Postgres', callback_data: `d:${d.id}:1` }],
      ],
    });
  });

  it('a button press answers the decision', async () => {
    const t = telegram();
    const d = t.decision();
    await t.notifier.onButton({
      id: 'q1',
      data: `d:${d.id}:1`,
      message: { message_id: 7, chat: { id: 42 } },
    });
    expect(t.store.getDecision(d.id)).toMatchObject({ status: 'answered', answer: { optionIndex: 1 } });
    expect(t.answered).toEqual([d.id]);
    expect(t.calls.find((c) => c.method === 'answerCallbackQuery')!.body.text).toBe('Sent: Postgres');
    expect(t.store.listEvents(d.projectId)[0]!.message).toContain('(Telegram)');
  });

  it('ignores presses from other chats', async () => {
    const t = telegram();
    const d = t.decision();
    await t.notifier.onButton({
      id: 'q1',
      data: `d:${d.id}:0`,
      message: { message_id: 7, chat: { id: 99 } },
    });
    expect(t.store.getDecision(d.id)!.status).toBe('open');
    expect(t.calls.find((c) => c.method === 'answerCallbackQuery')!.body.text).toBe(
      'Not allowed from this chat',
    );
  });
});
