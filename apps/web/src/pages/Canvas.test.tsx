import type { ComponentType, ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { defaultSettings, type ProjectDetail, type Task } from '@control-room/shared';
import type { FlowNodeData } from '../canvas/FlowNode';
import { CanvasPage } from './Canvas';

const flow = vi.hoisted(() => ({ fitView: vi.fn(), zoomIn: vi.fn(), zoomOut: vi.fn() }));
const state = vi.hoisted(() => ({ detail: null as ProjectDetail | null }));

vi.mock('../layouts/ProjectLayout', () => ({
  useProject: () => ({ detail: state.detail, base: '/projects/p' }),
}));

// Render the real node buttons; replace only the browser's graph/measurement layer.
vi.mock('@xyflow/react', () => ({
  ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
  useReactFlow: () => flow,
  useNodesInitialized: () => true,
  Background: () => null,
  Handle: () => null,
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
  MarkerType: { ArrowClosed: 'arrowclosed' },
  BackgroundVariant: { Dots: 'dots' },
  ReactFlow: ({
    nodes,
    nodeTypes,
    children,
  }: {
    nodes: { id: string; data: FlowNodeData }[];
    nodeTypes: { cr: ComponentType<{ data: FlowNodeData }> };
    children: ReactNode;
  }) => {
    const NodeView = nodeTypes.cr;
    return (
      <div>
        {nodes.map((node) => (
          <NodeView key={node.id} data={node.data} />
        ))}
        {children}
      </div>
    );
  },
}));

function fixture(): ProjectDetail {
  const now = new Date().toISOString();
  const task = (id: string, extra: Partial<Task> = {}): Task => ({
    id,
    projectId: 'p',
    milestoneId: null,
    issueNumber: null,
    title: `Build ${id}`,
    body: 'Implement the feature',
    acceptanceCriteria: ['Works with keyboard'],
    dependsOn: [],
    status: 'ready',
    resumeStatus: null,
    assigneeId: 'dev',
    branch: null,
    prNumber: null,
    prUrl: null,
    reviewRounds: 0,
    notes: [],
    timeline: [],
    createdAt: now,
    updatedAt: now,
    ...extra,
  });
  return {
    project: {
      id: 'p',
      name: 'Project',
      brief: 'Build it',
      repo: 'me/p',
      baseBranch: 'dev',
      status: 'active',
      running: false,
      settings: defaultSettings(),
      briefUpdatedAt: now,
      createdAt: now,
      updatedAt: now,
    },
    agents: [
      {
        id: 'planner',
        projectId: 'p',
        role: 'planner',
        name: 'Atlas',
        status: 'idle',
        focus: '',
        currentTaskId: null,
        activity: '',
        statusSince: now,
      },
      {
        id: 'dev',
        projectId: 'p',
        role: 'developer',
        name: 'Nova',
        status: 'working',
        focus: 'Frontend',
        currentTaskId: 'current',
        activity: '',
        statusSince: now,
      },
      {
        id: 'qa',
        projectId: 'p',
        role: 'qa',
        name: 'Vera',
        status: 'idle',
        focus: '',
        currentTaskId: null,
        activity: '',
        statusSince: now,
      },
    ],
    tasks: [
      task('current', { status: 'coding', issueNumber: 12 }),
      ...Array.from({ length: 8 }, (_, i) => task(`queued-${i}`)),
    ],
    milestones: [],
    decisions: [],
    events: [],
    stats: {
      agentsWorking: 1,
      decisionsOpen: 0,
      tasksTotal: 9,
      tasksDone: 0,
      shippedThisWeek: 0,
      spendThisWeekUsd: 0,
      currentMilestone: null,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.detail = fixture();
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
});
afterEach(() => vi.unstubAllGlobals());

const show = () =>
  render(
    <MemoryRouter>
      <CanvasPage />
    </MemoryRouter>,
  );

describe('Canvas task expansion', () => {
  it('expands by keyboard, opens task details, and returns to the workflow', async () => {
    const user = userEvent.setup();
    show();
    const agent = screen.getByRole('button', { name: /Nova, Frontend/ });
    expect(agent).toHaveAttribute('aria-expanded', 'false');
    agent.focus();
    await user.keyboard('{Enter}');
    expect(agent).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 'Nova’s tasks' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(flow.fitView).toHaveBeenCalledWith(expect.objectContaining({ nodes: [{ id: 'tasks:dev' }] })),
    );
    await user.click(screen.getByRole('button', { name: /Build current, Coding/ }));
    expect(screen.getByRole('heading', { name: 'Build current' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open task' })).toHaveAttribute(
      'href',
      '/projects/p/tasks?task=current',
    );
    await user.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.getByRole('region', { name: 'Nova’s tasks' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '← Workflow' }));
    expect(screen.queryByRole('region', { name: 'Nova’s tasks' })).not.toBeInTheDocument();
    expect(agent).toHaveAttribute('aria-expanded', 'false');
  });

  it('pages tasks, switches agents, and shows an empty stage queue', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: /Nova, Frontend/ }));
    expect(screen.getByRole('button', { name: 'Previous tasks' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next tasks' }));
    expect(screen.queryByRole('button', { name: /Build current, Coding/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Build queued-7/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next tasks' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /QA · Vera/ }));
    expect(screen.queryByRole('region', { name: 'Nova’s tasks' })).not.toBeInTheDocument();
    expect(screen.getByText('All clear. This agent has no tasks in its queue.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Agent details' }));
    expect(screen.getByRole('heading', { name: 'Vera' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /QA · Vera/ }));
    expect(screen.queryByRole('region', { name: 'Expanded agent' })).not.toBeInTheDocument();
  });
});
