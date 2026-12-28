import { describe, expect, it } from 'vitest';
import { defaultSettings, type Agent, type ProjectDetail, type Task } from '@control-room/shared';
import { buildGraph } from './graph';

const now = new Date().toISOString();

function agent(
  id: string,
  role: Agent['role'],
  name: string,
  status: Agent['status'] = 'idle',
  currentTaskId: string | null = null,
): Agent {
  return {
    id,
    projectId: 'p',
    role,
    name,
    status,
    focus: '',
    currentTaskId,
    activity: '',
    statusSince: now,
    staffId: null,
  };
}

function task(id: string, status: Task['status'], extra: Partial<Task> = {}): Task {
  return {
    id,
    projectId: 'p',
    milestoneId: null,
    issueNumber: null,
    title: id,
    body: '',
    acceptanceCriteria: [],
    dependsOn: [],
    status,
    resumeStatus: null,
    assigneeId: null,
    branch: null,
    prNumber: null,
    prUrl: null,
    reviewRounds: 0,
    conflictRounds: 0,
    qaHead: null,
    qaFailures: 0,
    approvedReview: null,
    awaitingCiSince: null,
    notes: [],
    timeline: [],
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

function detail(): ProjectDetail {
  return {
    project: {
      id: 'p',
      name: 'P',
      brief: 'Build it',
      repo: 'me/p',
      baseBranch: 'main',
      status: 'active',
      running: true,
      settings: defaultSettings(),
      briefUpdatedAt: now,
      createdAt: now,
      updatedAt: now,
    },
    stats: {
      agentsWorking: 1,
      decisionsOpen: 1,
      tasksTotal: 3,
      tasksDone: 0,
      shippedThisWeek: 0,
      currentMilestone: null,
    },
    agents: [
      agent('a0', 'planner', 'Atlas'),
      agent('a1', 'developer', 'Nova', 'working', 't1'),
      agent('a2', 'developer', 'Rio', 'waiting', 't2'),
      agent('a3', 'qa', 'Vera'),
      agent('a4', 'reviewer', 'Sage'),
    ],
    milestones: [],
    tasks: [
      task('t1', 'coding', { issueNumber: 5 }),
      task('t2', 'waiting'),
      task('t3', 'qa', { prNumber: 9 }),
    ],
    decisions: [
      {
        id: 'd1',
        projectId: 'p',
        taskId: 't3',
        agentId: null,
        kind: 'merge',
        from: 'Merge gate',
        ref: 'PR #9',
        title: 'Approve PR #9?',
        context: 'Build config changed.',
        options: [],
        recommended: null,
        status: 'open',
        answer: null,
        createdAt: now,
        answeredAt: null,
      },
    ],
    events: [],
  };
}

describe('buildGraph', () => {
  it('keeps the planner working while its repository is being prepared', () => {
    const d = detail();
    d.project.status = 'planning';
    const graph = buildGraph(d, '/projects/p');
    expect(graph.nodes.find((n) => n.id === 'a0')).toMatchObject({
      subtitle: 'Atlas · planning',
      tone: 'working',
      badge: { kind: 'spinner' },
    });
  });

  it('shows agents that wait for a usage limit as paused, and leaves the others alone', () => {
    const d = detail();
    d.limits = [
      { id: 'claude', label: 'Claude', message: '', resetsAt: now, until: now, agentIds: ['a1', 'a3'] },
    ];
    d.agents[1] = agent('a1', 'developer', 'Nova');
    const graph = buildGraph(d, '/projects/p');
    const subtitle = (id: string) => graph.nodes.find((n) => n.id === id)!.subtitle;
    expect(subtitle('a1')).toBe('Developer · paused');
    expect(subtitle('a3')).toBe('paused');
    expect(subtitle('a4')).toBe('idle');
    expect(graph.panels.a1).toMatchObject({ status: 'Paused · usage limit' });
    expect(graph.panels.a1!.now).toMatch(/^Claude usage limit reached, resets/);
  });

  it('routes a waiting planner and the human decision back into the conversation', () => {
    const d = detail();
    d.project.status = 'plan_waiting';
    d.decisions = [];
    d.events = [
      {
        id: 1,
        projectId: 'p',
        agentId: 'a0',
        taskId: null,
        type: 'plan.question',
        message: 'Which payment provider should we use?',
        at: now,
      },
    ];
    const graph = buildGraph(d, '/projects/p');
    expect(graph.nodes.find((n) => n.id === 'a0')).toMatchObject({
      subtitle: 'Atlas · needs your answer',
      tone: 'attention',
      badge: { kind: 'alert' },
    });
    expect(graph.nodes.find((n) => n.id === 'you')?.badge).toEqual({
      kind: 'count',
      n: 1,
      tone: 'attention',
    });
    expect(graph.edges.find((e) => e.id === 'planner-you')?.variant).toBe('attention');
    expect(graph.panels.a0!.now).toBe('Which payment provider should we use?');
    expect(graph.panels.a0!.action).toEqual({ label: 'Answer planner', to: '/projects/p/canvas?planner=1' });
    expect(graph.panels.you!.action?.to).toBe('/projects/p/canvas?planner=1');
  });

  it('labels the Gemini model and honors a custom model name', () => {
    const data = detail();
    data.project.settings.providers.developer = { provider: 'gemini' };
    expect(buildGraph(data, '/projects/p').nodes.find((node) => node.id === 'model')?.subtitle).toBe(
      'Gemini',
    );
    data.project.settings.providers.developer.model = 'gemini-custom-model';
    expect(buildGraph(data, '/projects/p').nodes.find((node) => node.id === 'model')?.subtitle).toBe(
      'gemini-custom-model',
    );
  });
  it('lays out the pipeline with one node per developer', () => {
    const g = buildGraph(detail(), '/projects/p');
    const ids = g.nodes.map((n) => n.id);
    expect(ids).toEqual([
      'brief',
      'a0',
      'model',
      'github',
      'a1',
      'a2',
      'a3',
      'a4',
      'merge',
      'shipped',
      'you',
    ]);
    expect(g.edges.find((e) => e.id === 'merge-you')?.variant).toBe('attention');
  });

  it('shows status badges', () => {
    const g = buildGraph(detail(), '/projects/p');
    const byId = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
    expect(byId.a1!.badge).toEqual({ kind: 'spinner' });
    expect(byId.a2!.badge).toEqual({ kind: 'alert' });
    expect(byId.a3!.badge).toEqual({ kind: 'count', n: 1, tone: 'review' });
    expect(byId.merge!.badge).toEqual({ kind: 'alert' });
    expect(byId.merge!.subtitle).toBe('PR #9 held');
    expect(byId.you!.badge).toEqual({ kind: 'count', n: 1, tone: 'attention' });
  });

  it('gives each node a panel with one action', () => {
    const g = buildGraph(detail(), '/projects/p');
    expect(g.panels.a2!.action).toEqual({ label: 'Answer Rio', to: '/projects/p/decisions' });
    expect(g.panels.a1!.action?.label).toBe('Open #5');
    expect(g.panels.merge!.action?.to).toBe('/projects/p/decisions?d=d1');
  });

  it('shows a local folder project as "Local repo" with the folder name', () => {
    const d = detail();
    expect(buildGraph(d, '/projects/p').nodes.find((n) => n.id === 'github')).toMatchObject({
      title: 'GitHub',
      subtitle: 'GitHub',
    });
    d.project.repo = '/home/me/code/skyrunner';
    const g = buildGraph(d, '/projects/p');
    expect(g.nodes.find((n) => n.id === 'github')).toMatchObject({
      title: 'Local repo',
      subtitle: 'skyrunner',
    });
    expect(g.panels.github!.name).toBe('Local repo');
    expect(g.panels.github!.now).not.toContain('github.com');
  });
});
