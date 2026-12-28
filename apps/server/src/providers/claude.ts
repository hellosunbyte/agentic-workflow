import { query, type Options, type SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk';
import { connectionPreset } from '@control-room/shared';
import { UsageLimitError } from '../lib/usage-limit';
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

function claudeLimit(message: string, info?: SDKRateLimitInfo) {
  // The SDK doesn't document the unit: accept Unix seconds or milliseconds.
  const at = info?.resetsAt;
  return new UsageLimitError(
    message,
    at ? new Date(at > 1e12 ? at : at * 1000) : undefined,
    info?.rateLimitType === 'seven_day_opus' || info?.rateLimitType === 'seven_day_sonnet',
  );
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
      ...(req.connection ? { env: claudeEnv(req.connection) } : {}),
      ...(req.access === 'write'
        ? { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true }
        : { permissionMode: 'dontAsk', allowedTools: READ_ONLY_TOOLS }),
    };

    let refused: SDKRateLimitInfo | undefined;
    let apiError: string | undefined;
    for await (const msg of query({ prompt: req.prompt, options })) {
      if (msg.type === 'rate_limit_event') {
        const info = msg.rate_limit_info;
        refused = info.status === 'rejected' && !info.isUsingOverage ? info : undefined;
      } else if (msg.type === 'assistant') {
        // An error arrives as a message too; its text is not progress.
        if (!msg.parent_tool_use_id) apiError = msg.error;
        if (msg.error) continue;
        for (const block of msg.message.content) {
          if (block.type === 'text' && block.text.trim())
            req.onProgress?.(block.text.trim().split('\n')[0]!.slice(0, 200));
        }
      } else if (msg.type === 'result') {
        const usage = Object.values(msg.modelUsage ?? {});
        const inputTokens = usage.reduce((s, u) => s + (u.inputTokens ?? 0), 0);
        const outputTokens = usage.reduce((s, u) => s + (u.outputTokens ?? 0), 0);
        if (msg.subtype !== 'success') {
          throw Object.assign(
            new Error(
              `Claude run ended: ${msg.subtype}${msg.errors?.length ? ` (${msg.errors.join('; ')})` : ''}`,
            ),
            { inputTokens, outputTokens },
          );
        }
        // "success" with is_error: the turn ended on an API error and `result` is its message.
        if (msg.is_error) {
          const limited =
            refused ||
            apiError === 'rate_limit' ||
            apiError === 'billing_error' ||
            msg.api_error_status === 429;
          throw Object.assign(limited ? claudeLimit(msg.result, refused) : new Error(msg.result), {
            inputTokens,
            outputTokens,
          });
        }
        return { text: msg.result, inputTokens, outputTokens };
      }
    }
    throw new Error('Claude run ended without a result');
  }
}
