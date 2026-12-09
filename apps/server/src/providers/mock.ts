import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PlanMessage } from '@control-room/shared';
import type { AgentProvider, AgentRunRequest, AgentRunResult } from './types';

type Script = (req: AgentRunRequest) => string | Promise<string>;

/**
 * Deterministic stand-in for a model, for demos (AGENT_PROVIDER_OVERRIDE=mock) and tests.
 * - planner: clarifies questions in the brief before returning two milestones of tasks
 * - developer: writes notes/task-<n>.md; asks you a question when the task title ends with "?"
 * - qa: passes; reviewer: approves
 * Pass a script to override any of it.
 */
export class MockProvider implements AgentProvider {
  readonly id = 'mock' as const;

  constructor(
    private opts: {
      delayMs?: number;
      costUsd?: number;
      script?: Partial<Record<AgentRunRequest['role'], Script>>;
    } = {},
  ) {}

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    if (this.opts.delayMs) await sleep(this.opts.delayMs, undefined, { signal: req.signal });
    const script = this.opts.script?.[req.role];
    const text = script ? await script(req) : this.defaultFor(req);
    return {
      text,
      costUsd: this.opts.costUsd ?? 0.05,
      inputTokens: 1000,
      outputTokens: 200,
      costEstimated: false,
    };
  }

  private defaultFor(req: AgentRunRequest): string {
    switch (req.role) {
      case 'planner':
        return req.systemPrompt.includes('This is discussion only.')
          ? mockDiscussion(req.prompt)
          : mockPlan(req.prompt);
      case 'developer':
        return mockDevelop(req);
      case 'qa':
        req.onProgress?.('Ran the checks');
        return '```json\n{"result":"pass","report":"All acceptance criteria checked (mock QA)."}\n```';
      case 'reviewer':
        return '```json\n{"verdict":"approve","summary":"Looks good (mock review).","comments":[],"interfaceChange":false,"risk":"low"}\n```';
    }
  }
}

function plannerHistory(prompt: string): Pick<PlanMessage, 'role' | 'content' | 'kind'>[] {
  const line = /Planner conversation, oldest first:\n([^\n]+)/.exec(prompt)?.[1];
  return line ? JSON.parse(line) : [];
}

function mockDiscussion(prompt: string): string {
  const choice = plannerHistory(prompt)
    .filter((m) => m.role === 'user' && !m.kind)
    .at(-1);
  return JSON.stringify({
    status: 'discussion',
    message: choice
      ? `I will carry this decision into planning: ${choice.content}\n\nWe can keep the first release focused, then expand after feedback. What other trade-offs would you like to explore? Press Start planning when you are ready.`
      : 'Two possible directions:\n\n1. A focused first release: fewer features, faster feedback and simpler maintenance.\n2. A broader launch: more complete workflows, with extra development and testing time.\n\nI recommend starting with the smallest useful workflow. Which direction fits your goals, and are offline access or external integrations important?',
  });
}

function mockPlan(prompt: string): string {
  const brief = /<brief>\n?([\s\S]*?)\n?<\/brief>/.exec(prompt)?.[1] ?? prompt;
  const sentences = brief
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim().replace(/[.!]$/, ''))
    .filter((s) => s.length > 8)
    .slice(0, 6);
  const items = sentences.length ? sentences : ['Set up the project', 'Build the first feature'];
  const history = plannerHistory(prompt);
  const questions = items.filter((s) => s.endsWith('?'));
  const answers = new Map<string, string>();
  let pending: string | undefined;
  for (const message of history) {
    if (message.kind === 'brief') continue;
    if (message.role === 'assistant') {
      pending = questions.find((question) => message.content === `Before I finish the plan: ${question}`);
    } else if (pending) {
      answers.set(pending, message.content);
      pending = undefined;
    }
  }
  const question = questions.find((q) => !answers.has(q));
  if (question)
    return JSON.stringify({ status: 'needs_input', message: `Before I finish the plan: ${question}` });
  const latest = history.filter((m) => m.role === 'user' && !m.kind).at(-1);
  if (
    !questions.length &&
    latest &&
    !prompt.includes('Start planning. Ask for clarification') &&
    /\?$|^(why|how|explain|what)\b/i.test(latest.content)
  ) {
    return JSON.stringify({
      status: 'discussion',
      message:
        'The plan groups independent tasks so developers can work in parallel, and dependencies keep prerequisite work first (mock planner).',
    });
  }
  const resolved = items.map((item) =>
    answers.has(item) ? `${item.replace(/\?$/, '')}: ${answers.get(item)}` : item,
  );
  const decisions = history.filter((m) => m.role === 'user' && !m.kind).map((m) => m.content);
  const tasks = resolved.map((s, i) => ({
    key: `t${i + 1}`,
    title: s.length > 70 ? s.slice(0, 67) + '…' : s,
    body: `Implement: ${s}.${decisions.length ? `\n\nDiscussion decisions:\n${decisions.join('\n')}` : ''}`,
    acceptanceCriteria: [`${s} works as described in the brief`, 'Tests cover the change'],
    dependsOn: i > 0 && i % 2 === 0 ? [`t${i}`] : [],
  }));
  const half = Math.ceil(tasks.length / 2);
  const plan = {
    status: 'ready',
    message: 'The plan is ready for your review. All planning questions have been answered.',
    milestones: [
      { title: 'Foundations', tasks: tasks.slice(0, half) },
      { title: 'Complete the brief', tasks: tasks.slice(half) },
    ].filter((m) => m.tasks.length),
  };
  return 'Here is the plan.\n\n```json\n' + JSON.stringify(plan, null, 2) + '\n```';
}

function mockDevelop(req: AgentRunRequest): string {
  const issue = /Issue: #(\d+)/.exec(req.prompt)?.[1] ?? '0';
  const title = /Title: (.+)/.exec(req.prompt)?.[1]?.trim() ?? 'task';
  const answered = /Decision from you:/.test(req.prompt);
  if (title.endsWith('?') && !answered) {
    return (
      '```json\n' +
      JSON.stringify({
        status: 'needs_decision',
        question: title,
        context: 'The brief does not say which way to go, and the choice changes the rest of the work.',
        options: [
          { label: 'Option A', detail: 'Simpler; ships sooner.' },
          { label: 'Option B', detail: 'More work; closer to the original.' },
        ],
        recommendation: 0,
      }) +
      '\n```'
    );
  }
  const file = path.join(req.cwd, 'notes', `task-${issue}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const round = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').length : 0;
  fs.appendFileSync(file, round ? `Update ${round}\n` : `# ${title}\n\nDone by the mock developer.\n`);
  req.onProgress?.(`Wrote notes/task-${issue}.md`);
  return '```json\n' + JSON.stringify({ status: 'done', summary: `Implemented ${title} (mock).` }) + '\n```';
}
