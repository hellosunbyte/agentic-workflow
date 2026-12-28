import { isLocalRepo, type Agent } from '@control-room/shared';
import type { Store } from '../db/store';
import type { Tracker } from '../github';
import { planQuestionMessage, planQuestions } from '../services/plan-questions';
import { parseOutput, plannerDiscussionSchema, plannerReplySchema, type PlanOutput } from './output';
import {
  PLANNER_CHAT_SYSTEM,
  PLANNER_DISCUSSION_SYSTEM,
  PLANNER_SYSTEM,
  plannerContext,
  plannerPrompt,
} from './prompts';
import type { AgentRunner } from './runner';
import { UsagePausedError } from './usage-limits';
import type { Workspace } from './workspace';

/** Brief → draft plan (milestones + tasks) → your approval → GitHub issues. */
export class Planner {
  private inFlight = new Set<string>();
  private discussions = new Map<string, { agentId: string }>();

  constructor(
    private store: Store,
    private runner: AgentRunner,
    private workspace: Workspace,
    private tracker: Tracker,
  ) {}

  async generate(projectId: string): Promise<void> {
    const discussion = this.discussions.get(projectId);
    if (discussion) {
      // Invalidate first: even providers that ignore cancellation cannot overwrite the new plan.
      this.discussions.delete(projectId);
      this.inFlight.delete(projectId);
      this.runner.cancel(discussion.agentId);
    }
    return this.run(projectId, false);
  }

  async reply(projectId: string): Promise<void> {
    const status = this.store.getProject(projectId)?.status;
    if (status === 'discussion' || status === 'discussing') return this.discuss(projectId);
    return this.run(projectId, true);
  }

  /**
   * The turn a usage limit stopped, if nothing has happened since and the planner can run again.
   * Read from the events, so it survives a restart.
   */
  stoppedTurn(projectId: string): (() => Promise<void>) | null {
    const project = this.store.getProject(projectId);
    if (!project || !['draft', 'discussion', 'plan_waiting', 'plan_review'].includes(project.status))
      return null;
    const last = this.store.latestPlanEvent(projectId, [
      'plan.limited',
      'plan.limited_start',
      'plan.started',
      'plan.discussion_started',
      'plan.failed',
    ]);
    if (last?.type !== 'plan.limited' && last?.type !== 'plan.limited_start') return null;
    const planner = this.store.listAgents(projectId).find((a) => a.role === 'planner');
    if (!planner || this.runner.isBusy(planner.id) || this.runner.limitFor(project, planner)) return null;
    return () => (last.type === 'plan.limited_start' ? this.generate(projectId) : this.reply(projectId));
  }

  /** The event for a turn that ended in an error. */
  private failure(planner: Agent, e: unknown, limited: 'plan.limited' | 'plan.limited_start') {
    const message = (e as Error).message;
    return e instanceof UsagePausedError
      ? { type: limited, message: `${message}. ${planner.name} will continue by itself.` }
      : { type: 'plan.failed', message };
  }

  async discuss(projectId: string): Promise<void> {
    const planner = this.store.listAgents(projectId).find((a) => a.role === 'planner');
    if (!planner) return;
    return this.runner.operation(planner, (signal) => this.discussTurn(projectId, signal));
  }

  private async discussTurn(projectId: string, signal: AbortSignal): Promise<void> {
    if (this.inFlight.has(projectId)) return;
    const project = this.store.getProject(projectId);
    const planner = project && this.store.listAgents(projectId).find((a) => a.role === 'planner');
    if (
      !project ||
      !planner ||
      !['draft', 'discussion', 'discussing'].includes(project.status) ||
      this.store.listTasks(projectId).length ||
      this.store.isPlanWaiting(projectId)
    )
      return;
    const turn = { agentId: planner.id };
    this.discussions.set(projectId, turn);
    this.inFlight.add(projectId);
    const current = () =>
      this.discussions.get(projectId) === turn && this.store.getProject(projectId)?.status === 'discussing';
    this.store.updateProject(projectId, { status: 'discussing' });
    this.store.addEvent({
      projectId,
      agentId: planner.id,
      type: 'plan.discussion_started',
      message: `${planner.name} is exploring the brief with you`,
    });
    try {
      const cwd = await this.workspace.sync(project, signal);
      signal.throwIfAborted();
      if (!current()) return;
      const result = await this.runner.run(planner, {
        taskId: null,
        systemPrompt: PLANNER_DISCUSSION_SYSTEM,
        prompt: [
          plannerPrompt(project, []),
          plannerContext([], [], this.store.listPlanMessages(projectId)),
          'Discuss the project with the founder. Offer ideas, options and trade-offs; do not generate a plan.',
        ].join('\n\n'),
        cwd,
        access: 'read-only',
        activity: 'Discussing the project brief',
      });
      if (!current()) return;
      const { message } = parseOutput(plannerDiscussionSchema, result.text);
      // Discussion has no path to savePlan, regardless of a model's status or milestones.
      this.store.tx(() => {
        this.store.addPlanMessage(projectId, 'assistant', message);
        this.store.updateProject(projectId, { status: 'discussion' });
        this.store.updateAgent(planner.id, {
          status: 'idle',
          activity: 'Discuss ideas or start planning when ready',
          currentTaskId: null,
        });
        this.store.addEvent({
          projectId,
          agentId: planner.id,
          type: 'plan.discussed',
          message,
        });
      });
    } catch (e) {
      if (!current()) return;
      this.store.updateProject(projectId, { status: 'discussion' });
      this.store.updateAgent(planner.id, { status: 'idle', activity: '', currentTaskId: null });
      this.store.addEvent({
        projectId,
        agentId: planner.id,
        ...this.failure(planner, e, 'plan.limited'),
      });
    } finally {
      if (this.discussions.get(projectId) === turn) {
        this.discussions.delete(projectId);
        this.inFlight.delete(projectId);
      }
    }
  }

  private async run(projectId: string, conversation: boolean): Promise<void> {
    const planner = this.store.listAgents(projectId).find((a) => a.role === 'planner');
    if (!planner) return;
    return this.runner.operation(planner, (signal) => this.planTurn(projectId, conversation, signal));
  }

  private async planTurn(projectId: string, conversation: boolean, signal: AbortSignal): Promise<void> {
    if (this.inFlight.has(projectId)) return;
    this.inFlight.add(projectId);
    const project = this.store.getProject(projectId);
    const planner = project && this.store.listAgents(projectId).find((a) => a.role === 'planner');
    if (!project || !planner || ['publishing', 'active', 'done'].includes(project.status)) {
      this.inFlight.delete(projectId);
      return;
    }
    const tasksBefore = this.store.listTasks(projectId);
    const wasWaiting = this.store.isPlanWaiting(projectId);
    if (!conversation && wasWaiting) {
      this.inFlight.delete(projectId);
      return;
    }
    if (tasksBefore.some((t) => t.status !== 'draft')) {
      this.inFlight.delete(projectId);
      return;
    }
    const hadDraft = tasksBefore.some((t) => t.status === 'draft');
    this.store.updateProject(projectId, { status: 'planning' });
    this.store.addEvent({
      projectId,
      agentId: planner.id,
      type: 'plan.started',
      message: `${planner.name} is ${conversation ? 'replying to your message' : 'writing the plan'}`,
    });

    try {
      const cwd = await this.workspace.sync(project, signal);
      signal.throwIfAborted();
      const result = await this.runner.run(planner, {
        taskId: null,
        systemPrompt: conversation ? PLANNER_CHAT_SYSTEM : PLANNER_SYSTEM,
        prompt: [
          plannerPrompt(project, tasksBefore),
          plannerContext(
            this.store.listMilestones(projectId),
            tasksBefore,
            this.store.listPlanMessages(projectId),
          ),
          conversation
            ? 'Respond to the latest user message. Continue planning after clarification answers, asking another question if needed.'
            : 'Start planning. Ask for clarification if needed; return the complete plan only when ready.',
        ].join('\n\n'),
        cwd,
        access: 'read-only',
        activity: conversation ? 'Responding to plan feedback' : 'Writing the plan',
      });
      const reply = parseOutput(plannerReplySchema, result.text);
      const inferredStatus =
        reply.status ?? (reply.milestones ? 'ready' : wasWaiting || !hadDraft ? 'needs_input' : 'discussion');
      // Saved titles can be manual edits; only newly generated titles can imply a question.
      const knownTitles = new Set(tasksBefore.map((t) => t.title.trim()));
      const questions = planQuestions(
        (reply.milestones?.flatMap((m) => m.tasks.map((t) => t.title)) ?? []).filter(
          (title) => !knownTitles.has(title.trim()),
        ),
      );
      const interceptQuestions = questions.length > 0 && inferredStatus === 'ready';
      const status = interceptQuestions ? 'needs_input' : inferredStatus;
      if (status === 'ready' && !reply.milestones && !hadDraft) {
        throw new Error('The planner marked the plan ready without returning any tasks');
      }
      const waiting = status === 'needs_input' || (wasWaiting && status !== 'ready');
      this.store.tx(() => {
        const counts =
          status === 'ready' && reply.milestones
            ? this.savePlan(projectId, { milestones: reply.milestones })
            : undefined;
        const hasDraft = this.store.listTasks(projectId).some((t) => t.status === 'draft');
        const message =
          (interceptQuestions ? planQuestionMessage(questions) : reply.message) ??
          (counts
            ? `The plan is ready: ${counts.milestones} milestones and ${counts.tasks} tasks. Review it or tell me what you would like to change.`
            : 'The plan is ready for your approval.');
        this.store.updateProject(projectId, {
          status: waiting ? 'plan_waiting' : hasDraft ? 'plan_review' : 'draft',
        });
        this.store.updateAgent(planner.id, {
          status: waiting ? 'waiting' : 'idle',
          activity: waiting ? message.slice(0, 240) : hasDraft ? 'Plan ready for your approval' : '',
          currentTaskId: null,
        });
        this.store.addPlanMessage(projectId, 'assistant', message);
        this.store.addEvent({
          projectId,
          agentId: planner.id,
          type:
            status === 'needs_input' ? 'plan.question' : status === 'ready' ? 'plan.ready' : 'plan.replied',
          message,
        });
      });
    } catch (e) {
      if (!this.store.getProject(projectId)) return;
      this.store.updateProject(projectId, {
        status: wasWaiting ? 'plan_waiting' : hadDraft ? 'plan_review' : 'draft',
      });
      this.store.updateAgent(planner.id, {
        status: wasWaiting ? 'waiting' : 'idle',
        activity: wasWaiting ? 'Waiting for your answer; the last attempt failed' : '',
        currentTaskId: null,
      });
      this.store.addEvent({
        projectId,
        agentId: planner.id,
        ...this.failure(planner, e, conversation ? 'plan.limited' : 'plan.limited_start'),
      });
    } finally {
      this.inFlight.delete(projectId);
    }
  }

  /** Replaces any draft plan with this one. Returns counts. */
  savePlan(projectId: string, plan: PlanOutput): { milestones: number; tasks: number } {
    return this.store.tx(() => {
      this.store.clearDraftPlan(projectId);
      const offset = this.store.listMilestones(projectId).length;
      const idByKey = new Map<string, string>();
      const created: { id: string; deps: string[] }[] = [];
      plan.milestones.forEach((m, mi) => {
        const ms = this.store.createMilestone(projectId, m.title, offset + mi);
        for (const t of m.tasks) {
          const task = this.store.createTask({
            projectId,
            milestoneId: ms.id,
            title: t.title,
            body: t.body,
            acceptanceCriteria: t.acceptanceCriteria,
            status: 'draft',
          });
          idByKey.set(t.key, task.id);
          created.push({ id: task.id, deps: t.dependsOn });
        }
      });
      for (const c of created) {
        const deps = c.deps
          .map((k) => idByKey.get(k))
          .filter((id): id is string => Boolean(id) && id !== c.id);
        if (deps.length) this.store.updateTask(c.id, { dependsOn: deps });
      }
      return { milestones: plan.milestones.length, tasks: created.length };
    });
  }

  /** Publishes draft tasks as GitHub issues and starts the project. */
  async approve(projectId: string): Promise<void> {
    const project = this.store.getProject(projectId);
    if (
      !project ||
      project.status !== 'plan_review' ||
      this.store.isPlanWaiting(projectId) ||
      this.inFlight.has(projectId)
    ) {
      throw new Error('No plan waiting for approval');
    }
    // Reserve the plan before publishing issues, so chat or edits cannot replace it mid-publish.
    this.inFlight.add(projectId);
    this.store.updateProject(projectId, { status: 'publishing' });
    const planner = this.store.listAgents(projectId).find((a) => a.role === 'planner');
    try {
      const count = await this.tracker.publishPlan(projectId);
      this.store.updateProject(projectId, { status: 'active', running: true });
      if (planner) this.store.updateAgent(planner.id, { activity: 'Plan approved; watching progress' });
      this.store.addEvent({
        projectId,
        agentId: planner?.id ?? null,
        type: 'plan.approved',
        message: `You approved the plan; ${count} ${
          isLocalRepo(project.repo) ? 'tasks queued' : 'issues created on GitHub'
        }`,
      });
    } catch (e) {
      this.store.updateProject(projectId, { status: 'plan_review' });
      throw e;
    } finally {
      this.inFlight.delete(projectId);
    }
  }
}
