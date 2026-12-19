import type { ProviderChoice, ProviderId, ThinkingEffort } from './types';

export const THINKING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const EFFORT_LABEL: Record<ThinkingEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

export interface ModelOption {
  value: string;
  label: string;
  efforts?: readonly ThinkingEffort[];
  /** Antigravity encodes the model's default effort in its runtime slug. */
  defaultEffort?: ThinkingEffort;
}

// Presets are maintained independently of account entitlements. Custom model IDs remain supported.
// https://code.claude.com/docs/en/model-config#adjust-effort-level
// https://developers.openai.com/api/docs/models
// https://antigravity.google/docs/cli/headless/#select-a-model-effort-or-agent
export const MODEL_CATALOG: Record<ProviderId, readonly ModelOption[]> = {
  claude: [
    { value: 'sonnet', label: 'Claude Sonnet', efforts: THINKING_EFFORTS },
    { value: 'opus', label: 'Claude Opus', efforts: THINKING_EFFORTS },
    { value: 'haiku', label: 'Claude Haiku', efforts: THINKING_EFFORTS },
    { value: 'fable', label: 'Claude Fable', efforts: THINKING_EFFORTS },
  ],
  codex: [
    { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: THINKING_EFFORTS },
    { value: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', efforts: THINKING_EFFORTS },
    { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', efforts: THINKING_EFFORTS },
    { value: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: THINKING_EFFORTS },
  ],
  gemini: [
    {
      value: 'gemini-4-hydrogen',
      label: 'Gemini 4 Hydrogen',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high',
    },
    {
      value: 'gemini-4-carbon',
      label: 'Gemini 4 Carbon',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
    },
    {
      value: 'gemini-4-neon',
      label: 'Gemini 4 Neon',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high',
    },
    { value: 'gemini-4-argon', label: 'Gemini 4 Argon', efforts: ['medium', 'high'], defaultEffort: 'high' },
    {
      value: 'gemini-3.8-flash',
      label: 'Gemini 3.8 Flash',
      efforts: ['medium', 'high'],
      defaultEffort: 'medium',
    },
    { value: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', efforts: ['high'], defaultEffort: 'high' },
    { value: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
    { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  ],
  api: [],
  mock: [],
};

/** Preserve selections saved before Gemini model and effort were separated. */
export function normalizeModelChoice(choice: ProviderChoice): ProviderChoice {
  if (choice.provider !== 'gemini' || !choice.model) return choice;
  for (const option of MODEL_CATALOG.gemini) {
    const effort = option.efforts?.find((level) => choice.model === `${option.value}-${level}`);
    if (effort) return { ...choice, model: option.value, effort: choice.effort ?? effort };
  }
  return choice;
}

export function supportsModelEffort(choice: ProviderChoice): boolean {
  const normalized = normalizeModelChoice(choice);
  if (!normalized.effort) return true;
  if (!normalized.model || normalized.provider === 'mock') return false;
  const option = MODEL_CATALOG[normalized.provider].find((item) => item.value === normalized.model);
  // Custom IDs may expose capabilities outside the maintained catalog.
  return !option || !!option.efforts?.includes(normalized.effort);
}

export function geminiRuntimeModel(model?: string, effort?: ThinkingEffort): string | undefined {
  const choice = normalizeModelChoice({ provider: 'gemini', model, effort });
  const option = MODEL_CATALOG.gemini.find((item) => item.value === choice.model);
  return option?.defaultEffort
    ? `${option.value}-${choice.effort ?? option.defaultEffort}`
    : choice.model || undefined;
}
