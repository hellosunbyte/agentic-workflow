/**
 * Domain types shared by the server and the web app.
 *
 * GitHub is the source of truth for work (issues, labels, branches, PRs); the app keeps
 * its own state in SQLite (projects, agents, runs, decisions, event log) and
 * mirrors issue/PR numbers onto tasks.
 */

import type { StaffMember } from './staff';

export type AgentRole = 'planner' | 'developer' | 'qa' | 'reviewer';

/**
 * Model providers: the coding CLIs using the server machine's login (or a Staff member's key),
 * `api` for Control Room's built-in agent over an OpenAI-compatible API, and a mock for demos and tests.
 */
export type ProviderId = 'claude' | 'codex' | 'gemini' | 'api' | 'mock';
export type ThinkingEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ProviderChoice {
  provider: ProviderId;
  /** Model name passed to the provider; empty = the provider's default. */
  model?: string;
  effort?: ThinkingEffort;
}

export type ProjectStatus =
  | 'draft'
  | 'discussion'
  | 'discussing'
  | 'planning'
  | 'plan_waiting'
  | 'plan_review'
  | 'publishing'
  | 'active'
  | 'done';

export interface MergeRules {
  /** Auto-merge when tests pass, the reviewer approves and the change is low risk. */
  autoMerge: boolean;
  /** Hold every PR for me, whatever the risk. */
  askBeforeEveryMerge: boolean;
  /** Hold PRs that change build or CI config (see buildConfigPatterns). */
  holdOnBuildConfig: boolean;
  /** Hold PRs that add a dependency. */
  holdOnNewDependency: boolean;
  /** Hold PRs the reviewer flags as changing a module interface. */
  holdOnInterfaceChange: boolean;
  /** Hold when the reviewer has requested changes this many times on one PR. */
  maxReviewRounds: number;
  /** Glob-ish path patterns that count as build/CI config. */
  buildConfigPatterns: string[];
}

export interface ProjectSettings {
  /** Max developer agents coding at once. */
  maxConcurrency: number;
  /** Number of developer agents on the team. */
  developerCount: number;
  /** Command QA runs in the PR worktree, e.g. `npm test` or `npx playwright test`. Empty = agent-only QA. */
  testCommand: string;
  /** Command run once in a fresh worktree before coding/testing, e.g. `npm ci`. */
  setupCommand: string;
  mergeRules: MergeRules;
  providers: Record<AgentRole, ProviderChoice>;
}

export interface Project {
  id: string;
  name: string;
  brief: string;
  /** "owner/name" on GitHub, or an absolute path to a local git repository (see repoSource). */
  repo: string;
  baseBranch: string;
  status: ProjectStatus;
  running: boolean;
  settings: ProjectSettings;
  briefUpdatedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type AgentStatus = 'idle' | 'working' | 'waiting' | 'error';

export interface Agent {
  id: string;
  projectId: string;
  role: AgentRole;
  name: string;
  status: AgentStatus;
  /** What the agent owns, e.g. "Renderer, game loop". Grows as it picks up tasks. */
  focus: string;
  currentTaskId: string | null;
  /** Short present-tense description of the current activity. */
  activity: string;
  statusSince: string;
  /** The Staff member this agent is, or null for an auto-created team member. */
  staffId: string | null;
}

/**
 * Task lifecycle. GitHub labels mirror it:
 * draft → (none), ready → `ready`, coding → `in-progress`, qa/review → `in-review`,
 * waiting → `needs-decision`, done → `done`.
 */
export type TaskStatus = 'draft' | 'ready' | 'coding' | 'qa' | 'review' | 'waiting' | 'done' | 'cancelled';

export const TASK_STAGES = ['Planned', 'Coding', 'QA tests', 'Review', 'Merged'] as const;
export type TaskStage = (typeof TASK_STAGES)[number];

export interface TimelineEntry {
  stage: TaskStage;
  at: string;
  note: string;
}

export interface Task {
  id: string;
  projectId: string;
  milestoneId: string | null;
  /** GitHub issue number once created. */
  issueNumber: number | null;
  title: string;
  body: string;
  acceptanceCriteria: string[];
  /** Ids of tasks that must be done first. */
  dependsOn: string[];
  status: TaskStatus;
  /** For `waiting`: the status to resume to once the decision is made. */
  resumeStatus: TaskStatus | null;
  assigneeId: string | null;
  branch: string | null;
  prNumber: number | null;
  prUrl: string | null;
  reviewRounds: number;
  /** Automatic merge-conflict rework attempts, counted apart from reviewer rounds. */
  conflictRounds: number;
  /** Branch commit last handed to QA; rework is a change only if the branch moved past it. */
  qaHead: string | null;
  /** Failed QA/CI attempts since the last explicit retry. */
  qaFailures: number;
  approvedReview: {
    verdict: 'approve' | 'request_changes';
    summary: string;
    comments: string[];
    interfaceChange: boolean;
    risk: 'low' | 'medium' | 'high';
  } | null;
  awaitingCiSince: string | null;
  /** Developer's notes to self across attempts (decision answers, reviewer feedback). */
  notes: string[];
  timeline: TimelineEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface Milestone {
  id: string;
  projectId: string;
  title: string;
  position: number;
}

/** A persisted turn in the project's conversation with its planner. */
export interface PlanMessage {
  id: string;
  projectId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  /** The saved project brief is always the first message, including for older projects. */
  kind?: 'brief';
}

export interface PlannerNotification {
  id: string;
  projectId: string;
  projectName: string;
  kind: 'question' | 'ready' | 'discussion' | 'error';
  message: string;
  createdAt: string;
}

export interface DecisionOption {
  label: string;
  detail: string;
  /** What happens when chosen. `answer` resumes the asking agent with the choice. */
  action: 'answer' | 'merge' | 'request_changes' | 'close_pr' | 'retry' | 'close_task';
}

export type DecisionKind = 'question' | 'merge';

export interface Decision {
  id: string;
  projectId: string;
  taskId: string | null;
  agentId: string | null;
  kind: DecisionKind;
  /** Who asks, e.g. agent name or "Merge gate". */
  from: string;
  /** Short reference, e.g. "task #19" or "PR #27". */
  ref: string;
  title: string;
  context: string;
  options: DecisionOption[];
  recommended: number | null;
  status: 'open' | 'answered' | 'cancelled';
  answer: { optionIndex: number; note: string } | null;
  createdAt: string;
  answeredAt: string | null;
}

export interface Run {
  id: string;
  projectId: string;
  agentId: string;
  taskId: string | null;
  role: AgentRole;
  provider: ProviderId;
  model: string;
  status: 'running' | 'ok' | 'error' | 'cancelled';
  inputTokens: number;
  outputTokens: number;
  summary: string;
  startedAt: string;
  endedAt: string | null;
}

export interface AppEvent {
  id: number;
  projectId: string | null;
  agentId: string | null;
  taskId: string | null;
  type: string;
  message: string;
  at: string;
}

export interface ProjectStats {
  agentsWorking: number;
  decisionsOpen: number;
  tasksTotal: number;
  tasksDone: number;
  shippedThisWeek: number;
  currentMilestone: { title: string; position: number; total: number; percent: number } | null;
}

export interface ProjectSummary extends Project {
  stats: ProjectStats;
}

/** An account (or one of its models) that ran out of usage. Its agents wait and then continue. */
export interface UsageLimit {
  id: string;
  /** The provider or Staff connection, e.g. "Claude". */
  label: string;
  /** What the provider said. */
  message: string;
  /** When the provider says it resets; null when it didn't say. */
  resetsAt: string | null;
  /** When the agents try again. */
  until: string;
  /** The project's agents that are waiting for it. */
  agentIds: string[];
}

export interface ProjectDetail {
  project: Project;
  stats: ProjectStats;
  agents: Agent[];
  milestones: Milestone[];
  tasks: Task[];
  decisions: Decision[];
  events: AppEvent[];
  /** Staff members on this project's team. */
  staff?: StaffMember[];
  /** Usage limits its agents are waiting out. */
  limits?: UsageLimit[];
}

export interface Overview {
  decisionsOpen: number;
  agentsWorking: number;
}

export interface AppSettings {
  telegramBotToken: string;
  telegramChatId: string;
  /** Public URL of the web UI, used in notification links. */
  appUrl: string;
}

/** Server-sent event payload. The UI refetches what changed. */
export interface StreamMessage {
  event: AppEvent;
}

/** Partial settings update; nested objects merge key by key. */
export type ProjectSettingsPatch = Partial<Omit<ProjectSettings, 'mergeRules' | 'providers'>> & {
  mergeRules?: Partial<MergeRules>;
  providers?: Partial<Record<AgentRole, ProviderChoice>>;
};
