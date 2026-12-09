import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import type { AgentProvider, AgentRunRequest, AgentRunResult } from './types';

const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep', 'LS'];

/**
 * Claude via the Claude Agent SDK. Auth comes from the Claude Code login on this machine
 * (`claude` → /login with a Claude subscription), or ANTHROPIC_API_KEY if set.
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
