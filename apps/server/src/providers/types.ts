import type { AgentRole, ProviderId, ThinkingEffort } from '@control-room/shared';

export interface AgentRunRequest {
  role: AgentRole;
  /** Role instructions; appended to the provider's own coding-agent system prompt. */
  systemPrompt: string;
  prompt: string;
  /** Working directory (a git worktree or the project clone). */
  cwd: string;
  model?: string;
  effort?: ThinkingEffort;
  /** `read-only` agents may read and search; `write` agents may edit files and run commands in cwd. */
  access: 'read-only' | 'write';
  signal?: AbortSignal;
  /** Hard stop for this run, where the provider supports it. */
  maxBudgetUsd?: number;
  /** Short progress lines (assistant text) for the activity feed. */
  onProgress?: (line: string) => void;
}

export interface AgentRunResult {
  /** The agent's final message. */
  text: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  /** True when the provider doesn't report cost (e.g. subscription login) and costUsd is an estimate or 0. */
  costEstimated: boolean;
}

/**
 * A model backend. Claude (Agent SDK), Codex (Codex SDK) and Gemini (Antigravity CLI) use the
 * login on the machine running the server, plus a mock for demos and tests.
 * Adding a provider = implementing this interface and registering it in providers/index.ts.
 */
export interface AgentProvider {
  readonly id: ProviderId;
  run(req: AgentRunRequest): Promise<AgentRunResult>;
}
