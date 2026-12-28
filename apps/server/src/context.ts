import type { UsageLimit } from '@control-room/shared';
import type { Config } from './config';
import type { Store } from './db/store';
import type { Bus } from './lib/bus';
import { Secrets } from './lib/secrets';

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
  /** Whether the engine has work in hand for an agent, which its database status may not show yet. */
  isAgentBusy?(agentId: string): boolean;
  /** Usage limits this project's agents are waiting out. */
  usageLimits?(projectId: string): UsageLimit[];
  /** Lets the agents on an account try again now, without waiting for its limit to end. */
  retryUsageLimit?(limitId: string): void;
}

export interface AppContext {
  config: Config;
  store: Store;
  bus: Bus;
  hooks: EngineHooks;
  /** Encrypts Staff API keys; defaults to one built from config. */
  secrets?: Secrets;
}

export function secretsFor(ctx: AppContext): Secrets {
  ctx.secrets ??= new Secrets({ secretsKey: ctx.config.SECRETS_KEY, keyFile: ctx.config.secretKeyFile });
  return ctx.secrets;
}
