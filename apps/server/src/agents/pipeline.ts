import fs from 'node:fs';
import path from 'node:path';
import { duration, type Agent, type DecisionOption, type Project, type Task } from '@control-room/shared';
import type { Store } from '../db/store';
import type { GitHubClient, Tracker } from '../github';
import { runCommand } from '../lib/shell';
import { developerSchema, parseOutput, qaSchema, reviewSchema, type ReviewOutput } from './output';
import {
  DEFAULT_CHECKLIST,
  DEVELOPER_SYSTEM,
  QA_SYSTEM,
  REVIEWER_SYSTEM,
  developerPrompt,
  qaPrompt,
  reviewerPrompt,
} from './prompts';
import type { AgentRunner } from './runner';
import { UsagePausedError } from './usage-limits';
import type { Workspace } from './workspace';
import { qaRework } from '../workflow/rework';

const MAX_FAILURES = 3;
const UNFINISHED_NOTE =
  'An earlier attempt stopped partway at a usage limit. Its unfinished work is already on this branch: review it (git log, git diff) and continue from there.';

const ref = (t: Task) => (t.prNumber ? `PR #${t.prNumber}` : `#${t.issueNumber ?? '?'}`);

/** Called when the reviewer approves; the merge gate decides what happens next. */
export type ApprovalHandler = (task: Task, review: ReviewOutput) => Promise<void>;

/**
 * What each role does with a task:
 *   developer: ready → coding → (PR) → qa      | asks you → waiting
 *   QA:        qa → review                      | fails → back to the developer
 *   reviewer:  review → merge gate              | changes requested → back to the developer
 */
export class Pipeline {
  private failures = new Map<string, number>();
  onApproved: ApprovalHandler = async () => {};

  constructor(
    private store: Store,
    private runner: AgentRunner,
    private workspace: Workspace,
    private tracker: Tracker,
    private github: GitHubClient,
  ) {}

  /* ------------------------------ developer ------------------------------ */

  async develop(agent: Agent, task: Task): Promise<void> {
    return this.runner.operation(agent, (signal) => this.developTurn(agent, task, signal));
  }

  private async developTurn(agent: Agent, task: Task, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const project = this.store.getProject(task.projectId)!;
    const branch = task.branch ?? this.workspace.branchName(task.issueNumber, task.title);
    const started = new Date().toISOString();
    task = await this.tracker.setStatus(task.id, 'coding', {
      assigneeId: agent.id,
      branch,
      resumeStatus: null,
    });
    this.store.resetTimelineAfter(task.id, 'Coding');
    this.store.addTimeline(task.id, 'Coding', `${agent.name} started`);
    this.store.updateAgent(agent.id, {
      status: 'working',
      currentTaskId: task.id,
      activity: `${ref(task)} ${task.title}`,
    });
    this.addFocus(agent, task);
    this.store.addEvent({
      projectId: project.id,
      agentId: agent.id,
      taskId: task.id,
      type: 'task.started',
      message: `${agent.name} started ${ref(task)} ${task.title}`,
    });

    let dir: string | null = null;
    try {
      signal.throwIfAborted();
      dir = await this.workspace.worktree(project, branch, signal);
      signal.throwIfAborted();
      if (task.prNumber && (await this.workspace.mergeBase(dir, project.baseBranch)) === 'conflict') {
        task = this.store.updateTask(task.id, {
          notes: [
            ...task.notes,
            `The branch conflicts with ${project.baseBranch}; resolve the merge conflicts (files with conflict markers) first.`,
          ],
        });
      }
      await this.setup(project, dir, agent);
      signal.throwIfAborted();
      const deps = task.dependsOn.map((id) => this.store.getTask(id)).filter((t): t is Task => Boolean(t));
      const result = await this.runner.run(agent, {
        taskId: task.id,
        systemPrompt: DEVELOPER_SYSTEM,
        prompt: developerPrompt(project, task, deps),
        cwd: dir,
        access: 'write',
        activity: `${ref(task)} ${task.title}`,
      });
      const out = parseOutput(developerSchema, result.text);
      signal.throwIfAborted();

      if (out.status === 'needs_decision') {
        // Keep the work so far, ask, and move on to other work.
        await this.workspace
          .commitAndPush(project, dir, branch, `WIP #${task.issueNumber}: ${task.title}`, signal)
          .catch(() => false);
        signal.throwIfAborted();
        this.store.addTimeline(task.id, 'Coding', `${agent.name} paused: needs your decision`);
        await this.tracker.setStatus(task.id, 'waiting', { resumeStatus: 'ready' });
        this.store.createDecision({
          projectId: project.id,
          taskId: task.id,
          agentId: agent.id,
          kind: 'question',
          from: agent.name,
          ref: `task #${task.issueNumber}`,
          title: out.question,
          context: out.context,
          options: out.options.map((o) => ({ ...o, action: 'answer' as const })),
          recommended:
            out.recommendation !== null && out.recommendation < out.options.length
              ? out.recommendation
              : null,
        });
        await this.tracker.comment(
          task.id,
          `**${agent.name} needs a decision:** ${out.question}\n\n${out.context}\n\n${out.options.map((o, i) => `${i + 1}. **${o.label}** — ${o.detail}`).join('\n')}`,
        );
        this.free(agent);
        return;
      }

      const pushed = await this.workspace.commitAndPush(
        project,
        dir,
        branch,
        `${task.title} (#${task.issueNumber})\n\n${out.summary}`.trim(),
        signal,
      );
      signal.throwIfAborted();
      // A pushed WIP commit (from a needs_decision turn) is still new work for QA, so compare
      // against what QA last saw rather than relying on whether this turn pushed anything.
      const changed =
        pushed || (await this.workspace.changedSince(dir, task.qaHead ?? `origin/${project.baseBranch}`));
      signal.throwIfAborted();
      if (!changed) {
        this.ask(
          project,
          task,
          agent,
          `${agent.name} finished ${ref(task)} without changing any files`,
          out.summary || 'The developer reported the task as done but made no changes.',
          [
            { label: 'Close the task', detail: 'Nothing needed to change.', action: 'close_task' },
            { label: 'Try again', detail: 'Another developer attempt, with your note.', action: 'retry' },
          ],
        );
        this.free(agent);
        return;
      }

      let pr = task.prNumber
        ? { number: task.prNumber, url: task.prUrl ?? '' }
        : await this.github.findPullRequest(project.repo, branch);
      signal.throwIfAborted();
      if (!pr) {
        pr = await this.github.createPullRequest(project.repo, {
          head: branch,
          base: project.baseBranch,
          title: task.title,
          body: `Closes #${task.issueNumber}\n\n${out.summary}\n\n---\n_Opened by ${agent.name} (Control Room)._`,
        });
        this.store.updateTask(task.id, { prNumber: pr.number, prUrl: pr.url });
        signal.throwIfAborted();
        this.store.addEvent({
          projectId: project.id,
          agentId: agent.id,
          taskId: task.id,
          type: 'pr.opened',
          message: `${agent.name} opened PR #${pr.number} ${task.title}`,
        });
      } else {
        await this.tracker.comment(task.id, `**${agent.name}** pushed fixes:\n\n${out.summary}`, true);
        this.store.addEvent({
          projectId: project.id,
          agentId: agent.id,
          taskId: task.id,
          type: 'pr.updated',
          message: `${agent.name} updated PR #${pr.number}`,
        });
      }
      this.store.updateTask(task.id, {
        prNumber: pr.number,
        prUrl: pr.url,
        qaHead: await this.workspace.head(dir),
      });
      signal.throwIfAborted();
      this.store.addTimeline(task.id, 'Coding', `Coded in ${duration(started, new Date().toISOString())}`);
      await this.tracker.setStatus(task.id, 'qa');
      this.failures.delete(task.id);
      this.free(agent);
    } catch (e) {
      if (dir && e instanceof UsagePausedError)
        await this.saveUnfinished(agent, project, task, dir, branch, signal);
      await this.fail(agent, task, 'ready', e);
    } finally {
      if (dir) await this.workspace.removeWorktree(project, dir).catch(() => undefined);
    }
  }

  /* --------------------------------- QA ---------------------------------- */

  async test(agent: Agent, task: Task): Promise<void> {
    return this.runner.operation(agent, (signal) => this.testTurn(agent, task, signal));
  }

  private async testTurn(agent: Agent, task: Task, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const project = this.store.getProject(task.projectId)!;
    this.store.updateAgent(agent.id, {
      status: 'working',
      currentTaskId: task.id,
      activity: `Testing ${ref(task)}`,
    });
    this.store.addTimeline(task.id, 'QA tests', `${agent.name} is testing`);
    let dir: string | null = null;
    try {
      dir = await this.workspace.worktree(project, task.branch!, signal);
      signal.throwIfAborted();
      await this.setup(project, dir, agent);
      signal.throwIfAborted();

      const checks = task.prNumber ? await this.github.getChecks(project.repo, task.prNumber) : null;
      signal.throwIfAborted();
      let testOutput: string | null = null;
      let testsFailed = false;
      if (project.settings.testCommand) {
        this.store.updateAgent(agent.id, {
          activity: `Testing ${ref(task)} · running ${project.settings.testCommand}`,
        });
        const r = await runCommand(project.settings.testCommand, dir, { signal });
        signal.throwIfAborted();
        testsFailed = r.code !== 0;
        testOutput = `$ ${project.settings.testCommand}\n${r.output}\n[exit ${r.timedOut ? 'timeout' : r.code}]`;
      }

      const result = await this.runner.run(agent, {
        taskId: task.id,
        systemPrompt: QA_SYSTEM,
        prompt: qaPrompt(task, testOutput),
        cwd: dir,
        access: 'write',
        activity: `Testing ${ref(task)}`,
      });
      const out = parseOutput(qaSchema, result.text);
      signal.throwIfAborted();
      const ciFailed = checks?.state === 'failure';
      const pass = out.result === 'pass' && !testsFailed && !ciFailed;
      const why = [
        testsFailed && `\`${project.settings.testCommand}\` failed`,
        ciFailed && `CI: ${checks!.summary}`,
        out.result === 'fail' && out.report,
      ].filter(Boolean);

      await this.tracker.comment(
        task.id,
        `**QA (${agent.name}): ${pass ? 'passed' : 'failed'}**\n\n${out.report}${why.length && !pass ? `\n\n${why.join('\n')}` : ''}`,
        true,
      );
      signal.throwIfAborted();
      if (pass) {
        this.store.addTimeline(task.id, 'QA tests', `${agent.name}: passed`);
        this.store.addEvent({
          projectId: project.id,
          agentId: agent.id,
          taskId: task.id,
          type: 'qa.passed',
          message: `${ref(task)} passed QA`,
        });
        await this.tracker.setStatus(task.id, 'review');
      } else {
        this.store.addTimeline(task.id, 'QA tests', `${agent.name}: failed, back to the developer`);
        this.store.addEvent({
          projectId: project.id,
          agentId: agent.id,
          taskId: task.id,
          type: 'qa.failed',
          message: `${ref(task)} failed QA: ${why.join('; ').slice(0, 160)}`,
        });
        await qaRework(this.store, this.tracker, task, `QA failed: ${why.join('\n')}`);
      }
      this.failures.delete(`qa:${task.id}`);
      this.free(agent);
    } catch (e) {
      await this.fail(agent, task, 'qa', e, `qa:${task.id}`);
    } finally {
      if (dir) await this.workspace.removeWorktree(project, dir).catch(() => undefined);
    }
  }

  /* ------------------------------- reviewer ------------------------------- */

  async review(agent: Agent, task: Task): Promise<void> {
    return this.runner.operation(agent, (signal) => this.reviewTurn(agent, task, signal));
  }

  private async reviewTurn(agent: Agent, task: Task, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const project = this.store.getProject(task.projectId)!;
    this.store.updateAgent(agent.id, {
      status: 'working',
      currentTaskId: task.id,
      activity: `Reviewing ${ref(task)}`,
    });
    this.store.addTimeline(task.id, 'Review', `${agent.name} is reviewing`);
    let dir: string | null = null;
    try {
      dir = await this.workspace.worktree(project, task.branch!, signal);
      signal.throwIfAborted();
      const diff = await this.workspace.diff(dir, project.baseBranch);
      signal.throwIfAborted();
      const lastPrSummary = this.store
        .listRuns(project.id, 50)
        .find((r) => r.taskId === task.id && r.role === 'developer' && r.status === 'ok');
      const result = await this.runner.run(agent, {
        taskId: task.id,
        systemPrompt: REVIEWER_SYSTEM,
        prompt: reviewerPrompt(task, readChecklist(dir), diff, summaryOf(lastPrSummary?.summary ?? '')),
        cwd: dir,
        access: 'read-only',
        activity: `Reviewing ${ref(task)}`,
      });
      const out = parseOutput(reviewSchema, result.text);
      signal.throwIfAborted();
      await this.tracker.comment(
        task.id,
        `**Review (${agent.name}): ${out.verdict === 'approve' ? 'approved' : 'changes requested'}**\n\n${out.summary}${out.comments.length ? '\n\n' + out.comments.map((c) => `- ${c}`).join('\n') : ''}`,
        true,
      );
      this.failures.delete(`review:${task.id}`);
      this.free(agent);
      signal.throwIfAborted();

      if (out.verdict === 'approve') {
        this.store.addTimeline(task.id, 'Review', `${agent.name} approved`);
        this.store.addEvent({
          projectId: project.id,
          agentId: agent.id,
          taskId: task.id,
          type: 'review.approved',
          message: `${agent.name} approved ${ref(task)}`,
        });
        await this.onApproved(this.store.getTask(task.id)!, out);
      } else {
        const t = this.store.getTask(task.id)!;
        const rounds = t.reviewRounds + 1;
        this.store.updateTask(task.id, {
          reviewRounds: rounds,
          notes: [
            ...t.notes,
            `Reviewer requested changes: ${out.summary}${out.comments.length ? '\n' + out.comments.join('\n') : ''}`.slice(
              0,
              4000,
            ),
          ],
        });
        this.store.addTimeline(task.id, 'Review', `${agent.name} requested changes (round ${rounds})`);
        this.store.addEvent({
          projectId: project.id,
          agentId: agent.id,
          taskId: task.id,
          type: 'review.changes',
          message: `${agent.name} requested changes on ${ref(task)}`,
        });
        if (rounds >= project.settings.mergeRules.maxReviewRounds) {
          await this.onApproved(this.store.getTask(task.id)!, out); // the merge gate holds it for you
        } else {
          await this.tracker.setStatus(task.id, 'ready');
        }
      }
    } catch (e) {
      await this.fail(agent, task, 'review', e, `review:${task.id}`);
    } finally {
      if (dir) await this.workspace.removeWorktree(project, dir).catch(() => undefined);
    }
  }

  /* -------------------------------- helpers -------------------------------- */

  private async setup(project: Project, dir: string, agent: Agent) {
    const signal = this.runner.signal(agent.id);
    signal?.throwIfAborted();
    if (!project.settings.setupCommand) return;
    this.store.updateAgent(agent.id, { activity: `Setting up · ${project.settings.setupCommand}` });
    const r = await runCommand(project.settings.setupCommand, dir, { signal });
    signal?.throwIfAborted();
    if (r.code !== 0)
      throw new Error(`Setup command failed (${project.settings.setupCommand}):\n${r.output.slice(-1500)}`);
  }

  private addFocus(agent: Agent, task: Task) {
    if (agent.focus) return;
    this.store.updateAgent(agent.id, { focus: task.title.slice(0, 60) });
  }

  private free(agent: Agent) {
    this.store.updateAgent(agent.id, { status: 'idle', currentTaskId: null, activity: '' });
  }

  private ask(
    project: Project,
    task: Task,
    agent: Agent | null,
    title: string,
    context: string,
    options: DecisionOption[],
  ) {
    void this.tracker.setStatus(task.id, 'waiting', { resumeStatus: 'ready' });
    this.store.createDecision({
      projectId: project.id,
      taskId: task.id,
      agentId: agent?.id ?? null,
      kind: 'question',
      from: agent?.name ?? 'Control Room',
      ref: ref(task),
      title,
      context,
      options,
      recommended: null,
    });
  }

  /** Pushes what the developer had when its usage ran out, so the next attempt continues from it. */
  private async saveUnfinished(
    agent: Agent,
    project: Project,
    task: Task,
    dir: string,
    branch: string,
    signal: AbortSignal,
  ) {
    try {
      const message = `WIP #${task.issueNumber}: ${task.title}`;
      const saved = await this.workspace.commitAndPush(project, dir, branch, message, signal);
      if (saved && !task.notes.includes(UNFINISHED_NOTE))
        this.store.updateTask(task.id, { notes: [...task.notes, UNFINISHED_NOTE] });
    } catch (e) {
      if (signal.aborted) return;
      this.store.addEvent({
        projectId: project.id,
        agentId: agent.id,
        taskId: task.id,
        type: 'task.error',
        message: `Could not save the unfinished work on ${ref(task)}: ${(e as Error).message.split('\n')[0]}`,
      });
    }
  }

  /** Puts the task back in its queue; after repeated failures, asks you what to do. */
  private async fail(agent: Agent, task: Task, back: Task['status'], e: unknown, key = task.id) {
    const project = this.store.getProject(task.projectId);
    if (!project || !this.store.getTask(task.id)) return;
    const msg = (e as Error).message.slice(0, 1500);
    const cancelled = /abort/i.test(msg) || (e as Error).name === 'AbortError';
    this.free(agent);
    if (this.store.getTask(task.id)!.status === 'cancelled') return;
    if (cancelled) {
      await this.tracker.setStatus(task.id, back);
      return;
    }
    if (e instanceof UsagePausedError) {
      // Not the task's fault: it doesn't count as a failure, and waits for the account to reset.
      const stage = back === 'ready' ? 'Coding' : back === 'qa' ? 'QA tests' : 'Review';
      this.store.addTimeline(task.id, stage, `Paused: ${msg}`);
      this.store.addEvent({
        projectId: project.id,
        agentId: agent.id,
        taskId: task.id,
        type: 'task.paused',
        message: `${agent.name} paused ${ref(task)}: ${msg}`,
      });
      await this.tracker.setStatus(task.id, back);
      return;
    }
    const n = (this.failures.get(key) ?? 0) + 1;
    this.failures.set(key, n);
    this.store.updateAgent(agent.id, { status: 'error', activity: msg.split('\n')[0]!.slice(0, 200) });
    setTimeout(() => {
      const a = this.store.getAgent(agent.id);
      if (a?.status === 'error') this.free(a);
    }, 30_000).unref?.();
    this.store.addEvent({
      projectId: project.id,
      agentId: agent.id,
      taskId: task.id,
      type: 'task.error',
      message: `${agent.name} failed on ${ref(task)}: ${msg.split('\n')[0]}`,
    });
    if (n >= MAX_FAILURES) {
      this.failures.delete(key);
      this.ask(
        project,
        this.store.getTask(task.id)!,
        agent,
        `${agent.name} keeps failing on ${ref(task)}`,
        msg,
        [
          { label: 'Try again', detail: 'Put it back in the queue, with your note.', action: 'retry' },
          { label: 'Close the task', detail: 'Stop working on it.', action: 'close_task' },
        ],
      );
      this.store.updateTask(task.id, { resumeStatus: back });
    } else {
      await this.tracker.setStatus(task.id, back);
    }
  }
}

function readChecklist(dir: string): string {
  const file = path.join(dir, 'AGENTS.md');
  if (!fs.existsSync(file)) return DEFAULT_CHECKLIST;
  const text = fs.readFileSync(file, 'utf8');
  const m = /^#+\s*(review checklist|checklist)\s*$([\s\S]*?)(?=^#+\s|(?![\s\S]))/im.exec(text);
  return (m?.[2]?.trim() || text.slice(0, 8000)).trim();
}

function summaryOf(text: string): string {
  try {
    const m = /"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
    return m ? JSON.parse(`"${m[1]}"`) : '';
  } catch {
    return '';
  }
}
