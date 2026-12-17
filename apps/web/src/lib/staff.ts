import {
  connectionPreset,
  ENGINE_LABEL,
  type AgentRole,
  type Connection,
  type StaffEngine,
  type StaffMember,
} from '@control-room/shared';

export const ROLE_OPTIONS: { role: AgentRole; label: string; blurb: string }[] = [
  { role: 'planner', label: 'Planner', blurb: 'Turns the brief into milestones and tasks' },
  { role: 'developer', label: 'Developer', blurb: 'Codes tasks on their own branch and opens PRs' },
  { role: 'qa', label: 'QA', blurb: 'Runs the tests and checks each PR against its task' },
  { role: 'reviewer', label: 'Reviewer', blurb: 'Reviews PRs and approves or requests changes' },
];

export const ENGINE_HELP: Record<StaffEngine, string> = {
  api: 'Any model from a connection (OpenRouter, NVIDIA, OpenAI, Groq, local…). Control Room drives it with its own coding tools. The model must support tool calling.',
  claude: 'Claude Code. Uses this machine’s Claude sign-in, or an Anthropic or OpenRouter connection.',
  codex: 'OpenAI Codex. Uses this machine’s Codex sign-in, or an OpenAI connection.',
  gemini: 'Antigravity CLI (agy). Uses this machine’s Antigravity sign-in, or a Gemini API connection.',
  mock: 'No model: canned replies for demos and trying the flow.',
};

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1]![0] : '')).toUpperCase();
}

/** A stable hue per member for their avatar. */
export function avatarHue(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export function engineLine(m: StaffMember, connections: Connection[]): string {
  const conn = connections.find((c) => c.id === m.connectionId);
  const via = conn ? conn.name : m.engine === 'api' ? 'no connection' : 'machine sign-in';
  if (m.engine === 'mock') return ENGINE_LABEL.mock;
  if (m.engine === 'api') return `${m.model || 'no model'} · ${via}`;
  return `${ENGINE_LABEL[m.engine]}${m.model ? ` · ${m.model}` : ''} · ${via}`;
}

export function providerLabel(c: Connection): string {
  return connectionPreset(c.kind).label;
}

export const INSTRUCTION_TEMPLATES: Record<AgentRole, string> = {
  planner: `# How I plan

- Keep tasks small: one pull request each, reviewable in under 15 minutes.
- Put shared foundations (types, schemas, config) in the first milestone.
- Every task gets acceptance criteria someone can check without reading the code.

## Project conventions
-
`,
  developer: `# How I work

- Read the surrounding code first and match its style and naming.
- Add or update tests for every behaviour change.
- Keep pull requests focused; note anything out of scope in the PR description.

## Stack preferences
-

## Never
- Commit secrets, generated files or unrelated formatting changes.
`,
  qa: `# How I test

- Run the project's test command, then check each acceptance criterion by hand.
- Try the edge cases: empty input, very long input, errors from dependencies.
- Report failures with exact steps to reproduce and the output you saw.
`,
  reviewer: `# How I review

- Correctness first, then security, then readability.
- Request changes only for real problems; mention nits without blocking.
- Check that tests cover the change and that the PR matches its task.
`,
};
