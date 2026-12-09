import type { Task } from '@control-room/shared';
import type { ReviewOutput } from '../agents/output';
import type { Store } from '../db/store';
import type { GitHubClient, Tracker } from '../github';
import { evaluateMerge } from './merge-rules';
import { qaRework } from './rework';

/**
 * After review: merge automatically when the project's rules allow it, otherwise hold the
 * PR for you as a decision. PRs waiting on CI are re-checked by the dispatcher.
 */
export class MergeGate {
  /** taskId → the approving review, while CI is still running. */
  readonly pending = new Map<string, ReviewOutput>();

  constructor(
    private store: Store,
    private github: GitHubClient,
    private tracker: Tracker,
  ) {}

  async handle(task: Task, review: ReviewOutput): Promise<void> {
    const project = this.store.getProject(task.projectId)!;
    if (!task.prNumber) return;
    const [files, checks] = await Promise.all([
      this.github.getPullRequestFiles(project.repo, task.prNumber),
      this.github.getChecks(project.repo, task.prNumber),
    ]);
    const decision = evaluateMerge(project.settings.mergeRules, {
      files,
      verdict: review.verdict,
      interfaceChange: review.interfaceChange,
      risk: review.risk,
      reviewRounds: task.reviewRounds,
      checks: checks.state,
    });

    switch (decision.action) {
      case 'merge':
        this.pending.delete(task.id);
        await this.merge(task, 'auto');
        return;
      case 'wait':
        this.pending.set(task.id, review);
        this.store.addTimeline(
          task.id,
          'Review',
          `${review.verdict === 'approve' ? 'Approved' : 'Reviewed'} · waiting for CI`,
        );
        return;
      case 'rework': {
        this.pending.delete(task.id);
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
        this.pending.delete(task.id);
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
          context: `${disagree ? `Review: ${review.summary}` : `Tests pass and the reviewer approved.`} Held because ${why}.`,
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
    for (const [taskId, review] of this.pending) {
      const task = this.store.getTask(taskId);
      if (!task || task.projectId !== projectId) continue;
      if (task.status !== 'review') {
        this.pending.delete(taskId);
        continue;
      }
      await this.handle(task, review).catch(() => undefined);
    }
  }

  async merge(task: Task, by: 'auto' | 'you'): Promise<boolean> {
    const project = this.store.getProject(task.projectId)!;
    const result = await this.github.mergePullRequest(project.repo, task.prNumber!, task.title);
    const rounds = task.reviewRounds + 1;
    if (!result.merged && !result.needsYou) this.store.updateTask(task.id, { reviewRounds: rounds });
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
