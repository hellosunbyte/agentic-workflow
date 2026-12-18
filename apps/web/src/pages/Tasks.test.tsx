import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, type ProjectDetail } from '@control-room/shared';
import { TasksPage } from './Tasks';

const state = vi.hoisted(() => ({ detail: undefined as unknown as ProjectDetail, reload: vi.fn() }));
vi.mock('../layouts/ProjectLayout', () => ({
  useProject: () => ({ detail: state.detail, base: '/projects/p1', reload: state.reload }),
}));
vi.mock('../lib/github', () => ({ useGitHubLinks: () => ({ issue: () => null, pr: () => null }) }));

beforeEach(() => {
  const now = '2026-12-07T12:00:00.000Z';
  state.detail = {
    project: {
      id: 'p1',
      name: 'Garden',
      brief: 'Grow vegetables',
      repo: 'owner/garden',
      baseBranch: 'main',
      status: 'plan_review',
      running: false,
      settings: defaultSettings(),
      briefUpdatedAt: now,
      createdAt: now,
      updatedAt: now,
    },
    tasks: [
      {
        id: 't1',
        projectId: 'p1',
        milestoneId: null,
        issueNumber: null,
        title: 'Planting calendar',
        body: 'Seasonal planting dates',
        acceptanceCriteria: [],
        dependsOn: [],
        status: 'draft',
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
      },
    ],
    stats: {
      agentsWorking: 0,
      decisionsOpen: 0,
      tasksTotal: 1,
      tasksDone: 0,
      shippedThisWeek: 0,
      spendThisWeekUsd: 0,
      currentMilestone: null,
    },
    agents: [],
    milestones: [],
    decisions: [],
    events: [],
  };
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

function renderPage() {
  const page = () => (
    <MemoryRouter>
      <TasksPage />
    </MemoryRouter>
  );
  const view = render(page());
  return (status: ProjectDetail['project']['status']) => {
    state.detail = { ...state.detail, project: { ...state.detail.project, status } };
    view.rerender(page());
  };
}

describe('Task changes during planning', () => {
  it.each(['planning', 'publishing'] as const)(
    'disables add, edit and remove actions during %s',
    (status) => {
      state.detail.project.status = status;
      renderPage();
      expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Remove from plan' })).toBeDisabled();
      expect(
        screen.getByText('Task edits are unavailable during discussion, planning, or publication.'),
      ).toBeInTheDocument();
    },
  );

  it.each(['planning', 'publishing'] as const)(
    'preserves an open edit form while disabling its fields during %s',
    (status) => {
      const update = renderPage();
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      const form = screen.getByRole('form', { name: 'Edit task' });
      const title = within(form).getByRole('textbox', { name: 'Title' });
      fireEvent.change(title, { target: { value: 'My unsaved calendar edit' } });
      update(status);
      expect(title).toBeDisabled();
      expect(title).toHaveValue('My unsaved calendar edit');
      expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
      fireEvent.submit(form);
      expect(fetch).not.toHaveBeenCalled();
      update('plan_review');
      expect(title).toBeEnabled();
      expect(title).toHaveValue('My unsaved calendar edit');
      expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled();
    },
  );

  it.each(['planning', 'publishing'] as const)(
    'preserves an open add form and prevents submission during %s',
    (status) => {
      const update = renderPage();
      fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
      const dialog = screen.getByRole('dialog', { name: 'Add a task' });
      const title = within(dialog).getByRole('textbox', { name: 'Title' });
      fireEvent.change(title, { target: { value: 'My unsaved new task' } });
      update(status);
      expect(title).toBeDisabled();
      expect(title).toHaveValue('My unsaved new task');
      expect(within(dialog).getByRole('button', { name: 'Add task' })).toBeDisabled();
      fireEvent.submit(dialog);
      expect(fetch).not.toHaveBeenCalled();
      update('plan_review');
      expect(title).toBeEnabled();
      expect(title).toHaveValue('My unsaved new task');
      expect(within(dialog).getByRole('button', { name: 'Add task' })).toBeEnabled();
    },
  );

  it('resets the editor when a revised plan replaces the selected task', () => {
    const update = renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Unsaved edit to the previous task' },
    });
    update('planning');
    state.detail = {
      ...state.detail,
      tasks: [{ ...state.detail.tasks[0]!, id: 't2', title: 'Revised crop calendar' }],
    };
    update('plan_review');
    expect(screen.queryByRole('form', { name: 'Edit task' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Revised crop calendar', level: 1 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Revised crop calendar');
    expect(screen.queryByDisplayValue('Unsaved edit to the previous task')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
