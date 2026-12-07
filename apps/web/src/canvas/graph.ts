import {
  ago,
  isLocalRepo,
  repoName,
  shortAge,
  taskTone,
  TASK_STATUS_TEXT,
  type Agent,
  type AppEvent,
  type ProjectDetail,
  type Task,
  type Tone,
} from '@control-room/shared';
import { plural } from '../lib/format';

export type Glyph =
  'brief' | 'robot' | 'code' | 'flask' | 'review' | 'merge' | 'flag' | 'person' | 'spark' | 'github';
export type Shape = 'trigger' | 'agent' | 'step' | 'person' | 'sub' | 'task' | 'task-group';
export type Badge =
  | { kind: 'spinner' }
  | { kind: 'check' }
  | { kind: 'alert' }
  | { kind: 'error' }
  | { kind: 'count'; n: number; tone: Tone };

export type CanvasNode = {
  id: string;
  shape: Shape;
  x: number;
  y: number;
  glyph: Glyph;
  /** Accessible name / title inside wide nodes. */
  title: string;
  /** Second line inside wide nodes, or under the label for others. */
  subtitle: string;
  /** Caption above sub nodes ("Model", "Tools"). */
  caption?: string;
  tone: Tone;
  badge: Badge | null;
  height?: number;
  width?: number;
  taskCount?: number;
  expanded?: boolean;
  meta?: string;
};

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  label?: string;
  variant: 'flow' | 'attention' | 'sub' | 'task';
  description: string;
}

export interface PanelInfo {
  kind: string;
  name: string;
  status: string;
  tone: Tone;
  now: string;
  owns: string;
  recent: string[];
  action: { label: string; to: string } | null;
}

export interface Graph {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  panels: Record<string, PanelInfo>;
  expansion?: { total: number; page: number; pages: number; start: number; end: number };
}

const CY = 260;
const DEV_SPACING = 144;

/** QA/review own their stage queue, while developers retain their assigned work. */
export function agentTasks(agent: Agent, tasks: Task[]): Task[] {
  return tasks
    .filter((task) => {
      if (task.status === 'cancelled') return false;
      if (task.id === agent.currentTaskId) return true;
      if (agent.role === 'planner') return true;
      if (agent.role === 'developer') return task.assigneeId === agent.id;
      const stage = task.status === 'waiting' ? task.resumeStatus : task.status;
      return stage === (agent.role === 'qa' ? 'qa' : 'review');
    })
    .sort((a, b) => {
      const rank = (task: Task) => (task.id === agent.currentTaskId ? 0 : task.status === 'done' ? 2 : 1);
      return rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
    });
}

const ref = (t: Task) => (t.prNumber ? `PR #${t.prNumber}` : t.issueNumber ? `#${t.issueNumber}` : t.title);

function agentBadge(a: Agent): Badge | null {
  switch (a.status) {
    case 'working':
      return { kind: 'spinner' };
    case 'waiting':
      return { kind: 'alert' };
    case 'error':
      return { kind: 'error' };
    default:
      return null;
  }
}

function agentTone(a: Agent): Tone {
  return a.status === 'working'
    ? 'working'
    : a.status === 'waiting' || a.status === 'error'
      ? 'attention'
      : 'idle';
}

function agentStatus(a: Agent): string {
  const since = shortAge(a.statusSince);
  switch (a.status) {
    case 'working':
      return `Working · ${since}`;
    case 'waiting':
      return `Waiting on you · ${since}`;
    case 'error':
      return `Error · ${since}`;
    default:
      return 'Idle';
  }
}

export function buildGraph(
  detail: ProjectDetail,
  base: string,
  expandedAgentId: string | null = null,
  options: { page?: number; compact?: boolean } = {},
): Graph {
  const { project, agents, tasks, decisions, events, stats } = detail;
  const local = isLocalRepo(project.repo);
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  const panels: Record<string, PanelInfo> = {};
  let expansion: Graph['expansion'];
  const recent = (filter: (e: AppEvent) => boolean, n = 4) =>
    events
      .filter(filter)
      .slice(0, n)
      .map((e) => e.message);
  const openDecisions = decisions.filter((d) => d.status === 'open');
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const live = tasks.filter((t) => t.status !== 'draft' && t.status !== 'cancelled');
  const inQa = live.filter((t) => t.status === 'qa');
  const inReview = live.filter((t) => t.status === 'review');
  const queued = live.filter((t) => t.status === 'ready');
  const drafts = tasks.filter((t) => t.status === 'draft');

  /* ----- brief (trigger) ----- */
  const briefBadge: Badge | null =
    project.status === 'planning'
      ? { kind: 'spinner' }
      : project.status === 'plan_review' || project.status === 'draft'
        ? { kind: 'alert' }
        : { kind: 'check' };
  nodes.push({
    id: 'brief',
    shape: 'trigger',
    x: 40,
    y: CY - 40,
    glyph: 'brief',
    title: 'Project brief',
    subtitle: `updated ${ago(project.briefUpdatedAt)}`,
    tone: 'idle',
    badge: briefBadge,
  });
  const briefStatus: Record<typeof project.status, string> = {
    draft: 'No plan yet',
    planning: 'Planner is writing the plan',
    plan_review: `Plan waiting for your approval · ${plural(drafts.length, 'task')}`,
    active: 'Plan approved',
    done: 'Project done',
  };
  panels.brief = {
    kind: 'Trigger',
    name: 'Project brief',
    status: briefStatus[project.status],
    tone: project.status === 'plan_review' || project.status === 'draft' ? 'attention' : 'idle',
    now: project.brief,
    owns: 'The goal and the rules every agent follows.',
    recent: recent((e) => e.type.startsWith('project.') || e.type.startsWith('plan.')),
    action: { label: 'Edit brief & rules', to: `${base}/settings` },
  };

  /* ----- planner + sub nodes ----- */
  const planner = agents.find((a) => a.role === 'planner');
  const devs = agents.filter((a) => a.role === 'developer');
  const qa = agents.find((a) => a.role === 'qa');
  const reviewer = agents.find((a) => a.role === 'reviewer');

  if (planner) {
    nodes.push({
      id: planner.id,
      shape: 'agent',
      x: 180,
      y: CY - 40,
      glyph: 'brief',
      title: 'Planner',
      subtitle: `${planner.name} · ${planner.status === 'working' ? 'planning' : planner.status}`,
      tone: planner.status === 'working' ? 'working' : 'idle',
      badge:
        planner.status === 'working'
          ? { kind: 'spinner' }
          : project.status === 'active'
            ? { kind: 'check' }
            : agentBadge(planner),
    });
    panels[planner.id] = {
      kind: 'Planner agent',
      name: planner.name,
      status: agentStatus(planner),
      tone: agentTone(planner),
      now: planner.activity || 'Waiting. Plans the next tasks when the brief changes or you add work.',
      owns: 'Milestones, the task list and who works on what.',
      recent: recent((e) => e.agentId === planner.id),
      action: { label: 'Open tasks', to: `${base}/tasks` },
    };
    edges.push({
      id: 'brief-planner',
      source: 'brief',
      target: planner.id,
      variant: 'flow',
      description: 'From Project brief to Planner',
    });

    const provider = project.settings.providers.developer;
    nodes.push({
      id: 'model',
      shape: 'sub',
      x: 206,
      y: CY + 140,
      glyph: 'spark',
      title: 'Model',
      subtitle:
        provider.model ||
        (provider.provider === 'claude' ? 'Claude' : provider.provider === 'codex' ? 'Codex' : 'Mock'),
      caption: 'Model',
      tone: 'idle',
      badge: null,
    });
    nodes.push({
      id: 'github',
      shape: 'sub',
      x: 302,
      y: CY + 140,
      glyph: 'github',
      title: local ? 'Local repo' : 'GitHub',
      subtitle: local ? repoName(project.repo) : 'GitHub',
      caption: 'Tools',
      tone: 'idle',
      badge: null,
    });
    const roles = Object.entries(project.settings.providers)
      .map(([role, c]) => `${role}: ${c.provider}${c.model ? ` (${c.model})` : ''}`)
      .join(' · ');
    panels.model = {
      kind: 'Model',
      name: 'Models',
      status: 'Used by the agents',
      tone: 'idle',
      now: roles,
      owns: 'Each role can use a different provider and model.',
      recent: [],
      action: { label: 'Change models', to: `${base}/settings` },
    };
    panels.github = {
      kind: 'Tool',
      name: local ? 'Local repo' : 'GitHub',
      status: project.repo,
      tone: 'idle',
      now: local
        ? `Local folder ${project.repo} · task branches are pushed here and squash-merged into ${project.baseBranch}.`
        : `github.com/${project.repo} · issues, labels, branches, PRs and checks.`,
      owns: local
        ? 'Tasks and pull requests are tracked by Control Room; merges need a clean working tree on the base branch.'
        : 'Every task is an issue; every change is a pull request.',
      recent: [],
      action: { label: 'Repository settings', to: `${base}/settings` },
    };
    edges.push(
      {
        id: 'planner-model',
        source: planner.id,
        target: 'model',
        sourceHandle: 'bottom',
        targetHandle: 'top',
        variant: 'sub',
        description: 'Planner uses model',
      },
      {
        id: 'planner-github',
        source: planner.id,
        target: 'github',
        sourceHandle: 'bottom',
        targetHandle: 'top',
        variant: 'sub',
        description: 'Planner uses GitHub',
      },
    );
  }

  /* ----- developers ----- */
  devs.forEach((d, i) => {
    const task = d.currentTaskId ? taskById.get(d.currentTaskId) : undefined;
    const y = CY - 36 + (i - (devs.length - 1) / 2) * DEV_SPACING;
    nodes.push({
      id: d.id,
      shape: 'agent',
      x: 470,
      y,
      glyph: 'code',
      title: d.name,
      subtitle: [d.focus.split(',')[0] || 'Developer', task ? ref(task) : d.status === 'idle' ? 'free' : '']
        .filter(Boolean)
        .join(' · '),
      tone: agentTone(d),
      badge: agentBadge(d),
    });
    const mine = live.filter((t) => t.assigneeId === d.id && t.status !== 'done');
    panels[d.id] = {
      kind: 'Developer agent',
      name: d.name,
      status: agentStatus(d),
      tone: agentTone(d),
      now: d.activity || (task ? `${ref(task)} ${task.title}` : 'Free. Picks up the next ready task.'),
      owns: d.focus || (mine.length ? mine.map((t) => t.title).join(', ') : '—'),
      recent: recent((e) => e.agentId === d.id),
      action:
        d.status === 'waiting'
          ? { label: `Answer ${d.name}`, to: `${base}/decisions` }
          : task
            ? { label: `Open ${ref(task)}`, to: `${base}/tasks?task=${task.id}` }
            : { label: 'Open tasks', to: `${base}/tasks` },
    };
    if (planner) {
      edges.push({
        id: `planner-${d.id}`,
        source: planner.id,
        target: d.id,
        variant: 'flow',
        description: `From Planner to ${d.name}`,
        label:
          i === Math.floor((devs.length - 1) / 2) && queued.length
            ? plural(queued.length, 'task')
            : undefined,
      });
    }
    if (qa) {
      edges.push({
        id: `${d.id}-qa`,
        source: d.id,
        target: qa.id,
        variant: 'flow',
        description: `From ${d.name} to QA`,
        label:
          i === Math.floor((devs.length - 1) / 2) && inQa.length + inReview.length
            ? plural(inQa.length + inReview.length, 'PR')
            : undefined,
      });
    }
  });

  /* ----- QA, Review ----- */
  const stepNode = (
    id: string,
    x: number,
    glyph: Glyph,
    title: string,
    subtitle: string,
    tone: Tone,
    badge: Badge | null,
  ): CanvasNode => ({ id, shape: 'step', x, y: CY - 44, glyph, title, subtitle, tone, badge });

  if (qa) {
    const cur = qa.currentTaskId ? taskById.get(qa.currentTaskId) : undefined;
    nodes.push(
      stepNode(
        qa.id,
        800,
        'flask',
        `QA · ${qa.name}`,
        cur && qa.status === 'working'
          ? `testing ${ref(cur)}`
          : inQa.length
            ? `${inQa.length} waiting`
            : 'idle',
        inQa.length || qa.status === 'working' ? 'review' : 'idle',
        qa.status === 'error'
          ? { kind: 'error' }
          : inQa.length
            ? { kind: 'count', n: inQa.length, tone: 'review' }
            : qa.status === 'working'
              ? { kind: 'spinner' }
              : null,
      ),
    );
    panels[qa.id] = {
      kind: 'QA agent',
      name: qa.name,
      status: qa.status === 'working' && cur ? `Testing ${ref(cur)}` : agentStatus(qa),
      tone: qa.status === 'working' ? 'review' : agentTone(qa),
      now:
        qa.activity ||
        (project.settings.testCommand
          ? `Runs \`${project.settings.testCommand}\` on every PR and checks the acceptance criteria.`
          : 'Checks every PR against its acceptance criteria.'),
      owns: inQa.length ? `Queue: ${inQa.map(ref).join(', ')}` : 'Testing every PR before review.',
      recent: recent((e) => e.agentId === qa.id),
      action: cur
        ? { label: `Open ${ref(cur)}`, to: `${base}/tasks?task=${cur.id}` }
        : { label: 'Open tasks', to: `${base}/tasks?filter=qa` },
    };
  }
  if (reviewer) {
    const cur = reviewer.currentTaskId ? taskById.get(reviewer.currentTaskId) : undefined;
    nodes.push(
      stepNode(
        reviewer.id,
        1080,
        'review',
        `Review · ${reviewer.name}`,
        cur && reviewer.status === 'working'
          ? `reviewing ${ref(cur)}`
          : inReview.length
            ? `${inReview.length} waiting`
            : 'idle',
        inReview.length || reviewer.status === 'working' ? 'review' : 'idle',
        reviewer.status === 'error'
          ? { kind: 'error' }
          : inReview.length
            ? { kind: 'count', n: inReview.length, tone: 'review' }
            : reviewer.status === 'working'
              ? { kind: 'spinner' }
              : null,
      ),
    );
    panels[reviewer.id] = {
      kind: 'Reviewer agent',
      name: reviewer.name,
      status: reviewer.status === 'working' && cur ? `Reviewing ${ref(cur)}` : agentStatus(reviewer),
      tone: reviewer.status === 'working' ? 'review' : agentTone(reviewer),
      now: reviewer.activity || 'Reviews every PR against the checklist in AGENTS.md.',
      owns: 'Code review on every PR.',
      recent: recent((e) => e.agentId === reviewer.id),
      action: cur
        ? { label: `Open ${ref(cur)}`, to: `${base}/tasks?task=${cur.id}` }
        : { label: 'Open tasks', to: `${base}/tasks?filter=review` },
    };
    if (qa)
      edges.push({
        id: 'qa-review',
        source: qa.id,
        target: reviewer.id,
        variant: 'flow',
        description: 'From QA to Review',
      });
  }

  /* ----- merge gate, shipped, you ----- */
  const held = openDecisions.filter((d) => d.kind === 'merge');
  nodes.push(
    stepNode(
      'merge',
      1360,
      'merge',
      'Merge gate',
      held.length
        ? `${held.map((d) => d.ref).join(', ')} held`
        : project.settings.mergeRules.autoMerge
          ? 'auto-merge on'
          : 'you merge',
      held.length ? 'attention' : 'idle',
      held.length ? { kind: 'alert' } : null,
    ),
  );
  const r = project.settings.mergeRules;
  const holds = [
    r.askBeforeEveryMerge && 'every PR',
    r.holdOnBuildConfig && 'build/CI config changes',
    r.holdOnNewDependency && 'new dependencies',
    r.holdOnInterfaceChange && 'module interface changes',
    `${r.maxReviewRounds}+ review rounds`,
  ].filter(Boolean);
  panels.merge = {
    kind: 'Merge gate',
    name: 'Merge rules',
    status: held.length ? `${plural(held.length, 'PR')} held for you` : 'Nothing held',
    tone: held.length ? 'attention' : 'idle',
    now: held.length ? held.map((d) => `${d.ref}: ${d.context}`).join(' ') : 'Waiting for approved PRs.',
    owns: `${r.autoMerge && !r.askBeforeEveryMerge ? 'Auto-merges when tests pass and review approves.' : 'You merge every PR.'} Holds for you: ${holds.join(', ')}.`,
    recent: recent((e) => e.type.startsWith('merge.')),
    action: held.length
      ? { label: `Review ${held[0]!.ref}`, to: `${base}/decisions?d=${held[0]!.id}` }
      : null,
  };
  if (reviewer)
    edges.push({
      id: 'review-merge',
      source: reviewer.id,
      target: 'merge',
      variant: 'flow',
      description: 'From Review to Merge gate',
    });

  nodes.push(
    stepNode(
      'shipped',
      1600,
      'flag',
      'Shipped',
      `${stats.shippedThisWeek} this week`,
      'done',
      stats.tasksDone ? { kind: 'check' } : null,
    ),
  );
  const merged = live.filter((t) => t.status === 'done');
  panels.shipped = {
    kind: 'Output',
    name: `Shipped to ${project.baseBranch}`,
    status: `${stats.shippedThisWeek} merged this week`,
    tone: 'done',
    now: merged.length
      ? `Latest: ${merged.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!.title}`
      : 'Nothing merged yet.',
    owns: `The ${project.baseBranch} branch of ${project.repo}.`,
    recent: recent((e) => e.type === 'task.merged' || e.type === 'merge.auto'),
    action: { label: 'See merged work', to: `${base}/tasks?filter=done` },
  };
  edges.push({
    id: 'merge-shipped',
    source: 'merge',
    target: 'shipped',
    variant: 'flow',
    label: 'auto',
    description: 'From Merge gate to Shipped, when it can auto-merge',
  });

  nodes.push({
    id: 'you',
    shape: 'person',
    x: 1600,
    y: CY + 140,
    glyph: 'person',
    title: 'You',
    subtitle: plural(openDecisions.length, 'decision'),
    tone: openDecisions.length ? 'attention' : 'idle',
    badge: openDecisions.length ? { kind: 'count', n: openDecisions.length, tone: 'attention' } : null,
  });
  const oldest = openDecisions.at(-1);
  panels.you = {
    kind: 'Human',
    name: 'You',
    status: openDecisions.length ? `${plural(openDecisions.length, 'decision')} waiting` : 'Nothing waiting',
    tone: openDecisions.length ? 'attention' : 'idle',
    now: openDecisions.length
      ? openDecisions.map((d) => `${d.from}: ${d.title}`).join(' · ')
      : 'The agents will ask when your rules say a decision needs you.',
    owns: 'Decisions, approvals, play-tests.',
    recent: oldest ? [`Oldest waiting: ${shortAge(oldest.createdAt)}`] : [],
    action: { label: 'Open decisions', to: `${base}/decisions` },
  };
  edges.push({
    id: 'merge-you',
    source: 'merge',
    target: 'you',
    variant: 'attention',
    label: 'you',
    description: 'From Merge gate to You, when your approval is needed',
  });

  for (const agent of agents) {
    const node = nodes.find((node) => node.id === agent.id);
    if (!node) continue;
    node.shape = 'agent';
    node.y = agent.role === 'developer' ? node.y - 8 : CY - 44;
    node.taskCount = agentTasks(agent, tasks).length;
    node.expanded = agent.id === expandedAgentId;
  }

  const expanded = agents.find((agent) => agent.id === expandedAgentId);
  const owner = nodes.find((node) => node.id === expandedAgentId);
  if (expanded && owner) {
    const related = agentTasks(expanded, tasks);
    const columns = options.compact ? 1 : 2;
    const pageSize = options.compact ? 2 : 6;
    const pages = Math.max(1, Math.ceil(related.length / pageSize));
    const page = Math.max(0, Math.min(options.page ?? 0, pages - 1));
    const visible = related.slice(page * pageSize, (page + 1) * pageSize);
    expansion = {
      total: related.length,
      page,
      pages,
      start: page * pageSize + (related.length ? 1 : 0),
      end: page * pageSize + visible.length,
    };
    const groupId = `tasks:${expanded.id}`;
    const x = owner.x + 280;
    // Keep task cards and their connecting trunk clear of every workflow node and label.
    const y = Math.max(...nodes.map((node) => node.y + 160)) + 48;
    nodes.push({
      id: groupId,
      shape: 'task-group',
      x,
      y,
      glyph: owner.glyph,
      title: `${expanded.name}’s tasks`,
      subtitle: related.length
        ? `${expansion.start}–${expansion.end} of ${related.length} tasks${options.compact ? '' : ' · current work first'}`
        : 'No related tasks yet. New work will appear here.',
      tone: owner.tone,
      badge: null,
      taskCount: related.length,
      width: columns * 244 + 20,
      height: 92 + Math.max(1, Math.ceil(visible.length / columns)) * 116,
    });
    edges.push({
      id: `expand:${expanded.id}`,
      source: owner.id,
      target: groupId,
      targetHandle: 'tasks',
      variant: 'task',
      description: `${expanded.name}’s related tasks`,
    });
    visible.forEach((task, index) => {
      const id = `task:${task.id}`;
      const status = task.status === 'waiting' ? task.resumeStatus : task.status;
      const glyph: Glyph =
        status === 'qa'
          ? 'flask'
          : status === 'review'
            ? 'review'
            : status === 'done'
              ? 'flag'
              : status === 'coding'
                ? 'code'
                : 'brief';
      nodes.push({
        id,
        shape: 'task',
        x: x + 20 + (index % columns) * 244,
        y: y + 84 + Math.floor(index / columns) * 116,
        glyph,
        title: task.title,
        subtitle: TASK_STATUS_TEXT[task.status],
        meta: [
          task.issueNumber ? `#${task.issueNumber}` : 'Task',
          task.prNumber ? `PR #${task.prNumber}` : '',
          task.id === expanded.currentTaskId ? 'Current' : '',
        ]
          .filter(Boolean)
          .join(' · '),
        tone: taskTone(task.status),
        badge: null,
      });
      panels[id] = {
        kind: 'Task',
        name: task.title,
        status: TASK_STATUS_TEXT[task.status],
        tone: taskTone(task.status),
        now: task.body || task.title,
        owns: task.acceptanceCriteria.length
          ? task.acceptanceCriteria.join(' · ')
          : 'No acceptance criteria added yet.',
        recent: task.timeline
          .slice(-4)
          .reverse()
          .map((entry) => `${entry.stage}: ${entry.note}`),
        action: { label: 'Open task', to: `${base}/tasks?task=${encodeURIComponent(task.id)}` },
      };
    });
  }

  return { nodes, edges, panels, expansion };
}
