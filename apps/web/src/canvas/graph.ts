import {
  ago,
  describeLimit,
  isLocalRepo,
  repoName,
  shortAge,
  type Agent,
  type AppEvent,
  type ProjectDetail,
  type ProviderId,
  type Task,
  type Tone,
  type UsageLimit,
} from '@control-room/shared';
import { plural } from '../lib/format';

const PROVIDER_NAME: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  api: 'API model',
  mock: 'Mock',
};

export type Glyph = 'brief' | 'robot' | 'flask' | 'review' | 'merge' | 'flag' | 'person' | 'spark' | 'github';
export type Shape = 'trigger' | 'agent' | 'step' | 'person' | 'sub';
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
};

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  label?: string;
  variant: 'flow' | 'attention' | 'sub';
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
}

const CY = 260;
const DEV_SPACING = 140;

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

function agentStatus(a: Agent, limit?: UsageLimit): string {
  const since = shortAge(a.statusSince);
  switch (a.status) {
    case 'working':
      return `Working · ${since}`;
    case 'waiting':
      return `Waiting on you · ${since}`;
    case 'error':
      return `Error · ${since}`;
    default:
      return limit ? 'Paused · usage limit' : 'Idle';
  }
}

export function buildGraph(detail: ProjectDetail, base: string): Graph {
  const { project, agents, tasks, decisions, events, stats } = detail;
  const local = isLocalRepo(project.repo);
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  const panels: Record<string, PanelInfo> = {};
  const recent = (filter: (e: AppEvent) => boolean, n = 4) =>
    events
      .filter(filter)
      .slice(0, n)
      .map((e) => e.message);
  const limitOf = (a: Agent) => detail.limits?.find((l) => l.agentIds.includes(a.id));
  const openDecisions = decisions.filter((d) => d.status === 'open');
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const live = tasks.filter((t) => t.status !== 'draft' && t.status !== 'cancelled');
  const inQa = live.filter((t) => t.status === 'qa');
  const inReview = live.filter((t) => t.status === 'review');
  const queued = live.filter((t) => t.status === 'ready');
  const drafts = tasks.filter((t) => t.status === 'draft');
  const plannerWaiting = project.status === 'plan_waiting';
  const discussing = project.status === 'discussion' || project.status === 'discussing';
  const publishing = project.status === 'publishing';
  const plannerQuestion = recent((e) => e.type === 'plan.question', 1)[0];
  const waitingCount = openDecisions.length + Number(plannerWaiting);

  /* ----- brief (trigger) ----- */
  const briefBadge: Badge | null =
    project.status === 'planning' || project.status === 'discussing' || publishing
      ? { kind: 'spinner' }
      : project.status === 'plan_review' || project.status === 'draft' || plannerWaiting || discussing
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
    discussion: 'Discuss the approach before starting a plan',
    discussing: 'Planner is exploring ideas and options',
    planning: 'Planner is writing the plan',
    publishing: 'Publishing approved tasks',
    plan_waiting: 'The planner needs your answer before continuing',
    plan_review: `Plan waiting for your approval · ${plural(drafts.length, 'task')}`,
    active: 'Plan approved',
    done: 'Project done',
  };
  panels.brief = {
    kind: 'Trigger',
    name: 'Project brief',
    status: briefStatus[project.status],
    tone:
      project.status === 'plan_review' || project.status === 'draft' || plannerWaiting ? 'attention' : 'idle',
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
    const working =
      project.status === 'planning' || project.status === 'discussing' || planner.status === 'working';
    nodes.push({
      id: planner.id,
      shape: 'agent',
      x: 180,
      y: CY - 40,
      glyph: 'robot',
      title: 'Planner',
      subtitle: `${planner.name} · ${publishing ? 'publishing tasks' : plannerWaiting ? 'needs your answer' : discussing ? (working ? 'exploring ideas' : 'discussion') : working ? 'planning' : project.status === 'plan_review' ? 'plan ready' : planner.status}`,
      tone: plannerWaiting ? 'attention' : working ? 'working' : agentTone(planner),
      badge: working
        ? { kind: 'spinner' }
        : plannerWaiting
          ? { kind: 'alert' }
          : project.status === 'active' || project.status === 'done' || project.status === 'plan_review'
            ? { kind: 'check' }
            : agentBadge(planner),
    });
    panels[planner.id] = {
      kind: 'Planner agent',
      name: planner.name,
      status: publishing
        ? 'Publishing approved tasks'
        : plannerWaiting
          ? 'Waiting for your answer'
          : discussing
            ? 'Discussing the approach'
            : working
              ? 'Planning'
              : agentStatus(planner),
      tone: plannerWaiting ? 'attention' : working ? 'working' : agentTone(planner),
      now: publishing
        ? 'Publishing tasks before agents begin work.'
        : plannerWaiting
          ? plannerQuestion || 'Open the conversation to answer the planner.'
          : planner.activity || 'Open the conversation to discuss the project and plan.',
      owns: 'Milestones, the task list and who works on what.',
      recent: recent((e) => e.agentId === planner.id),
      action: {
        label: plannerWaiting ? 'Answer planner' : 'Open conversation',
        to: discussing ? `/new?project=${project.id}` : `${base}/canvas?planner=1`,
      },
    };
    edges.push({
      id: 'brief-planner',
      source: 'brief',
      target: planner.id,
      variant: 'flow',
      description: 'From Project brief to Planner',
    });
    if (plannerWaiting) {
      edges.push({
        id: 'planner-you',
        source: planner.id,
        target: 'you',
        variant: 'attention',
        label: 'answer needed',
        description: 'The planner is waiting for your answer before continuing',
      });
    }

    const staffById = new Map((detail.staff ?? []).map((m) => [m.id, m]));
    const staffDev = agents.find((a) => a.role === 'developer' && a.staffId && staffById.has(a.staffId));
    const devMember = staffDev ? staffById.get(staffDev.staffId!) : undefined;
    const provider = devMember
      ? { provider: devMember.engine, model: devMember.model }
      : project.settings.providers.developer;
    nodes.push({
      id: 'model',
      shape: 'sub',
      x: 207,
      y: CY + 140,
      glyph: 'spark',
      title: 'Model',
      subtitle: provider.model || PROVIDER_NAME[provider.provider],
      caption: 'Model',
      tone: 'idle',
      badge: null,
    });
    nodes.push({
      id: 'github',
      shape: 'sub',
      x: 287,
      y: CY + 140,
      glyph: 'github',
      title: local ? 'Local repo' : 'GitHub',
      subtitle: local ? repoName(project.repo) : 'GitHub',
      caption: 'Tools',
      tone: 'idle',
      badge: null,
    });
    const staffedRoles = new Set(agents.filter((a) => a.staffId).map((a) => a.role));
    const roles = [
      ...Object.entries(project.settings.providers)
        .filter(([role]) => !staffedRoles.has(role as Agent['role']))
        .map(([role, c]) => `${role}: ${c.provider}${c.model ? ` (${c.model})` : ''}`),
      ...agents.flatMap((a) => {
        const m = a.staffId ? staffById.get(a.staffId) : undefined;
        return m ? [`${m.name} (${m.role}): ${m.engine}${m.model ? ` (${m.model})` : ''}`] : [];
      }),
    ].join(' · ');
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
    const limit = limitOf(d);
    const task = d.currentTaskId ? taskById.get(d.currentTaskId) : undefined;
    const y = CY - 36 + (i - (devs.length - 1) / 2) * DEV_SPACING;
    nodes.push({
      id: d.id,
      shape: 'agent',
      x: 470,
      y,
      glyph: 'robot',
      title: d.name,
      subtitle: [
        d.focus.split(',')[0] || 'Developer',
        task ? ref(task) : d.status === 'idle' ? (limit ? 'paused' : 'free') : '',
      ]
        .filter(Boolean)
        .join(' · '),
      tone: agentTone(d),
      badge: agentBadge(d),
    });
    const mine = live.filter((t) => t.assigneeId === d.id && t.status !== 'done');
    panels[d.id] = {
      kind: 'Developer agent',
      name: d.name,
      status: agentStatus(d, limit),
      tone: agentTone(d),
      now:
        d.activity ||
        (limit
          ? describeLimit(limit)
          : task
            ? `${ref(task)} ${task.title}`
            : 'Free. Picks up the next ready task.'),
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
    const limit = limitOf(qa);
    nodes.push(
      stepNode(
        qa.id,
        760,
        'flask',
        `QA · ${qa.name}`,
        cur && qa.status === 'working'
          ? `testing ${ref(cur)}`
          : limit
            ? 'paused'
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
      status: qa.status === 'working' && cur ? `Testing ${ref(cur)}` : agentStatus(qa, limit),
      tone: qa.status === 'working' ? 'review' : agentTone(qa),
      now:
        qa.activity ||
        (limit && describeLimit(limit)) ||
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
    const limit = limitOf(reviewer);
    nodes.push(
      stepNode(
        reviewer.id,
        910,
        'review',
        `Review · ${reviewer.name}`,
        cur && reviewer.status === 'working'
          ? `reviewing ${ref(cur)}`
          : limit
            ? 'paused'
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
      status: reviewer.status === 'working' && cur ? `Reviewing ${ref(cur)}` : agentStatus(reviewer, limit),
      tone: reviewer.status === 'working' ? 'review' : agentTone(reviewer),
      now:
        reviewer.activity ||
        (limit && describeLimit(limit)) ||
        'Reviews every PR against the checklist in AGENTS.md.',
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
      1060,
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
      1210,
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
    x: 1210,
    y: CY + 140,
    glyph: 'person',
    title: 'You',
    subtitle: plural(waitingCount, 'decision'),
    tone: waitingCount ? 'attention' : 'idle',
    badge: waitingCount ? { kind: 'count', n: waitingCount, tone: 'attention' } : null,
  });
  const oldest = openDecisions.at(-1);
  panels.you = {
    kind: 'Human',
    name: 'You',
    status: waitingCount ? `${plural(waitingCount, 'decision')} waiting` : 'Nothing waiting',
    tone: waitingCount ? 'attention' : 'idle',
    now: plannerWaiting
      ? plannerQuestion || 'The planner needs your answer before finishing the plan.'
      : openDecisions.length
        ? openDecisions.map((d) => `${d.from}: ${d.title}`).join(' · ')
        : 'The agents will ask when your rules say a decision needs you.',
    owns: 'Decisions, approvals, play-tests.',
    recent: oldest ? [`Oldest waiting: ${shortAge(oldest.createdAt)}`] : [],
    action: plannerWaiting
      ? { label: 'Answer planner', to: `${base}/canvas?planner=1` }
      : { label: 'Open decisions', to: `${base}/decisions` },
  };
  edges.push({
    id: 'merge-you',
    source: 'merge',
    target: 'you',
    variant: 'attention',
    label: 'you',
    description: 'From Merge gate to You, when your approval is needed',
  });

  return { nodes, edges, panels };
}
