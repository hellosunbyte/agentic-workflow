import type { ProviderId } from '@control-room/shared';
import { ClaudeProvider } from './claude';
import { CodexProvider } from './codex';
import { GeminiProvider } from './gemini';
import { MockProvider } from './mock';
import type { AgentProvider } from './types';

export type ProviderRegistry = (id: ProviderId) => AgentProvider;

export function createProviders(env: NodeJS.ProcessEnv = process.env): ProviderRegistry {
  const cache = new Map<ProviderId, AgentProvider>();
  return (id) => {
    let p = cache.get(id);
    if (!p) {
      p =
        id === 'claude'
          ? new ClaudeProvider()
          : id === 'codex'
            ? new CodexProvider({
                inPerMTok: Number(env.CODEX_USD_PER_MTOK_IN ?? 0) || 0,
                outPerMTok: Number(env.CODEX_USD_PER_MTOK_OUT ?? 0) || 0,
              })
            : id === 'gemini'
              ? new GeminiProvider({
                  inPerMTok: Number(env.GEMINI_USD_PER_MTOK_IN ?? 0) || 0,
                  outPerMTok: Number(env.GEMINI_USD_PER_MTOK_OUT ?? 0) || 0,
                })
              : new MockProvider({ delayMs: Number(env.MOCK_DELAY_MS ?? 1500) || 0 });
      cache.set(id, p);
    }
    return p;
  };
}

export { MockProvider } from './mock';
export type { AgentProvider, AgentRunRequest, AgentRunResult } from './types';
