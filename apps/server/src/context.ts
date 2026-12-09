import type { Config } from './config';
import type { Store } from './db/store';
import type { Bus } from './lib/bus';

/**
 * Hooks the workflow engine registers so routes can trigger work without
 * depending on it directly (keeps the API usable with no engine in tests).
 */
export interface EngineHooks {
  generatePlan?(projectId: string): Promise<void>;
  discussPlan?(projectId: string): Promise<void>;
  replyToPlan?(projectId: string): Promise<void>;
  approvePlan?(projectId: string): Promise<void>;
  onDecisionAnswered?(decisionId: string): Promise<void>;
  onProjectResumed?(projectId: string): void;
  createIssueForTask?(taskId: string): Promise<void>;
  cancelTask?(taskId: string): Promise<void>;
  stopPlanner?(projectId: string): Promise<void>;
  deleteProject?(projectId: string): Promise<void>;
  isProjectDeleting?(projectId: string): boolean;
  sendTestMessage?(): Promise<void>;
  telegramEnabled?(): boolean;
}

export interface AppContext {
  config: Config;
  store: Store;
  bus: Bus;
  hooks: EngineHooks;
}
