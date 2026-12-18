import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import { connectionPreset } from '@control-room/shared';
import type { AgentProvider, AgentRunRequest, AgentRunResult, RunConnection } from './types';

const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep', 'LS'];

/** Environment for a run on a Staff connection: an Anthropic key, or another Anthropic-compatible API. */
export function claudeEnv(connection: RunConnection, base: NodeJS.ProcessEnv = process.env) {
  const baseUrl = connectionPreset(connection.kind).anthropicBaseUrl;
  if (!baseUrl)
    throw new Error(`Claude Code can't run on a ${connectionPreset(connection.kind).label} connection`);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined) env[k] = v;
  delete env.ANTHROPIC_AUTH_TOKEN;
  env.ANTHROPIC_BASE_URL = baseUrl;
  if (connection.kind === 'anthropic') {
    env.ANTHROPIC_API_KEY = connection.apiKey;
  } else {
    // Third-party Anthropic-compatible endpoints (OpenRouter) take the key as a bearer token.
    env.ANTHROPIC_AUTH_TOKEN = connection.apiKey;
    env.ANTHROPIC_API_KEY = '';
  }
  return env;
}

/**
 * Claude via the Claude Agent SDK. Auth comes from the Claude Code login on this machine
 * (`claude` → /login with a Claude subscription), ANTHROPIC_API_KEY if set, or a Staff
 * member's connection (an Anthropic key, or OpenRouter).
 */
export class ClaudeProvider implements AgentProvider {
  readonly id = 'claude' as const;

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    req.signal?.throwIfAborted();
    const abortController = new AbortController();
    req.signal?.addEventListener('abort', () => abortController.abort(), { once: true });

    const options: Options = {
      cwd: req.cwd,
      model: req.model || undefined,
      effort: req.effort,
      abortController,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: req.systemPrompt },
      // Load the repo's CLAUDE.md / AGENTS.md conventions, nothing from the host user.
      settingSources: ['project'],
      maxBudgetUsd: req.maxBudgetUsd,
      ...(req.connection ? { env: claudeEnv(req.connection) } : {}),
      ...(req.access === 'write'
        ? { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true }
        : { permissionMode: 'dontAsk', allowedTools: READ_ONLY_TOOLS }),
    };

    for await (const msg of query({ prompt: req.prompt, options })) {
      if (msg.type === 'assistant') {
        for (const block of msg.message.content) {
          if (block.type === 'text' && block.text.trim())
            req.onProgress?.(block.text.trim().split('\n')[0]!.slice(0, 200));
        }
      } else if (msg.type === 'result') {
        const usage = Object.values(msg.modelUsage ?? {});
        const inputTokens = usage.reduce((s, u) => s + (u.inputTokens ?? 0), 0);
        const outputTokens = usage.reduce((s, u) => s + (u.outputTokens ?? 0), 0);
        if (msg.subtype !== 'success') {
          const err = new Error(
            `Claude run ended: ${msg.subtype}${msg.errors?.length ? ` (${msg.errors.join('; ')})` : ''}`,
          );
          Object.assign(err, { costUsd: msg.total_cost_usd });
          throw err;
        }
        return {
          text: msg.result,
          costUsd: msg.total_cost_usd,
          inputTokens,
          outputTokens,
          costEstimated: false,
        };
      }
    }
    throw new Error('Claude run ended without a result');
  }
}
