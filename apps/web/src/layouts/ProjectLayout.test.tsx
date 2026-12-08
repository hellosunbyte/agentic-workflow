import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, type ProjectDetail } from '@control-room/shared';
import { ProjectLayout, useProject } from './ProjectLayout';

const state = vi.hoisted(() => ({ resource: undefined as ProjectDetail | undefined, reload: vi.fn() }));
vi.mock('../lib/live', () => ({
  useResource: () => ({ data: state.resource, reload: state.reload }),
}));
vi.mock('../components/PlannerConversation', () => ({
  PlannerConversation: ({ detail }: { detail: ProjectDetail }) => (
    <div>Conversation for {detail.project.name}</div>
  ),
}));

function detail(id: string): ProjectDetail {
  return {
    project: {
      id,
      name: id,
      brief: 'Build a booking app',
      repo: 'owner/booking',
      baseBranch: 'main',
      status: 'plan_review',
      running: false,
      settings: defaultSettings(),
      briefUpdatedAt: '',
      createdAt: '',
      updatedAt: '',
    },
    stats: {
      agentsWorking: 0,
      decisionsOpen: 0,
      tasksTotal: 0,
      tasksDone: 0,
      shippedThisWeek: 0,
      spendThisWeekUsd: 0,
      currentMilestone: null,
    },
    agents: [],
    milestones: [],
    tasks: [],
    decisions: [],
    events: [],
  };
}

function ProjectContent() {
  const { detail } = useProject();
  return <div>Tasks for {detail.project.name}</div>;
}

function layout(path = '/projects/p1/tasks?task=t1&filter=planned') {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Link to="/projects/p2/tasks?planner=1">Open another project's notification</Link>
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectLayout />}>
          <Route path="tasks" element={<ProjectContent />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  state.resource = detail('p1');
});

describe('Project planner entry point', () => {
  it('opens the conversation without losing the current task and filter', () => {
    render(layout());
    expect(screen.getByRole('link', { name: 'Open planner conversation' })).toHaveAttribute(
      'href',
      '/projects/p1/tasks?task=t1&filter=planned&planner=1',
    );
  });

  it('waits for the correct project after opening another project notification', () => {
    const view = render(layout());
    expect(screen.getByText('Conversation for p1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: "Open another project's notification" }));
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.queryByText('Conversation for p1')).not.toBeInTheDocument();
    expect(screen.queryByText('Tasks for p1')).not.toBeInTheDocument();
    state.resource = detail('p2');
    view.rerender(layout());
    expect(screen.getByText('Conversation for p2')).toBeInTheDocument();
    expect(screen.getByText('Tasks for p2')).toBeInTheDocument();
  });
});
