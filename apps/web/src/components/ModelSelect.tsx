import { useState } from 'react';
import type { ProviderId } from '@control-room/shared';

interface ModelOption {
  value: string;
  label: string;
}

// Presets, not account entitlements. Keep custom IDs available as provider catalogs evolve.
// https://code.claude.com/docs/en/model-config
// https://developers.openai.com/api/docs/models
// https://antigravity.google/docs/cli/headless/#select-a-model-effort-or-agent
const MODELS: Record<ProviderId, ModelOption[]> = {
  claude: [
    { value: 'sonnet', label: 'Claude Sonnet' },
    { value: 'opus', label: 'Claude Opus' },
    { value: 'haiku', label: 'Claude Haiku' },
    { value: 'fable', label: 'Claude Fable' },
  ],
  codex: [
    { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
    { value: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
    { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
    { value: 'gpt-6-luna', label: 'GPT-6 Luna' },
  ],
  gemini: [
    { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    { value: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
    { value: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
    { value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { value: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)' },
    { value: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)' },
    { value: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)' },
    { value: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
    { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  ],
  mock: [],
};

const CUSTOM = '__custom__';

export function ModelSelect({
  provider,
  value,
  onChange,
  label,
}: {
  provider: ProviderId;
  value: string;
  onChange: (model: string) => void;
  label: string;
}) {
  const [custom, setCustom] = useState(false);
  const options = MODELS[provider];
  const isCustom = custom || (!!value && !options.some((option) => option.value === value));

  return (
    <div className="model-select">
      <select
        className="select"
        aria-label={label}
        value={provider === 'mock' ? '' : isCustom ? CUSTOM : value}
        disabled={provider === 'mock'}
        onChange={(event) => {
          const next = event.target.value;
          setCustom(next === CUSTOM);
          onChange(next === CUSTOM ? '' : next);
        }}
      >
        <option value="">{provider === 'mock' ? 'No model (demo)' : 'Provider default'}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        {provider !== 'mock' && <option value={CUSTOM}>Custom model…</option>}
      </select>
      {provider !== 'mock' && isCustom && (
        <input
          className="input"
          aria-label={`${label} ID`}
          placeholder="Enter model ID"
          maxLength={200}
          value={value}
          onChange={(event) => {
            setCustom(true);
            onChange(event.target.value);
          }}
        />
      )}
    </div>
  );
}
