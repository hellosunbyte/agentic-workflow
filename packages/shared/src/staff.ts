import type { AgentRole, ProviderId, ThinkingEffort } from './types';

/**
 * Staff: an app-wide roster of agents you configure once (role, engine, model, API key,
 * Markdown instructions) and assign to projects. A role a project fills from Staff uses only
 * those members; other roles keep the auto-created team.
 *
 * Connections hold the provider accounts members run on: a base URL and an API key, stored
 * encrypted on the server and never sent back to the browser.
 */

export type ConnectionKind =
  | 'openrouter'
  | 'nvidia'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'groq'
  | 'together'
  | 'deepseek'
  | 'mistral'
  | 'xai'
  | 'fireworks'
  | 'ollama'
  | 'lmstudio'
  | 'custom';

export interface ConnectionPreset {
  kind: ConnectionKind;
  label: string;
  /** OpenAI-compatible Chat Completions base URL (…/v1), used by the built-in agent. */
  baseUrl: string;
  /** Where to create a key. */
  keyUrl?: string;
  /** Local servers usually run without a key. */
  keyOptional?: boolean;
  /** Anthropic Messages API base, for running Claude Code on this connection. */
  anthropicBaseUrl?: string;
  /** How the built-in agent sends thinking effort, if the API takes it. */
  effortParam?: 'reasoning_effort' | 'reasoning';
}

export const CONNECTION_PRESETS: readonly ConnectionPreset[] = [
  {
    kind: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    anthropicBaseUrl: 'https://openrouter.ai/api',
    effortParam: 'reasoning',
  },
  {
    kind: 'nvidia',
    label: 'NVIDIA Build (NIM)',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    keyUrl: 'https://build.nvidia.com',
  },
  {
    kind: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    effortParam: 'reasoning_effort',
  },
  {
    kind: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    anthropicBaseUrl: 'https://api.anthropic.com',
  },
  {
    kind: 'gemini',
    label: 'Google Gemini API',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey',
    effortParam: 'reasoning_effort',
  },
  {
    kind: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    kind: 'together',
    label: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    keyUrl: 'https://api.together.ai/settings/api-keys',
  },
  {
    kind: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    kind: 'mistral',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    keyUrl: 'https://console.mistral.ai/api-keys',
  },
  { kind: 'xai', label: 'xAI', baseUrl: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai' },
  {
    kind: 'fireworks',
    label: 'Fireworks AI',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    keyUrl: 'https://fireworks.ai/account/api-keys',
  },
  { kind: 'ollama', label: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', keyOptional: true },
  { kind: 'lmstudio', label: 'LM Studio (local)', baseUrl: 'http://localhost:1234/v1', keyOptional: true },
  { kind: 'custom', label: 'Custom (OpenAI-compatible)', baseUrl: '', keyOptional: true },
];

export const CONNECTION_KINDS = CONNECTION_PRESETS.map((p) => p.kind) as [
  ConnectionKind,
  ...ConnectionKind[],
];

export function connectionPreset(kind: ConnectionKind): ConnectionPreset {
  return (
    CONNECTION_PRESETS.find((p) => p.kind === kind) ?? CONNECTION_PRESETS[CONNECTION_PRESETS.length - 1]!
  );
}

/** A provider account as the browser sees it: the key itself never leaves the server. */
export interface Connection {
  id: string;
  name: string;
  kind: ConnectionKind;
  baseUrl: string;
  hasKey: boolean;
  /** Last four characters of the key, for recognising it. */
  keyHint: string;
  createdAt: string;
  updatedAt: string;
}

/** What runs a member's turns. `api` is Control Room's own agent over a Connection. */
export type StaffEngine = ProviderId;

export const ENGINE_LABEL: Record<StaffEngine, string> = {
  api: 'API model (built-in agent)',
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini (Antigravity)',
  mock: 'Mock (demo)',
};

export const STAFF_ENGINES: readonly StaffEngine[] = ['api', 'claude', 'codex', 'gemini', 'mock'];

/**
 * Which connections an engine can run on. `api` takes any OpenAI-compatible connection; the
 * coding CLIs take a key for their own vendor (and Claude Code also runs on OpenRouter).
 * Engines other than `api` work with no connection, using the machine's sign-in.
 */
export function engineAccepts(engine: StaffEngine, kind: ConnectionKind): boolean {
  switch (engine) {
    case 'api':
      return true;
    case 'claude':
      return !!connectionPreset(kind).anthropicBaseUrl;
    case 'codex':
      return kind === 'openai';
    case 'gemini':
      return kind === 'gemini';
    default:
      return false;
  }
}

export function engineNeedsConnection(engine: StaffEngine): boolean {
  return engine === 'api';
}

export interface StaffMember {
  id: string;
  name: string;
  role: AgentRole;
  /** One line shown on the card, e.g. "Frontend specialist". */
  title: string;
  engine: StaffEngine;
  /** Required for `api`; optional for the CLIs (empty = the machine's sign-in). */
  connectionId: string | null;
  /** Empty = the engine's default model (not allowed for `api`). */
  model: string;
  effort?: ThinkingEffort;
  /** Markdown appended to the role's built-in instructions on every run. */
  instructions: string;
  /** Optional USD per million tokens, to estimate cost when the provider doesn't report it. */
  pricing: { inPerMTok: number; outPerMTok: number };
  /** Projects this member is on. */
  projectIds: string[];
  createdAt: string;
  updatedAt: string;
}

export type StaffMemberInput = Omit<StaffMember, 'id' | 'projectIds' | 'createdAt' | 'updatedAt'>;

/** A model a connection offers, from its /models endpoint. */
export interface RemoteModel {
  id: string;
  name?: string;
  contextLength?: number;
  /** USD per million tokens, when the provider lists prices (OpenRouter). */
  pricing?: { inPerMTok: number; outPerMTok: number };
  /** Whether the model advertises tool calling (OpenRouter); undefined = unknown. */
  tools?: boolean;
}

export const STAFF_LIMITS = { name: 60, title: 120, instructions: 50_000, model: 200 } as const;
