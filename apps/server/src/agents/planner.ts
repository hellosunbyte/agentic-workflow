import { isLocalRepo } from '@control-room/shared';
import type { Store } from '../db/store';
import type { Tracker } from '../github';
import { parseOutput, plannerReplySchema, type PlanOutput } from './output';
import { PLANNER_CHAT_SYSTEM, PLANNER_SYSTEM, plannerContext, plannerPrompt } from './prompts';
import type { AgentRunner } from './runner';
import type { Workspace } from './workspace';

/** Brief → draft plan (milestones + tasks) → your approval → GitHub issues. */
export class Planner {
  private inFlight = new Set<string>();

  constructor(
    private store: Store,
    private runner: AgentRunner,
    private workspace: Workspace,
    private tracker: Tracker,
  ) {}

  async generate(projectId: string): Promise<void> {
    return this.run(projectId, false);
  }

  async reply(projectId: string): Promise<void> {
    return this.run(projectId, true);
  }

  private async run(projectId: string, conversation: boolean): Promise<void> {
    if (this.inFlight.has(projectId)) return;
    this.inFlight.add(projectId);
    const project = this.store.getProject(projectId);
    const planner = project && this.store.listAgents(projectId).find((a) => a.role === 'planner');
    if (!project || !planner || project.status === 'active' || project.status === 'done') {
      this.inFlight.delete(projectId);
      return;
    }
    const tasksBefore = this.store.listTasks(projectId);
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
      const cwd = await this.workspace.sync(project);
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
          conversation ? 'Respond to the latest user message.' : 'Generate the complete plan.',
        ].join('\n\n'),
        cwd,
        access: 'read-only',
        activity: conversation ? 'Responding to plan feedback' : 'Writing the plan',
      });
      const reply = parseOutput(plannerReplySchema, result.text);
      if (!conversation && !reply.milestones) throw new Error('The planner did not return a plan');
      this.store.tx(() => {
        const counts = reply.milestones
          ? this.savePlan(projectId, { milestones: reply.milestones })
          : undefined;
        const hasDraft = this.store.listTasks(projectId).some((t) => t.status === 'draft');
        this.store.updateProject(projectId, { status: hasDraft ? 'plan_review' : 'draft' });
        this.store.updateAgent(planner.id, {
          status: 'idle',
          activity: hasDraft ? 'Plan ready for your approval' : '',
          currentTaskId: null,
        });
        this.store.addPlanMessage(
          projectId,
          'assistant',
          reply.message ??
            `The plan is ready: ${counts!.milestones} milestones and ${counts!.tasks} tasks. Review it or tell me what you would like to change.`,
        );
        this.store.addEvent({
          projectId,
          agentId: planner.id,
          type: counts ? 'plan.ready' : 'plan.replied',
          message: counts
            ? `${planner.name} planned ${counts.milestones} milestones and ${counts.tasks} tasks`
            : `${planner.name} replied to your message`,
        });
      });
    } catch (e) {
      const msg = (e as Error).message;
      this.store.updateProject(projectId, { status: hadDraft ? 'plan_review' : 'draft' });
      this.store.updateAgent(planner.id, { status: 'idle', activity: '', currentTaskId: null });
      this.store.addEvent({ projectId, agentId: planner.id, type: 'plan.failed', message: msg });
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
    if (!project || project.status !== 'plan_review' || this.inFlight.has(projectId)) {
      throw new Error('No plan waiting for approval');
    }
    // Reserve the plan before publishing issues, so chat or edits cannot replace it mid-publish.
    this.inFlight.add(projectId);
    this.store.updateProject(projectId, { status: 'planning' });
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
