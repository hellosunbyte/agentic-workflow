import {
  defaultSettings,
  startOfWeek,
  type Agent,
  type AgentRole,
  type AppEvent,
  type AppSettings,
  type Connection,
  type ConnectionKind,
  type GitHubApp,
  type Decision,
  type Milestone,
  type PlanMessage,
  type PlannerNotification,
  type Project,
  type ProjectSettings,
  type ProjectSettingsPatch,
  type ProjectStats,
  type Run,
  type StaffEngine,
  type StaffMember,
  type StaffMemberInput,
  type Task,
  type TaskStage,
  type ThinkingEffort,
} from '@control-room/shared';
import type { Bus } from '../lib/bus';
import { newId, nowIso } from '../lib/ids';
import type { DB } from './database';

type Row = Record<string, unknown>;

const json = <T>(v: unknown, fallback: T): T => {
  if (typeof v !== 'string' || v === '') return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
};

/** Deep-merges stored settings over defaults so new settings keys get sane values. */
function mergeSettings(stored: ProjectSettingsPatch): ProjectSettings {
  const d = defaultSettings();
  return {
    ...d,
    ...stored,
    mergeRules: { ...d.mergeRules, ...(stored.mergeRules ?? {}) },
    providers: { ...d.providers, ...(stored.providers ?? {}) },
  };
}

const toProject = (r: Row): Project => ({
  id: r.id as string,
  name: r.name as string,
  brief: r.brief as string,
  repo: r.repo as string,
  baseBranch: r.base_branch as string,
  status: r.status as Project['status'],
  running: r.running === 1,
  settings: mergeSettings(json(r.settings, {})),
  briefUpdatedAt: r.brief_updated_at as string,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

const toAgent = (r: Row): Agent => ({
  id: r.id as string,
  projectId: r.project_id as string,
  role: r.role as AgentRole,
  name: r.name as string,
  status: r.status as Agent['status'],
  focus: r.focus as string,
  currentTaskId: (r.current_task_id as string | null) ?? null,
  activity: r.activity as string,
  statusSince: r.status_since as string,
  staffId: (r.staff_id as string | null) ?? null,
});

const toConnection = (r: Row): Connection => ({
  id: r.id as string,
  name: r.name as string,
  kind: r.kind as ConnectionKind,
  baseUrl: r.base_url as string,
  hasKey: r.api_key_enc !== '',
  keyHint: r.key_hint as string,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

const toStaff = (r: Row, projectIds: string[]): StaffMember => ({
  id: r.id as string,
  name: r.name as string,
  role: r.role as AgentRole,
  title: r.title as string,
  engine: r.engine as StaffEngine,
  connectionId: (r.connection_id as string | null) ?? null,
  model: r.model as string,
  ...(r.effort ? { effort: r.effort as ThinkingEffort } : {}),
  instructions: r.instructions as string,
  githubAppId: (r.github_app_id as string | null) ?? null,
  projectIds,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

const toGitHubApp = (r: Row): GitHubApp => ({
  id: r.id as string,
  appId: r.app_id as string,
  name: r.name as string,
  slug: r.slug as string,
  url: r.url as string,
  owner: r.owner as string,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

const toMilestone = (r: Row): Milestone => ({
  id: r.id as string,
  projectId: r.project_id as string,
  title: r.title as string,
  position: r.position as number,
});

const toTask = (r: Row): Task => ({
  id: r.id as string,
  projectId: r.project_id as string,
  milestoneId: (r.milestone_id as string | null) ?? null,
  issueNumber: (r.issue_number as number | null) ?? null,
  title: r.title as string,
  body: r.body as string,
  acceptanceCriteria: json(r.acceptance_criteria, []),
  dependsOn: json(r.depends_on, []),
  status: r.status as Task['status'],
  resumeStatus: (r.resume_status as Task['status'] | null) ?? null,
  assigneeId: (r.assignee_id as string | null) ?? null,
  branch: (r.branch as string | null) ?? null,
  prNumber: (r.pr_number as number | null) ?? null,
  prUrl: (r.pr_url as string | null) ?? null,
  reviewRounds: r.review_rounds as number,
  conflictRounds: r.conflict_rounds as number,
  qaHead: (r.qa_head as string | null) ?? null,
  qaFailures: r.qa_failures as number,
  approvedReview: json(r.approved_review, null),
  awaitingCiSince: (r.awaiting_ci_since as string | null) ?? null,
  notes: json(r.notes, []),
  timeline: json(r.timeline, []),
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

const toDecision = (r: Row): Decision => ({
  id: r.id as string,
  projectId: r.project_id as string,
  taskId: (r.task_id as string | null) ?? null,
  agentId: (r.agent_id as string | null) ?? null,
  kind: r.kind as Decision['kind'],
  from: r.from_label as string,
  ref: r.ref as string,
  title: r.title as string,
  context: r.context as string,
  options: json(r.options, []),
  recommended: (r.recommended as number | null) ?? null,
  status: r.status as Decision['status'],
  answer: json(r.answer, null),
  createdAt: r.created_at as string,
  answeredAt: (r.answered_at as string | null) ?? null,
});

const toRun = (r: Row): Run => ({
  id: r.id as string,
  projectId: r.project_id as string,
  agentId: r.agent_id as string,
  taskId: (r.task_id as string | null) ?? null,
  role: r.role as AgentRole,
  provider: r.provider as Run['provider'],
  model: r.model as string,
  status: r.status as Run['status'],
  inputTokens: r.input_tokens as number,
  outputTokens: r.output_tokens as number,
  summary: r.summary as string,
  startedAt: r.started_at as string,
  endedAt: (r.ended_at as string | null) ?? null,
});

const toEvent = (r: Row): AppEvent => ({
  id: r.id as number,
  projectId: (r.project_id as string | null) ?? null,
  agentId: (r.agent_id as string | null) ?? null,
  taskId: (r.task_id as string | null) ?? null,
  type: r.type as string,
  message: r.message as string,
  at: r.at as string,
});

export interface NewTask {
  projectId: string;
  milestoneId?: string | null;
  title: string;
  body?: string;
  acceptanceCriteria?: string[];
  dependsOn?: string[];
  status?: Task['status'];
  position?: number;
}

export type TaskPatch = Partial<Omit<Task, 'id' | 'projectId' | 'createdAt' | 'updatedAt' | 'timeline'>>;

/** All SQLite access goes through here. Every write that matters to the UI also logs an event. */
export class Store {
  constructor(
    readonly db: DB,
    private bus?: Bus,
  ) {}

  tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /** Invalidate live resources without adding routine state writes to the activity log. */
  private changed(projectId: string, agentId: string | null = null, taskId: string | null = null) {
    this.bus?.publish({
      id: 0,
      projectId,
      agentId,
      taskId,
      type: 'state.changed',
      message: '',
      at: nowIso(),
    });
  }

  /* ---------------- projects ---------------- */

  createProject(input: {
    name: string;
    brief: string;
    repo: string;
    baseBranch?: string;
    settings?: ProjectSettingsPatch;
  }): Project {
    const id = newId('prj');
    const now = nowIso();
    const settings = mergeSettings(input.settings ?? {});
    this.db
      .prepare(
        `INSERT INTO projects (id, name, brief, repo, base_branch, status, running, settings, brief_updated_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'draft', 0, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.brief,
        input.repo,
        input.baseBranch ?? 'main',
        JSON.stringify(settings),
        now,
        now,
        now,
      );
    this.addEvent({ projectId: id, type: 'project.created', message: `Project created: ${input.name}` });
    this.db
      .prepare(
        "INSERT INTO plan_messages (id, project_id, role, content, created_at, kind) VALUES (?, ?, 'user', ?, ?, 'brief')",
      )
      .run(`brief_${id}`, id, input.brief, now);
    return this.getProject(id)!;
  }

  getProject(id: string): Project | null {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return r ? toProject(r) : null;
  }

  listProjects(): Project[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all() as Row[]).map(toProject);
  }

  updateProject(
    id: string,
    patch: Partial<Pick<Project, 'name' | 'brief' | 'repo' | 'baseBranch' | 'status' | 'running'>> & {
      settings?: ProjectSettingsPatch;
    },
  ): Project {
    const p = this.getProject(id);
    if (!p) throw new Error(`Project ${id} not found`);
    const now = nowIso();
    const settings = patch.settings
      ? mergeSettings({
          ...p.settings,
          ...patch.settings,
          mergeRules: { ...p.settings.mergeRules, ...(patch.settings.mergeRules ?? {}) },
          providers: { ...p.settings.providers, ...(patch.settings.providers ?? {}) },
        })
      : p.settings;
    const next = { ...p, ...patch, settings };
    this.db
      .prepare(
        `UPDATE projects SET name=?, brief=?, repo=?, base_branch=?, status=?, running=?, settings=?,
         brief_updated_at=?, updated_at=? WHERE id=?`,
      )
      .run(
        next.name,
        next.brief,
        next.repo,
        next.baseBranch,
        next.status,
        next.running ? 1 : 0,
        JSON.stringify(next.settings),
        patch.brief !== undefined && patch.brief !== p.brief ? now : p.briefUpdatedAt,
        now,
        id,
      );
    if (patch.brief !== undefined && patch.brief !== p.brief) {
      this.addPlanMessage(id, 'user', `Project brief updated:\n${patch.brief}`);
    }
    this.changed(id);
    return this.getProject(id)!;
  }

  deleteProject(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM events WHERE project_id = ?').run(id);
    this.changed(id);
  }

  /* ---------------- planner conversation ---------------- */

  listPlanMessages(projectId: string): PlanMessage[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM plan_messages WHERE project_id = ? ORDER BY CASE kind WHEN 'brief' THEN 0 ELSE 1 END, sequence",
      )
      .all(projectId) as Row[];
    return rows.map((r) => ({
      id: r.id as string,
      projectId: r.project_id as string,
      role: r.role as PlanMessage['role'],
      content: r.content as string,
      createdAt: r.created_at as string,
      ...(r.kind === 'brief' ? { kind: 'brief' as const } : {}),
    }));
  }

  /** A question remains unresolved through answers, failed turns and server restarts until ready. */
  isPlanWaiting(projectId: string): boolean {
    return (
      this.latestPlanEvent(projectId, ['plan.question', 'plan.ready', 'plan.approved'])?.type ===
      'plan.question'
    );
  }

  latestPlanEvent(projectId: string, types: string[]): AppEvent | null {
    const row = this.db
      .prepare(
        `SELECT * FROM events WHERE project_id = ? AND type IN (${types.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`,
      )
      .get(projectId, ...types) as Row | undefined;
    return row ? toEvent(row) : null;
  }

  listPlannerNotifications(): PlannerNotification[] {
    const notifications: PlannerNotification[] = [];
    for (const project of this.listProjects()) {
      if (['active', 'done', 'planning', 'discussing', 'publishing'].includes(project.status)) continue;
      const waiting = this.isPlanWaiting(project.id);
      const add = (kind: PlannerNotification['kind'], event: AppEvent | null) => {
        if (event)
          notifications.push({
            id: `plan-${kind}-${event.id}`,
            projectId: project.id,
            projectName: project.name,
            kind,
            message: event.message,
            createdAt: event.at,
          });
      };
      if (project.status === 'plan_waiting' || waiting)
        add('question', this.latestPlanEvent(project.id, ['plan.question']));
      if (project.status === 'plan_review' && !waiting)
        add('ready', this.latestPlanEvent(project.id, ['plan.ready']));
      if (project.status === 'discussion')
        add('discussion', this.latestPlanEvent(project.id, ['plan.discussed']));
      const latest = this.latestPlanEvent(project.id, [
        'plan.failed',
        'plan.question',
        'plan.ready',
        'plan.replied',
        'plan.discussed',
      ]);
      if (latest?.type === 'plan.failed') add('error', latest);
    }
    return notifications.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  addPlanMessage(projectId: string, role: PlanMessage['role'], content: string): PlanMessage {
    const message: PlanMessage = { id: newId('msg'), projectId, role, content, createdAt: nowIso() };
    this.db
      .prepare('INSERT INTO plan_messages (id, project_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(message.id, projectId, role, content, message.createdAt);
    this.addEvent({
      projectId,
      type: 'plan.message',
      message: role === 'user' ? 'You sent a message to the planner' : 'The planner replied',
    });
    return message;
  }

  /* ---------------- agents ---------------- */

  createAgent(input: {
    projectId: string;
    role: AgentRole;
    name: string;
    focus?: string;
    position?: number;
    staffId?: string | null;
  }): Agent {
    const id = newId('agt');
    this.db
      .prepare(
        `INSERT INTO agents (id, project_id, role, name, status, focus, activity, status_since, position, staff_id)
         VALUES (?, ?, ?, ?, 'idle', ?, '', ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.role,
        input.name,
        input.focus ?? '',
        nowIso(),
        input.position ?? 0,
        input.staffId ?? null,
      );
    return this.getAgent(id)!;
  }

  /** Every project agent that is this Staff member. */
  listStaffAgents(staffId: string): Agent[] {
    return (this.db.prepare('SELECT * FROM agents WHERE staff_id = ?').all(staffId) as Row[]).map(toAgent);
  }

  /** Keeps a member's project agents in step with their Staff profile. */
  syncStaffAgents(staffId: string, patch: { name: string; role: AgentRole }): void {
    this.db
      .prepare('UPDATE agents SET name = ?, role = ? WHERE staff_id = ?')
      .run(patch.name, patch.role, staffId);
  }

  getAgent(id: string): Agent | null {
    const r = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Row | undefined;
    return r ? toAgent(r) : null;
  }

  listAgents(projectId: string): Agent[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM agents WHERE project_id = ? ORDER BY
           CASE role WHEN 'planner' THEN 0 WHEN 'developer' THEN 1 WHEN 'qa' THEN 2 ELSE 3 END,
           staff_id IS NULL, position, rowid`,
        )
        .all(projectId) as Row[]
    ).map(toAgent);
  }

  updateAgent(
    id: string,
    patch: Partial<Pick<Agent, 'status' | 'focus' | 'currentTaskId' | 'activity' | 'name'>>,
  ): Agent {
    const a = this.getAgent(id);
    if (!a) throw new Error(`Agent ${id} not found`);
    const next = { ...a, ...patch };
    const since = patch.status !== undefined && patch.status !== a.status ? nowIso() : a.statusSince;
    this.db
      .prepare(
        'UPDATE agents SET name=?, status=?, focus=?, current_task_id=?, activity=?, status_since=? WHERE id=?',
      )
      .run(next.name, next.status, next.focus, next.currentTaskId, next.activity, since, id);
    this.changed(a.projectId, id);
    return this.getAgent(id)!;
  }

  deleteAgent(id: string): void {
    this.db.prepare('DELETE FROM agents WHERE id = ?').run(id);
  }

  /* ---------------- milestones ---------------- */

  createMilestone(projectId: string, title: string, position: number): Milestone {
    const id = newId('ms');
    this.db
      .prepare('INSERT INTO milestones (id, project_id, title, position) VALUES (?, ?, ?, ?)')
      .run(id, projectId, title, position);
    return { id, projectId, title, position };
  }

  listMilestones(projectId: string): Milestone[] {
    return (
      this.db
        .prepare('SELECT * FROM milestones WHERE project_id = ? ORDER BY position')
        .all(projectId) as Row[]
    ).map(toMilestone);
  }

  /** Removes a draft plan (milestones + draft tasks) so the planner can regenerate it. */
  clearDraftPlan(projectId: string): void {
    this.tx(() => {
      this.db.prepare(`DELETE FROM tasks WHERE project_id = ? AND status = 'draft'`).run(projectId);
      this.db
        .prepare(
          `DELETE FROM milestones WHERE project_id = ? AND id NOT IN
           (SELECT milestone_id FROM tasks WHERE project_id = ? AND milestone_id IS NOT NULL)`,
        )
        .run(projectId, projectId);
    });
  }

  /* ---------------- tasks ---------------- */

  deleteTask(id: string): void {
    this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  }

  createTask(input: NewTask): Task {
    const id = newId('tsk');
    const now = nowIso();
    const position =
      input.position ??
      (
        this.db
          .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM tasks WHERE project_id = ?')
          .get(input.projectId) as { p: number }
      ).p;
    this.db
      .prepare(
        `INSERT INTO tasks (id, project_id, milestone_id, title, body, acceptance_criteria, depends_on, status,
         timeline, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.milestoneId ?? null,
        input.title,
        input.body ?? '',
        JSON.stringify(input.acceptanceCriteria ?? []),
        JSON.stringify(input.dependsOn ?? []),
        input.status ?? 'draft',
        JSON.stringify([{ stage: 'Planned', at: now, note: 'Planned' }]),
        position,
        now,
        now,
      );
    return this.getTask(id)!;
  }

  getTask(id: string): Task | null {
    const r = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;
    return r ? toTask(r) : null;
  }

  listTasks(projectId: string): Task[] {
    return (
      this.db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY position').all(projectId) as Row[]
    ).map(toTask);
  }

  updateTask(id: string, patch: TaskPatch): Task {
    const t = this.getTask(id);
    if (!t) throw new Error(`Task ${id} not found`);
    const n = { ...t, ...patch };
    if (patch.status && patch.status !== 'review') {
      n.approvedReview = null;
      n.awaitingCiSince = null;
    }
    this.db
      .prepare(
        `UPDATE tasks SET milestone_id=?, issue_number=?, title=?, body=?, acceptance_criteria=?, depends_on=?,
         status=?, resume_status=?, assignee_id=?, branch=?, pr_number=?, pr_url=?, review_rounds=?, notes=?,
         qa_failures=?, approved_review=?, awaiting_ci_since=?, conflict_rounds=?, qa_head=?, updated_at=? WHERE id=?`,
      )
      .run(
        n.milestoneId,
        n.issueNumber,
        n.title,
        n.body,
        JSON.stringify(n.acceptanceCriteria),
        JSON.stringify(n.dependsOn),
        n.status,
        n.resumeStatus,
        n.assigneeId,
        n.branch,
        n.prNumber,
        n.prUrl,
        n.reviewRounds,
        JSON.stringify(n.notes),
        n.qaFailures,
        n.approvedReview ? JSON.stringify(n.approvedReview) : null,
        n.awaitingCiSince,
        n.conflictRounds,
        n.qaHead,
        nowIso(),
        id,
      );
    this.changed(t.projectId, null, id);
    return this.getTask(id)!;
  }

  /** Records progress on the task timeline; a later entry for the same stage replaces the earlier one. */
  addTimeline(id: string, stage: TaskStage, note: string): Task {
    const t = this.getTask(id);
    if (!t) throw new Error(`Task ${id} not found`);
    const timeline = [...t.timeline.filter((e) => e.stage !== stage), { stage, at: nowIso(), note }];
    this.db
      .prepare('UPDATE tasks SET timeline=?, updated_at=? WHERE id=?')
      .run(JSON.stringify(timeline), nowIso(), id);
    this.changed(t.projectId, null, id);
    return this.getTask(id)!;
  }

  /** Clears stages after `stage` (e.g. when a PR goes back to coding). */
  resetTimelineAfter(id: string, stage: TaskStage): Task {
    const order: TaskStage[] = ['Planned', 'Coding', 'QA tests', 'Review', 'Merged'];
    const t = this.getTask(id)!;
    const keep = t.timeline.filter((e) => order.indexOf(e.stage) <= order.indexOf(stage));
    this.db.prepare('UPDATE tasks SET timeline=? WHERE id=?').run(JSON.stringify(keep), id);
    return this.getTask(id)!;
  }

  /* ---------------- decisions ---------------- */

  createDecision(input: Omit<Decision, 'id' | 'status' | 'answer' | 'createdAt' | 'answeredAt'>): Decision {
    const id = newId('dec');
    this.db
      .prepare(
        `INSERT INTO decisions (id, project_id, task_id, agent_id, kind, from_label, ref, title, context, options,
         recommended, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      )
      .run(
        id,
        input.projectId,
        input.taskId,
        input.agentId,
        input.kind,
        input.from,
        input.ref,
        input.title,
        input.context,
        JSON.stringify(input.options),
        input.recommended,
        nowIso(),
      );
    const d = this.getDecision(id)!;
    this.addEvent({
      projectId: d.projectId,
      agentId: d.agentId,
      taskId: d.taskId,
      type: 'decision.created',
      message: `${d.from} asks: ${d.title}`,
    });
    return d;
  }

  getDecision(id: string): Decision | null {
    const r = this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(id) as Row | undefined;
    return r ? toDecision(r) : null;
  }

  listDecisions(filter: { projectId?: string; status?: Decision['status'] } = {}): Decision[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (filter.projectId) {
      where.push('project_id = ?');
      args.push(filter.projectId);
    }
    if (filter.status) {
      where.push('status = ?');
      args.push(filter.status);
    }
    const sql = `SELECT * FROM decisions ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, created_at DESC`;
    return (this.db.prepare(sql).all(...args) as Row[]).map(toDecision);
  }

  answerDecision(id: string, optionIndex: number, note: string): Decision {
    this.db
      .prepare(`UPDATE decisions SET status='answered', answer=?, answered_at=? WHERE id=? AND status='open'`)
      .run(JSON.stringify({ optionIndex, note }), nowIso(), id);
    return this.getDecision(id)!;
  }

  cancelDecision(id: string): void {
    this.db
      .prepare(`UPDATE decisions SET status='cancelled', answered_at=? WHERE id=? AND status='open'`)
      .run(nowIso(), id);
  }

  reopenDecision(id: string): void {
    this.db
      .prepare(
        "UPDATE decisions SET status='open', answer=NULL, answered_at=NULL WHERE id=? AND status='answered'",
      )
      .run(id);
  }

  /* ---------------- runs ---------------- */

  startRun(input: Pick<Run, 'projectId' | 'agentId' | 'taskId' | 'role' | 'provider' | 'model'>): Run {
    const id = newId('run');
    this.db
      .prepare(
        `INSERT INTO runs (id, project_id, agent_id, task_id, role, provider, model, status, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?)`,
      )
      .run(
        id,
        input.projectId,
        input.agentId,
        input.taskId,
        input.role,
        input.provider,
        input.model,
        nowIso(),
      );
    return this.getRun(id)!;
  }

  finishRun(id: string, result: Pick<Run, 'status' | 'inputTokens' | 'outputTokens' | 'summary'>): Run {
    this.db
      .prepare(`UPDATE runs SET status=?, input_tokens=?, output_tokens=?, summary=?, ended_at=? WHERE id=?`)
      .run(
        result.status,
        result.inputTokens,
        result.outputTokens,
        result.summary.slice(0, 4000),
        nowIso(),
        id,
      );
    return this.getRun(id)!;
  }

  getRun(id: string): Run | null {
    const r = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Row | undefined;
    return r ? toRun(r) : null;
  }

  listRuns(projectId: string, limit = 100): Run[] {
    return (
      this.db
        .prepare('SELECT * FROM runs WHERE project_id = ? ORDER BY started_at DESC LIMIT ?')
        .all(projectId, limit) as Row[]
    ).map(toRun);
  }

  /** Marks runs left `running` by a crash/restart as cancelled. */
  cancelStaleRuns(): number {
    return this.db
      .prepare(`UPDATE runs SET status='cancelled', ended_at=? WHERE status='running'`)
      .run(nowIso()).changes;
  }

  /* ---------------- events ---------------- */

  addEvent(input: {
    projectId?: string | null;
    agentId?: string | null;
    taskId?: string | null;
    type: string;
    message: string;
  }): AppEvent {
    const at = nowIso();
    const info = this.db
      .prepare(
        'INSERT INTO events (project_id, agent_id, task_id, type, message, at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        input.projectId ?? null,
        input.agentId ?? null,
        input.taskId ?? null,
        input.type,
        input.message,
        at,
      );
    const event: AppEvent = {
      id: Number(info.lastInsertRowid),
      projectId: input.projectId ?? null,
      agentId: input.agentId ?? null,
      taskId: input.taskId ?? null,
      type: input.type,
      message: input.message,
      at,
    };
    this.bus?.publish(event);
    return event;
  }

  listEvents(projectId: string, limit = 200): AppEvent[] {
    return (
      this.db
        .prepare('SELECT * FROM events WHERE project_id = ? ORDER BY id DESC LIMIT ?')
        .all(projectId, limit) as Row[]
    ).map(toEvent);
  }

  /* ---------------- settings ---------------- */

  getSettings(): AppSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      telegramBotToken: map.telegramBotToken ?? '',
      telegramChatId: map.telegramChatId ?? '',
      appUrl: map.appUrl ?? '',
    };
  }

  putSettings(patch: Partial<AppSettings>): AppSettings {
    const stmt = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    this.tx(() => {
      for (const [k, v] of Object.entries(patch)) if (typeof v === 'string') stmt.run(k, v);
    });
    return this.getSettings();
  }

  /* ---------------- connections ---------------- */

  listConnections(): Connection[] {
    return (this.db.prepare('SELECT * FROM connections ORDER BY created_at').all() as Row[]).map(
      toConnection,
    );
  }

  getConnection(id: string): Connection | null {
    const r = this.db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as Row | undefined;
    return r ? toConnection(r) : null;
  }

  /** The encrypted key; decrypt with Secrets. */
  getConnectionKey(id: string): string {
    const r = this.db.prepare('SELECT api_key_enc FROM connections WHERE id = ?').get(id) as
      { api_key_enc: string } | undefined;
    return r?.api_key_enc ?? '';
  }

  createConnection(input: {
    name: string;
    kind: ConnectionKind;
    baseUrl: string;
    apiKeyEnc: string;
    keyHint: string;
  }): Connection {
    const id = newId('con');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO connections (id, name, kind, base_url, api_key_enc, key_hint, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name, input.kind, input.baseUrl, input.apiKeyEnc, input.keyHint, now, now);
    this.staffEvent(`Connection added: ${input.name}`);
    return this.getConnection(id)!;
  }

  /** `apiKeyEnc` undefined keeps the stored key; '' removes it. */
  updateConnection(
    id: string,
    patch: Partial<{
      name: string;
      kind: ConnectionKind;
      baseUrl: string;
      apiKeyEnc: string;
      keyHint: string;
    }>,
  ): Connection {
    const c = this.getConnection(id);
    if (!c) throw new Error(`Connection ${id} not found`);
    const keyEnc = patch.apiKeyEnc ?? this.getConnectionKey(id);
    const hint = patch.apiKeyEnc !== undefined ? (patch.keyHint ?? '') : c.keyHint;
    this.db
      .prepare(
        'UPDATE connections SET name=?, kind=?, base_url=?, api_key_enc=?, key_hint=?, updated_at=? WHERE id=?',
      )
      .run(
        patch.name ?? c.name,
        patch.kind ?? c.kind,
        patch.baseUrl ?? c.baseUrl,
        keyEnc,
        hint,
        nowIso(),
        id,
      );
    this.staffEvent(`Connection updated: ${patch.name ?? c.name}`);
    return this.getConnection(id)!;
  }

  deleteConnection(id: string): void {
    const c = this.getConnection(id);
    this.db.prepare('DELETE FROM connections WHERE id = ?').run(id);
    if (c) this.staffEvent(`Connection removed: ${c.name}`);
  }

  /* ---------------- staff ---------------- */

  private staffProjectIds(): Map<string, string[]> {
    const rows = this.db
      .prepare('SELECT staff_id, project_id FROM agents WHERE staff_id IS NOT NULL ORDER BY rowid')
      .all() as { staff_id: string; project_id: string }[];
    const map = new Map<string, string[]>();
    for (const r of rows) map.set(r.staff_id, [...(map.get(r.staff_id) ?? []), r.project_id]);
    return map;
  }

  listStaff(): StaffMember[] {
    const projects = this.staffProjectIds();
    return (
      this.db
        .prepare(
          `SELECT * FROM staff ORDER BY
           CASE role WHEN 'planner' THEN 0 WHEN 'developer' THEN 1 WHEN 'qa' THEN 2 ELSE 3 END, created_at`,
        )
        .all() as Row[]
    ).map((r) => toStaff(r, projects.get(r.id as string) ?? []));
  }

  getStaff(id: string): StaffMember | null {
    const r = this.db.prepare('SELECT * FROM staff WHERE id = ?').get(id) as Row | undefined;
    return r ? toStaff(r, this.staffProjectIds().get(id) ?? []) : null;
  }

  createStaff(input: StaffMemberInput): StaffMember {
    const id = newId('stf');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO staff (id, name, role, title, engine, connection_id, model, effort, instructions, github_app_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.role,
        input.title,
        input.engine,
        input.connectionId,
        input.model,
        input.effort ?? null,
        input.instructions,
        input.githubAppId,
        now,
        now,
      );
    this.staffEvent(`New staff member: ${input.name}`);
    return this.getStaff(id)!;
  }

  updateStaff(id: string, input: StaffMemberInput): StaffMember {
    this.db
      .prepare(
        `UPDATE staff SET name=?, role=?, title=?, engine=?, connection_id=?, model=?, effort=?, instructions=?,
         github_app_id=?, updated_at=? WHERE id=?`,
      )
      .run(
        input.name,
        input.role,
        input.title,
        input.engine,
        input.connectionId,
        input.model,
        input.effort ?? null,
        input.instructions,
        input.githubAppId,
        nowIso(),
        id,
      );
    this.syncStaffAgents(id, input);
    this.staffEvent(`Staff member updated: ${input.name}`);
    return this.getStaff(id)!;
  }

  /** Also removes the member from every project (their agent rows cascade). */
  deleteStaff(id: string): void {
    const s = this.getStaff(id);
    this.db.prepare('DELETE FROM staff WHERE id = ?').run(id);
    if (s) this.staffEvent(`Staff member removed: ${s.name}`);
  }

  /* ---------------- GitHub identities ---------------- */

  listGitHubApps(): GitHubApp[] {
    return (this.db.prepare('SELECT * FROM github_apps ORDER BY created_at').all() as Row[]).map(toGitHubApp);
  }

  getGitHubApp(id: string): GitHubApp | null {
    const r = this.db.prepare('SELECT * FROM github_apps WHERE id = ?').get(id) as Row | undefined;
    return r ? toGitHubApp(r) : null;
  }

  /** The encrypted private key; decrypt with Secrets. */
  getGitHubAppKey(id: string): string {
    const r = this.db.prepare('SELECT private_key_enc FROM github_apps WHERE id = ?').get(id) as
      { private_key_enc: string } | undefined;
    return r?.private_key_enc ?? '';
  }

  /** Saving an App ID that is already here replaces its key and details. */
  saveGitHubApp(
    input: Omit<GitHubApp, 'id' | 'createdAt' | 'updatedAt'> & { privateKeyEnc: string },
  ): GitHubApp {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO github_apps (id, app_id, name, slug, url, owner, private_key_enc, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(app_id) DO UPDATE SET name=excluded.name, slug=excluded.slug, url=excluded.url,
           owner=excluded.owner, private_key_enc=excluded.private_key_enc, updated_at=excluded.updated_at`,
      )
      .run(
        newId('gha'),
        input.appId,
        input.name,
        input.slug,
        input.url,
        input.owner,
        input.privateKeyEnc,
        now,
        now,
      );
    this.staffEvent(`GitHub App saved: ${input.name}`);
    return toGitHubApp(this.db.prepare('SELECT * FROM github_apps WHERE app_id = ?').get(input.appId) as Row);
  }

  deleteGitHubApp(id: string): void {
    const app = this.getGitHubApp(id);
    this.db.prepare('DELETE FROM github_apps WHERE id = ?').run(id);
    if (app) this.staffEvent(`GitHub App removed: ${app.name}`);
  }

  /** Remembers an App being created on GitHub. `assignTo` is the agent to connect, as JSON. */
  startGitHubAppFlow(state: string, expiresAt: number, assignTo: string | null): void {
    this.db.prepare('DELETE FROM github_app_flows WHERE expires_at < ?').run(Date.now());
    this.db
      .prepare('INSERT INTO github_app_flows (state, assign_to, expires_at) VALUES (?, ?, ?)')
      .run(state, assignTo, expiresAt);
  }

  /** Each flow can be finished once; null when it is unknown, used or expired. */
  takeGitHubAppFlow(state: string): { assignTo: string | null } | null {
    const r = this.db.prepare('DELETE FROM github_app_flows WHERE state = ? RETURNING *').get(state) as
      Row | undefined;
    return r && (r.expires_at as number) >= Date.now() ? { assignTo: r.assign_to as string | null } : null;
  }

  setStaffGitHubApp(staffId: string, githubAppId: string | null): void {
    this.db
      .prepare('UPDATE staff SET github_app_id = ?, updated_at = ? WHERE id = ?')
      .run(githubAppId, nowIso(), staffId);
    this.staffEvent('GitHub identity changed');
  }

  setDefaultAgentGitHubApp(role: AgentRole, name: string, githubAppId: string | null): void {
    if (githubAppId)
      this.db
        .prepare('INSERT OR REPLACE INTO default_agents (role, name, github_app_id) VALUES (?, ?, ?)')
        .run(role, name, githubAppId);
    else this.db.prepare('DELETE FROM default_agents WHERE role = ? AND name = ?').run(role, name);
    this.staffEvent(`GitHub identity changed: ${name}`);
  }

  listDefaultAgentApps(): { role: AgentRole; name: string; githubAppId: string }[] {
    return (this.db.prepare('SELECT * FROM default_agents').all() as Row[]).map((r) => ({
      role: r.role as AgentRole,
      name: r.name as string,
      githubAppId: r.github_app_id as string,
    }));
  }

  /** The App an agent acts as on GitHub, through its Staff profile or its default-agent entry. */
  githubAppFor(agent: Pick<Agent, 'role' | 'name' | 'staffId'>): GitHubApp | null {
    const id = agent.staffId
      ? this.getStaff(agent.staffId)?.githubAppId
      : this.listDefaultAgentApps().find((d) => d.role === agent.role && d.name === agent.name)?.githubAppId;
    return id ? this.getGitHubApp(id) : null;
  }

  /** App-wide event so open pages refresh their Staff and team views. */
  private staffEvent(message: string) {
    this.addEvent({ type: 'staff.updated', message });
  }

  /* ---------------- stats ---------------- */

  projectStats(projectId: string, now: Date = new Date()): ProjectStats {
    const tasks = this.listTasks(projectId).filter((t) => t.status !== 'cancelled' && t.status !== 'draft');
    const agents = this.listAgents(projectId);
    const week = startOfWeek(now).toISOString();
    const decisionsOpen = (
      this.db
        .prepare(`SELECT COUNT(*) AS c FROM decisions WHERE project_id = ? AND status = 'open'`)
        .get(projectId) as { c: number }
    ).c;
    const shippedThisWeek = tasks.filter(
      (t) => t.status === 'done' && t.timeline.some((e) => e.stage === 'Merged' && e.at >= week),
    ).length;

    const milestones = this.listMilestones(projectId);
    let currentMilestone: ProjectStats['currentMilestone'] = null;
    for (const m of milestones) {
      const mt = tasks.filter((t) => t.milestoneId === m.id);
      if (mt.length === 0) continue;
      const done = mt.filter((t) => t.status === 'done').length;
      currentMilestone = {
        title: m.title,
        position: m.position + 1,
        total: milestones.length,
        percent: Math.round((done / mt.length) * 100),
      };
      if (done < mt.length) break;
    }

    return {
      agentsWorking: agents.filter((a) => a.status === 'working').length,
      decisionsOpen,
      tasksTotal: tasks.length,
      tasksDone: tasks.filter((t) => t.status === 'done').length,
      shippedThisWeek,
      currentMilestone,
    };
  }
}
