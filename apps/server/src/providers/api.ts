import { connectionPreset, type ThinkingEffort } from '@control-room/shared';
import { chatCompletion, type ChatMessage } from '../lib/openai-compat';
import { describeCall, runTool, toolsFor } from './api-tools';
import type { AgentProvider, AgentRunRequest, AgentRunResult } from './types';

const BASE_PROMPT = `You are a software engineering agent working in a repository on disk, through tools.

- Use the tools to look before you change anything: list_files, read_file and search.
- Paths are relative to the working directory. You can't reach files outside it.
- Make focused changes that follow the code's existing style. Prefer edit_file for small changes.
- When the task asks for a final answer in a particular format, end with exactly that answer and no
  tool calls. Your last message without tool calls ends the run.`;

/** Older tool results beyond this many characters of history are shortened to save context. */
const HISTORY_BUDGET = 240_000;
const KEEP_RECENT_TOOL_RESULTS = 10;

const effortFor = (effort: ThinkingEffort): 'low' | 'medium' | 'high' =>
  effort === 'xhigh' || effort === 'max' ? 'high' : effort;

function compact(messages: ChatMessage[]) {
  let size = messages.reduce((s, m) => s + (m.content?.length ?? 0), 0);
  if (size <= HISTORY_BUDGET) return;
  const toolIdx = messages.flatMap((m, i) => (m.role === 'tool' ? [i] : []));
  for (const i of toolIdx.slice(0, -KEEP_RECENT_TOOL_RESULTS)) {
    const m = messages[i] as Extract<ChatMessage, { role: 'tool' }>;
    if (m.content.length <= 400) continue;
    size -= m.content.length - 400;
    m.content = `${m.content.slice(0, 300)}\n… (older output shortened; run the tool again if you need it)`;
    if (size <= HISTORY_BUDGET) return;
  }
}

export interface ApiAgentOptions {
  maxTurns?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Control Room's own coding agent for models without one: any OpenAI-compatible Chat Completions
 * API (OpenRouter, NVIDIA NIM, OpenAI, Groq, Together, Ollama, …) driven through a tool loop.
 * The model must support tool (function) calling.
 */
export class ApiAgentProvider implements AgentProvider {
  readonly id = 'api' as const;

  constructor(private options: ApiAgentOptions = {}) {}

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    const c = req.connection;
    if (!c) throw new Error('API agents need a connection; pick one in Staff');
    if (!req.model) throw new Error('API agents need a model; pick one in Staff');
    const preset = connectionPreset(c.kind);
    const maxTurns = this.options.maxTurns ?? 150;
    const pricing = req.pricing;

    const messages: ChatMessage[] = [
      { role: 'system', content: `${BASE_PROMPT}\n\n${req.systemPrompt}` },
      { role: 'user', content: req.prompt },
    ];
    const tools = toolsFor(req.access);
    let inputTokens = 0;
    let outputTokens = 0;
    let reportedCost = 0;
    let costReported = false;
    const cost = () =>
      costReported
        ? reportedCost
        : pricing
          ? (inputTokens / 1e6) * pricing.inPerMTok + (outputTokens / 1e6) * pricing.outPerMTok
          : 0;
    const fail = (message: string, cause?: unknown) =>
      Object.assign(new Error(message, { cause }), { costUsd: cost(), inputTokens, outputTokens });

    for (let turn = 0; turn < maxTurns; turn++) {
      const body: Record<string, unknown> = { model: req.model, messages, tools };
      if (req.effort && preset.effortParam === 'reasoning_effort')
        body.reasoning_effort = effortFor(req.effort);
      if (req.effort && preset.effortParam === 'reasoning')
        body.reasoning = { effort: effortFor(req.effort) };
      if (c.kind === 'openrouter') body.usage = { include: true };

      let res;
      try {
        res = await chatCompletion(c, body, { signal: req.signal, fetchImpl: this.options.fetchImpl });
      } catch (e) {
        throw fail((e as Error).message, e);
      }
      inputTokens += res.usage?.prompt_tokens ?? 0;
      outputTokens += res.usage?.completion_tokens ?? 0;
      if (typeof res.usage?.cost === 'number') {
        reportedCost += res.usage.cost;
        costReported = true;
      }

      const msg = res.choices?.[0]?.message;
      if (!msg) throw fail('The model returned no message');
      const text = msg.content ?? '';
      const calls = msg.tool_calls ?? [];
      if (text.trim()) req.onProgress?.(text.trim().split('\n')[0]!.slice(0, 200));
      messages.push({
        role: 'assistant',
        content: text || null,
        ...(calls.length ? { tool_calls: calls } : {}),
      });

      if (!calls.length) {
        if (!text.trim()) throw fail('The model ended its turn without an answer');
        return { text, costUsd: cost(), inputTokens, outputTokens, costEstimated: !costReported };
      }

      for (const call of calls) {
        const name = call.function?.name ?? '';
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(call.function?.arguments || '{}') as Record<string, unknown>;
        } catch {
          // runTool reports it to the model
        }
        req.onProgress?.(describeCall(name, parsed));
        const result = await runTool(req.cwd, req.access, name, call.function?.arguments ?? '', req.signal);
        messages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }

      if (req.maxBudgetUsd !== undefined && cost() > req.maxBudgetUsd)
        throw fail(`Stopped: this run's cost passed the remaining budget of $${req.maxBudgetUsd.toFixed(2)}`);
      compact(messages);
    }
    throw fail(`Stopped after ${maxTurns} model turns without a final answer`);
  }
}
