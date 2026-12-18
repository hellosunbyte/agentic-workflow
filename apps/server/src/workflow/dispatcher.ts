import { startOfWeek, type Agent, type Project, type Task } from '@control-room/shared';
import type { Pipeline } from '../agents/pipeline';
import type { AgentRunner } from '../agents/runner';
import type { Store } from '../db/store';
import { ensureTeam } from '../services/team';
import type { MergeGate } from './merge-gate';

/**
 * The server loop. Every few seconds, for each running project it:
 *  - hands unblocked `ready` tasks to free developers (up to max concurrency),
 *  - gives the oldest PR in QA to the QA agent and the oldest in review to the reviewer,
 *  - stops starting work once the weekly budget is spent,
 *  - marks the project done when every task is done.
 * Pausing a project lets running turns finish and starts nothing new.
 */
export class Dispatcher {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private busy = new Map<string, Promise<void>>();
  /** Task id → the agent working on it, so two agents never take the same task. */
  private busyTasks = new Map<string, string>();
  private suspended = new Set<string>();
  private dispatching = new Map<string, Promise<void>>();
  private budgetWarned = new Set<string>();

  constructor(
    private store: Store,
    private runner: AgentRunner,
    private pipeline: Pipeline,
    private gate: MergeGate,
    private intervalMs: number,
  ) {}

  start() {
    this.recover();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    void this.tick();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.runner.cancelAll();
    await Promise.allSettled([...this.busy.values()]);
  }

  /** Runs a tick soon (after a decision, resume, plan approval). */
  kick() {
    setTimeout(() => void this.tick(), 50);
  }

  /** Waits for all work started so far (tests). */
  async idle() {
    while (this.busy.size) await Promise.allSettled([...this.busy.values()]);
  }

  /** After a restart nothing is really running: reset agents and requeue interrupted work. */
  recover() {
    // Recover questions from durable question events, never by guessing from saved task titles.
    for (const p of this.store.listProjects()) {
      if (p.status === 'publishing') {
        this.store.updateProject(p.id, { status: 'plan_review', running: false });
        this.store.addEvent({
          projectId: p.id,
          type: 'plan.failed',
          message:
            'The server restarted before plan approval finished. Some tasks may already be published; retry approval to publish the remaining tasks.',
        });
      } else if (p.status === 'discussing') {
        this.store.updateProject(p.id, { status: 'discussion' });
        this.store.addEvent({
          projectId: p.id,
          type: 'plan.failed',
          message:
            'The server restarted before the discussion reply finished. Your conversation is unchanged; send a message to retry or start planning.',
        });
      } else if (p.status === 'planning') {
        const waiting = this.store.isPlanWaiting(p.id);
        this.store.updateProject(p.id, {
          status: waiting ? 'plan_waiting' : this.store.listTasks(p.id).length ? 'plan_review' : 'draft',
        });
        this.store.addEvent({
          projectId: p.id,
          type: 'plan.failed',
          message:
            'The server restarted before the planner finished. Your saved plan and conversation are unchanged; try again.',
        });
      }
      for (const a of this.store.listAgents(p.id)) {
        const waiting =
          a.role === 'planner' && !['active', 'done'].includes(p.status) && this.store.isPlanWaiting(p.id);
        if (a.status === 'working' || a.status === 'error' || waiting) {
          this.store.updateAgent(a.id, {
            status: waiting ? 'waiting' : 'idle',
            currentTaskId: null,
            activity: waiting ? 'Waiting for your answer' : '',
          });
        }
      }
      for (const t of this.store.listTasks(p.id)) {
        if ((t.status === 'ready' || t.status === 'coding') && t.issueNumber === null) {
          this.store.updateTask(t.id, { status: 'draft' });
          this.store.addEvent({
            projectId: p.id,
            taskId: t.id,
            type: 'task.publish_failed',
            message: `${t.title} has no issue. Publish the planned task to queue it again.`,
          });
        } else if (t.status === 'coding') this.store.updateTask(t.id, { status: 'ready' });
      }
    }
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const p of this.store.listProjects()) {
        try {
          await this.dispatch(p);
        } catch (e) {
          console.error(`dispatch ${p.id}:`, e);
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  /** True while the dispatcher or the runner has work in hand for this agent. */
  isBusy = (agentId: string) => this.busy.has(agentId) || this.runner.isBusy(agentId);

  async cancelTask(taskId: string) {
    const agentId = this.busyTasks.get(taskId);
    if (!agentId) return;
    this.runner.cancel(agentId);
    await this.busy.get(agentId);
  }

  async cancelProject(projectId: string) {
    this.suspended.add(projectId);
    this.runner.cancelProject(projectId);
    await this.dispatching.get(projectId);
    const agents = this.store.listAgents(projectId);
    await Promise.allSettled(agents.map((a) => this.busy.get(a.id)));
  }

  releaseProject(projectId: string) {
    this.suspended.delete(projectId);
  }

  private launch(agent: Agent, task: Task, work: () => Promise<void>) {
    this.busyTasks.set(task.id, agent.id);
    const p = work()
      .catch((e) => console.error(`${agent.name}:`, e))
      .finally(() => {
        this.busy.delete(agent.id);
        this.busyTasks.delete(task.id);
        this.retireIfReplaced(agent);
        this.kick();
      });
    this.busy.set(agent.id, p);
  }

  /** An auto agent that finished work in a role Staff now fill leaves the team. */
  private retireIfReplaced(agent: Agent) {
    if (agent.staffId) return;
    const project = this.store.getProject(agent.projectId);
    if (!project) return;
    if (!this.store.listAgents(project.id).some((a) => a.role === agent.role && a.staffId)) return;
    try {
      ensureTeam(this.store, project, this.isBusy);
    } catch (e) {
      console.error(`team ${project.id}:`, e);
    }
  }

  async dispatch(project: Project) {
    if (this.suspended.has(project.id)) return;
    const pending = this.dispatchProject(project);
    this.dispatching.set(project.id, pending);
    try {
      await pending;
    } finally {
      this.dispatching.delete(project.id);
    }
  }

  private async dispatchProject(project: Project) {
    if (!project.running || project.status !== 'active') return;
    await this.gate.recheck(project.id);
    if (this.suspended.has(project.id) || !this.store.getProject(project.id)?.running) return;

    const tasks = this.store.listTasks(project.id);
    const all = this.store.listAgents(project.id);
    // In a role Staff fill, auto agents finish what they hold but take nothing new.
    const staffed = new Set(all.filter((a) => a.staffId).map((a) => a.role));
    const agents = all.filter((a) => a.staffId || !staffed.has(a.role));
    const live = tasks.filter((t) => t.status !== 'draft' && t.status !== 'cancelled');
    if (
      tasks.length &&
      tasks.every((t) => t.status === 'done' || t.status === 'cancelled') &&
      !all.some((a) => this.busy.has(a.id))
    ) {
      this.store.updateProject(project.id, { status: 'done', running: false });
      this.store.addEvent({
        projectId: project.id,
        type: 'project.done',
        message: `${live.length} tasks merged; ${tasks.length - live.length} cancelled`,
      });
      return;
    }

    if (this.runner.remainingBudget(project) <= 0) {
      const key = `${project.id}:${startOfWeek().toISOString()}`;
      if (!this.budgetWarned.has(key)) {
        this.budgetWarned.add(key);
        this.store.addEvent({
          projectId: project.id,
          type: 'budget.reached',
          message: `Weekly budget of $${project.settings.weeklyBudgetUsd} reached; no new work starts until next week or you raise it`,
        });
      }
      return;
    }

    const free = (a: Agent) => !this.busy.has(a.id) && a.status !== 'error';
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const msPos = new Map(this.store.listMilestones(project.id).map((m) => [m.id, m.position]));

    // Developers
    const devs = agents.filter((a) => a.role === 'developer');
    let slots = project.settings.maxConcurrency - devs.filter((d) => this.busy.has(d.id)).length;
    const freeDevs = devs.filter(free);
    const ready = tasks
      .filter(
        (t) =>
          t.status === 'ready' &&
          t.issueNumber !== null &&
          !this.busyTasks.has(t.id) &&
          t.dependsOn.every(
            (d) => byId.get(d)?.status === 'done' || byId.get(d)?.status === 'cancelled' || !byId.has(d),
          ),
      )
      .sort(
        (a, b) =>
          Number(Boolean(b.prNumber)) - Number(Boolean(a.prNumber)) || // rework first
          (msPos.get(a.milestoneId ?? '') ?? 99) - (msPos.get(b.milestoneId ?? '') ?? 99) ||
          a.createdAt.localeCompare(b.createdAt),
      );
    for (const task of ready) {
      if (slots <= 0 || freeDevs.length === 0) break;
      const i = Math.max(
        0,
        freeDevs.findIndex((d) => d.id === task.assigneeId),
      );
      const dev = freeDevs.splice(i, 1)[0]!;
      slots--;
      this.launch(dev, task, () => this.pipeline.develop(dev, task));
    }

    // QA and review: one PR per agent, oldest first. A team can have several of each from Staff.
    const queue = (status: Task['status']) =>
      tasks
        .filter((t) => t.status === status && !t.approvedReview && !this.busyTasks.has(t.id))
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const qaQueue = queue('qa');
    for (const qa of agents.filter((a) => a.role === 'qa' && free(a))) {
      const task = qaQueue.shift();
      if (!task) break;
      this.launch(qa, task, () => this.pipeline.test(qa, task));
    }
    const reviewQueue = queue('review');
    for (const reviewer of agents.filter((a) => a.role === 'reviewer' && free(a))) {
      const task = reviewQueue.shift();
      if (!task) break;
      this.launch(reviewer, task, () => this.pipeline.review(reviewer, task));
    }
  }
}
