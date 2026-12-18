import type { AgentRole, MergeRules, ProjectSettings, TaskStatus } from './types';

export const DEFAULT_BUILD_CONFIG_PATTERNS = [
  '.github/**',
  '**/tsconfig*.json',
  '**/vite.config.*',
  '**/webpack.config.*',
  '**/CMakeLists.txt',
  '**/*.cmake',
  '**/Makefile',
  '**/Dockerfile',
  '**/docker-compose*.yml',
  '**/.gitlab-ci.yml',
];

export const DEFAULT_MERGE_RULES: MergeRules = {
  autoMerge: true,
  askBeforeEveryMerge: false,
  holdOnBuildConfig: true,
  holdOnNewDependency: true,
  holdOnInterfaceChange: true,
  maxReviewRounds: 2,
  buildConfigPatterns: DEFAULT_BUILD_CONFIG_PATTERNS,
};

export function defaultSettings(): ProjectSettings {
  return {
    maxConcurrency: 3,
    developerCount: 3,
    testCommand: '',
    setupCommand: '',
    mergeRules: { ...DEFAULT_MERGE_RULES, buildConfigPatterns: [...DEFAULT_BUILD_CONFIG_PATTERNS] },
    providers: {
      planner: { provider: 'claude' },
      developer: { provider: 'claude' },
      qa: { provider: 'claude' },
      reviewer: { provider: 'claude' },
    },
  };
}

export const ROLE_LABEL: Record<AgentRole, string> = {
  planner: 'Planner',
  developer: 'Developer',
  qa: 'QA',
  reviewer: 'Reviewer',
};

/** GitHub label for each task status (status labels are mutually exclusive). */
export const STATUS_LABEL: Record<TaskStatus, string | null> = {
  draft: null,
  ready: 'ready',
  coding: 'in-progress',
  qa: 'in-review',
  review: 'in-review',
  waiting: 'needs-decision',
  done: 'done',
  cancelled: null,
};

export const STATUS_LABELS = ['ready', 'in-progress', 'in-review', 'needs-decision', 'done'] as const;

export const TASK_STATUS_TEXT: Record<TaskStatus, string> = {
  draft: 'Planned',
  ready: 'Queued',
  coding: 'Coding',
  qa: 'QA',
  review: 'Review',
  waiting: 'Waiting on you',
  done: 'Done',
  cancelled: 'Cancelled',
};

export type Tone = 'working' | 'review' | 'attention' | 'done' | 'idle';

/** Status colours: blue = working, amber = in QA/review, orange-red = needs me, green = done. */
export function taskTone(status: TaskStatus): Tone {
  switch (status) {
    case 'coding':
      return 'working';
    case 'qa':
    case 'review':
      return 'review';
    case 'waiting':
      return 'attention';
    case 'done':
      return 'done';
    default:
      return 'idle';
  }
}

const AGENT_NAMES: Record<AgentRole, string[]> = {
  planner: ['Atlas'],
  developer: ['Nova', 'Rio', 'Kai', 'Juno', 'Ezra', 'Mila', 'Orin', 'Lena'],
  qa: ['Vera'],
  reviewer: ['Sage'],
};

export function agentName(role: AgentRole, index: number): string {
  const names = AGENT_NAMES[role];
  return (
    names[index % names.length]! + (index >= names.length ? ` ${Math.floor(index / names.length) + 1}` : '')
  );
}
