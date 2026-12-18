import type { Decision } from '@control-room/shared';
import type { Store } from '../db/store';
import type { EngineHooks } from '../context';

export class DecisionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Records your answer (from the web UI or Telegram) and lets the engine act on it. */
export async function answerDecision(
  store: Store,
  hooks: EngineHooks,
  id: string,
  optionIndex: number,
  note: string,
  via: 'web' | 'telegram' = 'web',
): Promise<Decision> {
  const decision = store.getDecision(id);
  if (!decision) throw new DecisionError('Decision not found', 404);
  if (decision.status !== 'open') throw new DecisionError('Decision already answered', 409);
  if (hooks.isProjectDeleting?.(decision.projectId))
    throw new DecisionError('Project deletion is in progress', 409);
  const option = decision.options[optionIndex];
  if (!option) throw new DecisionError('Unknown option', 400);
  store.answerDecision(id, optionIndex, note);
  try {
    if (hooks.onDecisionAnswered) await hooks.onDecisionAnswered(id);
  } catch (error) {
    store.reopenDecision(id);
    store.addEvent({
      projectId: decision.projectId,
      taskId: decision.taskId,
      type: 'decision.failed',
      message: `Could not apply your decision: ${(error as Error).message}`,
    });
    throw error;
  }
  store.addEvent({
    projectId: decision.projectId,
    agentId: decision.agentId,
    taskId: decision.taskId,
    type: 'decision.answered',
    message: `You decided${via === 'telegram' ? ' (Telegram)' : ''}: ${option.label}${note ? ` · “${note.slice(0, 120)}”` : ''}`,
  });
  return store.getDecision(id)!;
}
