import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, type ProjectSummary } from '@control-room/shared';
import { ProjectsPage } from './Projects';

const now = new Date().toISOString();

function project(status: string): ProjectSummary {
  return {
    id: 'p',
    name: 'Test project',
    brief: 'Build it',
    repo: 'me/project',
    baseBranch: 'dev',
    // API responses can include states introduced by a different backend version.
    status: status as ProjectSummary['status'],
    running: false,
    settings: defaultSettings(),
    briefUpdatedAt: now,
    createdAt: now,
    updatedAt: now,
    stats: {
      agentsWorking: 0,
      decisionsOpen: 0,
      tasksTotal: 0,
      tasksDone: 0,
      shippedThisWeek: 0,
      spendThisWeekUsd: 0,
      currentMilestone: null,
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('Projects page status compatibility', () => {
  it.each([
    ['plan_waiting', 'Planner needs your input', 'attention'],
    ['future_status', 'Status unavailable', 'idle'],
    ['constructor', 'Status unavailable', 'idle'],
    ['active', 'Active', 'working'],
  ])('renders %s without crashing', async (status, label, tone) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify([project(status)]))),
    );
    render(
      <MemoryRouter>
        <ProjectsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Test project' })).toHaveAttribute(
      'href',
      '/projects/p/canvas',
    );
    expect(screen.getByText(label)).toHaveClass(`tone-${tone}`);
    const running = screen.getByRole('switch', { name: 'Agents running for Test project' });
    if (status === 'active') expect(running).toBeEnabled();
    else expect(running).toBeDisabled();
    expect(screen.queryByText('Unexpected Application Error!')).not.toBeInTheDocument();
  });
});
