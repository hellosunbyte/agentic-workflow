import { describe, expect, it } from 'vitest';
import { defaultSettings, type Agent, type ProjectDetail, type Task } from '@control-room/shared';
import { agentTasks, buildGraph } from './graph';

const now = new Date().toISOString();

function agent(
  id: string,
  role: Agent['role'],
  name: string,
  status: Agent['status'] = 'idle',
  currentTaskId: string | null = null,
): Agent {
  return { id, projectId: 'p', role, name, status, focus: '', currentTaskId, activity: '', statusSince: now };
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
      spendThisWeekUsd: 0,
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

  it('expands only related developer tasks, keeping current work first', () => {
    const d = detail();
    d.tasks.push(
      task('completed', 'done', { assigneeId: 'a1' }),
      task('queued', 'ready', { assigneeId: 'a1' }),
      task('other', 'coding', { assigneeId: 'a2' }),
      task('cancelled', 'cancelled', { assigneeId: 'a1' }),
    );
    const g = buildGraph(d, '/projects/p', 'a1');
    expect(g.nodes.filter((n) => n.shape === 'task').map((n) => n.id)).toEqual([
      'task:t1',
      'task:queued',
      'task:completed',
    ]);
    expect(g.nodes.find((n) => n.id === 'task:t1')).toMatchObject({
      glyph: 'code',
      meta: '#5 · Current',
      tone: 'working',
    });
    expect(g.nodes.find((n) => n.id === 'a1')).toMatchObject({ expanded: true, taskCount: 3 });
    expect(g.edges.find((e) => e.id === 'expand:a1')).toMatchObject({
      source: 'a1',
      target: 'tasks:a1',
      variant: 'task',
    });
    expect(g.panels['task:t1']?.action?.to).toBe('/projects/p/tasks?task=t1');
    expect(buildGraph(d, '/projects/p').nodes.some((n) => n.shape === 'task')).toBe(false);
  });

  it('uses stage queues for QA and review, including paused work', () => {
    const d = detail();
    d.tasks.push(
      task('review', 'review', { assigneeId: 'a1' }),
      task('paused-qa', 'waiting', { resumeStatus: 'qa', assigneeId: 'a2' }),
      task('paused-review', 'waiting', { resumeStatus: 'review', assigneeId: 'a2' }),
    );
    expect(agentTasks(d.agents[3]!, d.tasks).map((t) => t.id)).toEqual(['paused-qa', 't3']);
    expect(agentTasks(d.agents[4]!, d.tasks).map((t) => t.id)).toEqual(['paused-review', 'review']);
    expect(agentTasks(d.agents[0]!, d.tasks)).toHaveLength(d.tasks.length);
    expect(buildGraph(d, '/projects/p', 'a3').nodes.find((n) => n.id === 'task:t3')?.glyph).toBe('flask');
  });

  it('bounds large queues with pages and a compact single column', () => {
    const d = detail();
    d.tasks = Array.from({ length: 20 }, (_, i) => task(`task-${String(i).padStart(2, '0')}`, 'ready'));
    const first = buildGraph(d, '/projects/p', 'a0');
    expect(first.expansion).toEqual({ total: 20, page: 0, pages: 4, start: 1, end: 6 });
    const last = buildGraph(d, '/projects/p', 'a0', { page: 99 });
    expect(last.expansion).toMatchObject({ page: 3, start: 19, end: 20 });
    expect(last.nodes.filter((n) => n.shape === 'task').map((n) => n.title)).toEqual(['task-18', 'task-19']);
    const compact = buildGraph(d, '/projects/p', 'a0', { compact: true });
    expect(compact.nodes.find((n) => n.shape === 'task-group')?.width).toBe(264);
    expect(compact.nodes.filter((n) => n.shape === 'task')).toHaveLength(2);
    expect(new Set(compact.nodes.filter((n) => n.shape === 'task').map((n) => n.x)).size).toBe(1);
  });

  it('keeps expanded cards inside their frame and clear of the workflow', () => {
    const d = detail();
    for (const a of d.agents) {
      const g = buildGraph(d, '/projects/p', a.id);
      const group = g.nodes.find((n) => n.shape === 'task-group')!;
      for (const node of g.nodes) {
        if (node.shape === 'task') {
          expect(node.x).toBeGreaterThan(group.x);
          expect(node.x + 224).toBeLessThan(group.x + group.width!);
          expect(node.y + 100).toBeLessThan(group.y + group.height!);
        } else if (node !== group) {
          expect(node.y + 160).toBeLessThan(group.y);
        }
      }
      for (const edge of g.edges) {
        expect(g.nodes.some((node) => node.id === edge.source)).toBe(true);
        expect(g.nodes.some((node) => node.id === edge.target)).toBe(true);
      }
    }
  });

  it('shows an empty queue and safely ignores missing agents', () => {
    const d = detail();
    const empty = buildGraph(d, '/projects/p', 'a4');
    expect(empty.nodes.find((n) => n.shape === 'task-group')).toMatchObject({ taskCount: 0, height: 208 });
    expect(buildGraph(d, '/projects/p', 'removed').expansion).toBeUndefined();
  });
});
