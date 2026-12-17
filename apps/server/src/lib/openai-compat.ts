import type { RemoteModel } from '@control-room/shared';
import type { RunConnection } from '../providers/types';

/** Talks to any OpenAI-compatible API (OpenRouter, NVIDIA NIM, OpenAI, Groq, Ollama, …). */

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ChatTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatResponse {
  choices?: { message?: { content?: string | null; tool_calls?: ChatToolCall[] }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  error?: { message?: string };
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

export function apiUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function apiHeaders(c: Pick<RunConnection, 'kind' | 'apiKey'>): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (c.apiKey) headers.Authorization = `Bearer ${c.apiKey}`;
  if (c.kind === 'anthropic' && c.apiKey) {
    headers['x-api-key'] = c.apiKey;
    headers['anthropic-version'] = '2023-06-01';
  }
  if (c.kind === 'openrouter') headers['X-Title'] = 'Control Room';
  return headers;
}

/** The provider's error text, without echoing anything we sent. */
async function errorText(res: Response): Promise<string> {
  const body = await res.text().catch(() => '');
  try {
    const data = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    const msg = typeof data.error === 'string' ? data.error : (data.error?.message ?? data.message);
    if (msg) return msg.slice(0, 500);
  } catch {
    // not JSON
  }
  return body.trim().slice(0, 300) || res.statusText;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
      },
      { once: true },
    );
  });

/** POST /chat/completions with retries on rate limits and transient server errors. */
export async function chatCompletion(
  c: RunConnection,
  body: Record<string, unknown>,
  opts: { signal?: AbortSignal; timeoutMs?: number; retries?: number; fetchImpl?: typeof fetch } = {},
): Promise<ChatResponse> {
  const { timeoutMs = 5 * 60_000, retries = 4, fetchImpl = fetch } = opts;
  for (let attempt = 0; ; attempt++) {
    opts.signal?.throwIfAborted();
    const signal = opts.signal
      ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(apiUrl(c.baseUrl, 'chat/completions'), {
        method: 'POST',
        headers: apiHeaders(c),
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (opts.signal?.aborted || attempt >= retries) {
        throw new Error(`Can't reach ${c.baseUrl}: ${(e as Error).message}`, { cause: e });
      }
      await sleep(1000 * 2 ** attempt, opts.signal);
      continue;
    }
    if (res.ok) {
      const data = (await res.json()) as ChatResponse;
      if (data.error?.message && !data.choices?.length) throw new ApiError(data.error.message, 502);
      return data;
    }
    if (RETRY_STATUS.has(res.status) && attempt < retries) {
      const after = Number(res.headers.get('retry-after'));
      await res.body?.cancel().catch(() => undefined);
      await sleep(
        Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : 1000 * 2 ** attempt,
        opts.signal,
      );
      continue;
    }
    throw new ApiError(`${res.status} from ${new URL(c.baseUrl).host}: ${await errorText(res)}`, res.status);
  }
}

interface ModelsPayload {
  data?: {
    id?: string;
    name?: string;
    display_name?: string;
    context_length?: number;
    pricing?: { prompt?: string | number; completion?: string | number };
    supported_parameters?: string[];
  }[];
}

/** GET /models, normalised. OpenRouter adds names, context lengths, prices and tool support. */
export async function listModels(
  c: RunConnection,
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<RemoteModel[]> {
  const { fetchImpl = fetch } = opts;
  const signal = opts.signal
    ? AbortSignal.any([opts.signal, AbortSignal.timeout(20_000)])
    : AbortSignal.timeout(20_000);
  let res: Response;
  try {
    res = await fetchImpl(apiUrl(c.baseUrl, 'models'), { headers: apiHeaders(c), signal });
  } catch (e) {
    throw new Error(`Can't reach ${c.baseUrl}: ${(e as Error).message}`, { cause: e });
  }
  if (!res.ok) throw new ApiError(`${res.status}: ${await errorText(res)}`, res.status);
  const payload = (await res.json()) as ModelsPayload;
  const perMTok = (v: string | number | undefined) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e4) / 1e4 : undefined;
  };
  const models: RemoteModel[] = (payload.data ?? [])
    .filter((m) => typeof m.id === 'string' && m.id)
    .map((m) => {
      const id = m.id!.replace(/^models\//, '');
      const inP = perMTok(m.pricing?.prompt);
      const outP = perMTok(m.pricing?.completion);
      return {
        id,
        ...(m.name || m.display_name ? { name: m.name ?? m.display_name } : {}),
        ...(m.context_length ? { contextLength: m.context_length } : {}),
        ...(inP !== undefined && outP !== undefined ? { pricing: { inPerMTok: inP, outPerMTok: outP } } : {}),
        ...(m.supported_parameters ? { tools: m.supported_parameters.includes('tools') } : {}),
      };
    });
  return models.sort((a, b) => a.id.localeCompare(b.id));
}
