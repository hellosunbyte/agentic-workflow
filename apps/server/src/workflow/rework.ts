import type { Task } from '@control-room/shared';
import type { Store } from '../db/store';
import type { Tracker } from '../github';

/** QA and merge-gate CI failures share one durable attempt limit. */
export async function qaRework(store: Store, tracker: Tracker, task: Task, reason: string) {
  const fresh = store.getTask(task.id)!;
  const failures = fresh.qaFailures + 1;
  store.updateTask(task.id, { qaFailures: failures, notes: [...fresh.notes, reason.slice(0, 4000)] });
  if (failures < 3) {
    await tracker.setStatus(task.id, 'ready');
    return;
  }
  await tracker.setStatus(task.id, 'waiting', { resumeStatus: 'ready' });
  store.createDecision({
    projectId: task.projectId,
    taskId: task.id,
    agentId: null,
    kind: 'question',
    from: 'Control Room',
    ref: `PR #${task.prNumber ?? '?'}`,
    title: `QA/CI failed ${failures} times: ${task.title}`,
    context: reason,
    options: [
      { label: 'Try again', detail: 'Allow another three attempts with your note.', action: 'retry' },
      { label: 'Close the task', detail: 'Stop working on it.', action: 'close_task' },
      ...(task.prNumber
        ? [{ label: 'Merge anyway', detail: 'Merge despite failing QA/CI.', action: 'merge' as const }]
        : []),
    ],
    recommended: 0,
  });
}
