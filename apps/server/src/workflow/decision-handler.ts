import type { Store } from '../db/store';
import type { GitHubClient, Tracker } from '../github';
import type { MergeGate } from './merge-gate';

/**
 * Acts on an answered decision:
 *   answer / retry     → your answer becomes a note and the task goes back to its agent
 *   merge              → the merge gate merges the held PR
 *   request_changes    → back to the developer with your note
 *   close_pr / close_task → the PR is closed and the task cancelled
 * Questions without a task (e.g. from the planner) are recorded in the brief.
 */
export class DecisionHandler {
  constructor(
    private store: Store,
    private tracker: Tracker,
    private github: GitHubClient,
    private gate: MergeGate,
  ) {}

  async apply(decisionId: string): Promise<void> {
    const d = this.store.getDecision(decisionId);
    if (!d || d.status !== 'answered' || !d.answer) return;
    const option = d.options[d.answer.optionIndex]!;
    const note = d.answer.note.trim();
    const project = this.store.getProject(d.projectId)!;

    if (d.agentId) {
      const agent = this.store.getAgent(d.agentId);
      if (agent?.status === 'waiting')
        this.store.updateAgent(agent.id, { status: 'idle', currentTaskId: null, activity: '' });
    }

    const task = d.taskId ? this.store.getTask(d.taskId) : null;
    if (!task) {
      // A project-level question: keep the answer with the brief so the planner sees it next time.
      this.store.updateProject(project.id, {
        brief: `${project.brief}\n\nDecision: ${d.title} → ${option.label}${note ? ` (${note})` : ''}`,
      });
      return;
    }

    const withNote = (text: string) => this.store.updateTask(task.id, { notes: [...task.notes, text] });

    switch (option.action) {
      case 'answer':
      case 'retry': {
        const text =
          option.action === 'answer'
            ? `Decision from you: ${d.title} → ${option.label}${option.detail ? ` (${option.detail})` : ''}.${note ? ` Note: ${note}` : ''}`
            : `You asked for another attempt.${note ? ` Note: ${note}` : ''}`;
        withNote(text);
        await this.tracker.comment(task.id, `**Decision:** ${option.label}${note ? `\n\n${note}` : ''}`);
        const back = task.resumeStatus && task.resumeStatus !== 'waiting' ? task.resumeStatus : 'ready';
        await this.tracker.setStatus(task.id, back, { resumeStatus: null, qaFailures: 0 });
        return;
      }
      case 'merge': {
        await this.gate.merge(task, 'you');
        return;
      }
      case 'request_changes': {
        withNote(`You requested changes${note ? `: ${note}` : '.'}`);
        await this.tracker.comment(
          task.id,
          `**Changes requested by the founder**${note ? `\n\n${note}` : ''}`,
          true,
        );
        await this.tracker.setStatus(task.id, 'ready', {
          resumeStatus: null,
          reviewRounds: 0,
          conflictRounds: 0,
          qaFailures: 0,
        });
        return;
      }
      case 'close_pr':
      case 'close_task': {
        if (task.prNumber)
          await this.github.closePullRequest(project.repo, task.prNumber).catch(() => undefined);
        if (note) await this.tracker.comment(task.id, `Closed by the founder: ${note}`);
        await this.tracker.setStatus(task.id, 'cancelled', { resumeStatus: null });
        this.store.addEvent({
          projectId: project.id,
          taskId: task.id,
          type: 'task.cancelled',
          message: `${task.title} closed`,
        });
        return;
      }
    }
  }
}
