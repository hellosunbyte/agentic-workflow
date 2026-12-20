import type { Task } from '@control-room/shared';
import type { ReviewOutput } from '../agents/output';
import type { Store } from '../db/store';
import type { GitHubClient, PrFile, Tracker } from '../github';
import { evaluateMerge } from './merge-rules';
import { qaRework } from './rework';

/**
 * After review: merge automatically when the project's rules allow it, otherwise hold the
 * PR for you as a decision. PRs waiting on CI are re-checked by the dispatcher.
 */
export class MergeGate {
  private checking = new Map<string, Promise<void>>();
  private merging = new Map<string, Promise<boolean>>();
  constructor(
    private store: Store,
    private github: GitHubClient,
    private tracker: Tracker,
    private ciTimeoutMs = 60 * 60_000,
  ) {}

  async handle(task: Task, review: ReviewOutput): Promise<void> {
    const existing = this.checking.get(task.id);
    if (existing) return existing;
    const pending = this.handleOnce(task, review);
    this.checking.set(task.id, pending);
    try {
      await pending;
    } finally {
      this.checking.delete(task.id);
    }
  }

  private async handleOnce(task: Task, review: ReviewOutput): Promise<void> {
    const project = this.store.getProject(task.projectId)!;
    if (!task.prNumber) return;
    const waitedTooLong =
      task.awaitingCiSince !== null && Date.now() - Date.parse(task.awaitingCiSince) >= this.ciTimeoutMs;
    // Fetch first: CI may have finished while nobody was polling (e.g. the project was paused).
    const [files, checks] = await Promise.all([
      this.github.getPullRequestFiles(project.repo, task.prNumber),
      this.github.getChecks(project.repo, task.prNumber),
    ]).catch((e: unknown) => {
      if (!waitedTooLong) throw e;
      return [[] as PrFile[], { state: 'pending' as const, summary: 'CI wait timed out' }] as const;
    });
    const expired = waitedTooLong && checks.state === 'pending';
    if (this.store.getTask(task.id)?.status !== 'review') return;
    const decision = expired
      ? { action: 'hold' as const, reasons: ['CI did not finish before the wait timeout'] }
      : evaluateMerge(project.settings.mergeRules, {
          files,
          verdict: review.verdict,
          interfaceChange: review.interfaceChange,
          risk: review.risk,
          reviewRounds: task.reviewRounds,
          checks: checks.state,
        });

    switch (decision.action) {
      case 'merge':
        await this.merge(task, 'auto');
        return;
      case 'wait':
        this.store.updateTask(task.id, {
          approvedReview: review,
          awaitingCiSince: task.awaitingCiSince ?? new Date().toISOString(),
        });
        if (task.awaitingCiSince) return;
        this.store.addTimeline(
          task.id,
          'Review',
          `${review.verdict === 'approve' ? 'Approved' : 'Reviewed'} · waiting for CI`,
        );
        return;
      case 'rework': {
        this.store.addEvent({
          projectId: project.id,
          taskId: task.id,
          type: 'merge.rework',
          message: `PR #${task.prNumber} sent back: ${decision.reason}`,
        });
        await qaRework(this.store, this.tracker, task, `Merge gate: ${decision.reason}. ${checks.summary}`);
        return;
      }
      case 'hold': {
        const disagree = review.verdict === 'request_changes';
        const why = decision.reasons.join('; ');
        await this.tracker.setStatus(task.id, 'waiting', { resumeStatus: 'review' });
        this.store.addTimeline(
          task.id,
          'Review',
          `${disagree ? 'Reviewer and developer disagree' : 'Approved'} · held for you`,
        );
        this.store.addEvent({
          projectId: project.id,
          taskId: task.id,
          type: 'merge.held',
          message: `Merge gate held PR #${task.prNumber}: ${why}`,
        });
        const developer = task.assigneeId ? this.store.getAgent(task.assigneeId) : null;
        this.store.createDecision({
          projectId: project.id,
          taskId: task.id,
          agentId: developer?.id ?? null,
          kind: 'merge',
          from: 'Merge gate',
          ref: `PR #${task.prNumber}`,
          title: disagree
            ? `PR #${task.prNumber}: merge despite the review?`
            : `Approve PR #${task.prNumber}: ${task.title}?`,
          context: `Review: ${review.summary}. CI: ${checks.summary}. Held because ${why}.`,
          options: [
            { label: 'Approve and merge', detail: 'Squash-merge it now.', action: 'merge' },
            {
              label: 'Request changes',
              detail: `Back to ${developer?.name ?? 'the developer'} with your note.`,
              action: 'request_changes',
            },
            { label: 'Close the PR', detail: 'Drop the change and close the task.', action: 'close_pr' },
          ],
          recommended: disagree ? 1 : 0,
        });
        return;
      }
    }
  }

  /** Re-evaluates PRs that were waiting for CI. */
  async recheck(projectId: string): Promise<void> {
    for (const task of this.store.listTasks(projectId)) {
      if (task.status !== 'review' || !task.approvedReview) continue;
      await this.handle(task, task.approvedReview).catch(() => undefined);
    }
  }

  async merge(task: Task, by: 'auto' | 'you'): Promise<boolean> {
    const existing = this.merging.get(task.id);
    if (existing) return existing;
    const pending = this.mergeOnce(task, by);
    this.merging.set(task.id, pending);
    try {
      return await pending;
    } finally {
      this.merging.delete(task.id);
    }
  }

  async wait(taskId: string) {
    await Promise.allSettled([this.checking.get(taskId), this.merging.get(taskId)]);
  }

  private async mergeOnce(task: Task, by: 'auto' | 'you'): Promise<boolean> {
    const mergeable = () => {
      const t = this.store.getTask(task.id);
      return t && ['review', 'waiting'].includes(t.status) ? t : null;
    };
    const before = mergeable();
    if (!before) return false;
    await this.tracker.clearBotReviews(before);
    // Looked up again: you may have cancelled the task meanwhile.
    const fresh = mergeable();
    if (!fresh) return false;
    task = fresh;
    const project = this.store.getProject(task.projectId)!;
    const result = await this.github.mergePullRequest(project.repo, task.prNumber!, task.title);
    if (!result.merged && this.store.getTask(task.id)?.status === 'cancelled') return false;
    const rounds = task.conflictRounds + 1;
    if (!result.merged && !result.needsYou) this.store.updateTask(task.id, { conflictRounds: rounds });
    if (!result.merged && (result.needsYou || rounds >= project.settings.mergeRules.maxReviewRounds)) {
      // Nothing the developer can fix (e.g. your uncommitted changes in a local folder): ask you.
      await this.tracker.setStatus(task.id, 'waiting', { resumeStatus: 'review' });
      this.store.addEvent({
        projectId: project.id,
        taskId: task.id,
        type: 'merge.failed',
        message: `Could not merge PR #${task.prNumber}: ${result.message.slice(0, 160)}`,
      });
      this.store.createDecision({
        projectId: project.id,
        taskId: task.id,
        agentId: null,
        kind: 'merge',
        from: 'Merge gate',
        ref: `PR #${task.prNumber}`,
        title: `PR #${task.prNumber} is ready but can't be merged yet`,
        context: `${result.message}. Resolve the merge blocker, then retry. Automatic conflict rework is limited to ${project.settings.mergeRules.maxReviewRounds} rounds.`,
        options: [
          { label: 'Merge now', detail: 'Retry after resolving the merge blocker.', action: 'merge' },
          { label: 'Close the PR', detail: 'Drop the change and close the task.', action: 'close_pr' },
        ],
        recommended: 0,
      });
      return false;
    }
    if (!result.merged) {
      const t = this.store.getTask(task.id)!;
      this.store.updateTask(task.id, {
        notes: [
          ...t.notes,
          `Merging failed (${result.message}). Bring ${project.baseBranch} into the branch, resolve conflicts and make sure tests pass.`,
        ],
      });
      this.store.addEvent({
        projectId: project.id,
        taskId: task.id,
        type: 'merge.failed',
        message: `Could not merge PR #${task.prNumber}: ${result.message.slice(0, 160)}`,
      });
      await this.tracker.setStatus(task.id, 'ready');
      return false;
    }
    this.store.addTimeline(task.id, 'Merged', by === 'auto' ? 'Auto-merged' : 'Merged by you');
    await this.tracker.setStatus(task.id, 'done', { resumeStatus: null });
    this.store.addEvent({
      projectId: project.id,
      agentId: task.assigneeId,
      taskId: task.id,
      type: by === 'auto' ? 'merge.auto' : 'task.merged',
      message: `PR #${task.prNumber} ${task.title} ${by === 'auto' ? 'auto-merged' : 'merged by you'}`,
    });
    return true;
  }
}
