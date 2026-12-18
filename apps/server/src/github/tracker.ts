import { STATUS_LABEL, type Task, type TaskStatus } from '@control-room/shared';
import type { Store } from '../db/store';
import type { GitHubClient } from './types';

export function issueBody(task: Task, byId: Map<string, Task>): string {
  const parts = [task.body.trim()];
  if (task.acceptanceCriteria.length) {
    parts.push('## Acceptance criteria\n\n' + task.acceptanceCriteria.map((c) => `- [ ] ${c}`).join('\n'));
  }
  const deps = task.dependsOn
    .map((id) => byId.get(id))
    .filter((t): t is Task => Boolean(t))
    .map((t) => (t.issueNumber ? `#${t.issueNumber}` : t.title));
  if (deps.length) parts.push(`Depends on ${deps.join(', ')}`);
  parts.push('---\n_Managed by Control Room. Status is kept in the labels._');
  return parts.filter(Boolean).join('\n\n');
}

/**
 * Keeps GitHub in step with task state: tasks are issues, status is a label.
 * Label updates are best-effort; failures are logged as events and retried on the next change.
 */
export class Tracker {
  private publishing = new Map<string, Promise<void>>();
  constructor(
    private store: Store,
    private github: GitHubClient,
  ) {}

  /** Creates issues for every draft task of the project (dependency order) and marks them ready. */
  async publishPlan(projectId: string): Promise<number> {
    const project = this.store.getProject(projectId)!;
    await this.github.ensureLabels(project.repo);
    const tasks = this.store.listTasks(projectId).filter((t) => t.status === 'draft');
    const byId = new Map(this.store.listTasks(projectId).map((t) => [t.id, t]));

    const ordered: Task[] = [];
    const placed = new Set<string>();
    let remaining = [...tasks];
    while (remaining.length) {
      const next = remaining.filter((t) =>
        t.dependsOn.every((d) => placed.has(d) || byId.get(d)?.status !== 'draft'),
      );
      const batch = next.length ? next : [remaining[0]!]; // break cycles
      for (const t of batch) {
        ordered.push(t);
        placed.add(t.id);
      }
      remaining = remaining.filter((t) => !placed.has(t.id));
    }

    for (const t of ordered) {
      const fresh = this.store.getTask(t.id)!;
      byId.set(t.id, fresh);
      if (fresh.issueNumber) {
        this.store.updateTask(t.id, { status: 'ready' });
        continue;
      }
      const issue = await this.github.createIssue(project.repo, {
        title: fresh.title,
        body: issueBody(fresh, byId),
        labels: ['ready'],
      });
      byId.set(t.id, this.store.updateTask(t.id, { issueNumber: issue.number, status: 'ready' }));
    }
    return ordered.length;
  }

  async publishTask(taskId: string): Promise<void> {
    const existing = this.publishing.get(taskId);
    if (existing) return existing;
    const work = this.publishTaskOnce(taskId).finally(() => this.publishing.delete(taskId));
    this.publishing.set(taskId, work);
    return work;
  }

  private async publishTaskOnce(taskId: string): Promise<void> {
    const task = this.store.getTask(taskId)!;
    if (task.issueNumber) return;
    const project = this.store.getProject(task.projectId)!;
    await this.github.ensureLabels(project.repo);
    const byId = new Map(this.store.listTasks(project.id).map((t) => [t.id, t]));
    const issue = await this.github.createIssue(project.repo, {
      title: task.title,
      body: issueBody(task, byId),
      labels: [STATUS_LABEL[task.status] ?? 'ready'].filter(Boolean) as string[],
    });
    this.store.updateTask(taskId, { issueNumber: issue.number });
  }

  /** Moves a task to `status` in the database and mirrors the label on its issue. */
  async setStatus(
    taskId: string,
    status: TaskStatus,
    extra: Parameters<Store['updateTask']>[1] = {},
  ): Promise<Task> {
    const task = this.store.updateTask(taskId, { ...extra, status });
    if (task.issueNumber) {
      const project = this.store.getProject(task.projectId)!;
      try {
        await this.github.setStatusLabel(project.repo, task.issueNumber, STATUS_LABEL[status]);
        if (status === 'done' || status === 'cancelled')
          await this.github.closeIssue(project.repo, task.issueNumber);
      } catch (e) {
        this.store.addEvent({
          projectId: task.projectId,
          taskId,
          type: 'github.error',
          message: `Could not update #${task.issueNumber} on GitHub: ${(e as Error).message}`,
        });
      }
    }
    return task;
  }

  async comment(taskId: string, body: string, onPr = false): Promise<void> {
    const task = this.store.getTask(taskId)!;
    const n = onPr ? task.prNumber : task.issueNumber;
    if (!n) return;
    const project = this.store.getProject(task.projectId)!;
    try {
      await this.github.comment(project.repo, n, body);
    } catch (e) {
      this.store.addEvent({
        projectId: task.projectId,
        taskId,
        type: 'github.error',
        message: `Could not comment on #${n}: ${(e as Error).message}`,
      });
    }
  }
}
