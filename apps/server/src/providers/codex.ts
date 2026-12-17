import { Codex } from '@openai/codex-sdk';
import type { AgentProvider, AgentRunRequest, AgentRunResult } from './types';

/**
 * OpenAI Codex via the Codex SDK. Auth comes from the Codex CLI login on this machine
 * (`codex login` with a ChatGPT plan), OPENAI_API_KEY / CODEX_API_KEY if set, or a Staff
 * member's OpenAI connection.
 * Codex reports tokens but not cost; CODEX_USD_PER_MTOK_IN/OUT give an optional estimate.
 */
export class CodexProvider implements AgentProvider {
  readonly id = 'codex' as const;
  private codex = new Codex();

  constructor(private pricing: { inPerMTok: number; outPerMTok: number } = { inPerMTok: 0, outPerMTok: 0 }) {}

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    const codex = req.connection
      ? new Codex({ apiKey: req.connection.apiKey, baseUrl: req.connection.baseUrl })
      : this.codex;
    const pricing = req.pricing ?? this.pricing;
    const thread = codex.startThread({
      workingDirectory: req.cwd,
      model: req.model || undefined,
      modelReasoningEffort: req.effort,
      sandboxMode: req.access === 'write' ? 'workspace-write' : 'read-only',
      approvalPolicy: 'never',
      skipGitRepoCheck: true,
    });
    const turn = await thread.run(`${req.systemPrompt}\n\n---\n\n${req.prompt}`, { signal: req.signal });
    const inputTokens = turn.usage?.input_tokens ?? 0;
    const outputTokens = turn.usage?.output_tokens ?? 0;
    const costUsd = (inputTokens / 1e6) * pricing.inPerMTok + (outputTokens / 1e6) * pricing.outPerMTok;
    for (const item of turn.items) {
      if (item.type === 'agent_message' && item.text.trim())
        req.onProgress?.(item.text.trim().split('\n')[0]!.slice(0, 200));
    }
    return { text: turn.finalResponse, costUsd, inputTokens, outputTokens, costEstimated: true };
  }
}
