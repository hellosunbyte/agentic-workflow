import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, type ProjectDetail } from '@control-room/shared';
import { api } from '../lib/api';
import { NewProjectPage } from './NewProject';
import { ProjectSettingsPage } from './ProjectSettings';

afterEach(() => vi.restoreAllMocks());

function renderNewProject() {
  const router = createMemoryRouter([
    { path: '/', element: <NewProjectPage /> },
    { path: '/projects/p/canvas', element: <p>Plan created</p> },
  ]);
  render(<RouterProvider router={router} />);
  fireEvent.click(screen.getByText(/^Rules and budget/));
}

function renderSettings() {
  const now = new Date().toISOString();
  const detail: ProjectDetail = {
    project: {
      id: 'p',
      name: 'Project',
      brief: 'Build it',
      repo: 'me/project',
      baseBranch: 'main',
      status: 'draft',
      running: false,
      briefUpdatedAt: now,
      createdAt: now,
      updatedAt: now,
      settings: {
        ...defaultSettings(),
        providers: {
          planner: { provider: 'claude', model: 'opus' },
          developer: { provider: 'codex', model: 'gpt-6.2-sol' },
          qa: { provider: 'gemini', model: 'gemini-4-hydrogen-high' },
          reviewer: { provider: 'claude', model: 'my-existing-model' },
        },
      },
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
  const reload = vi.fn().mockResolvedValue(undefined);
  const router = createMemoryRouter([
    {
      element: <Outlet context={{ detail, reload, base: '/projects/p' }} />,
      children: [{ path: '/', element: <ProjectSettingsPage /> }],
    },
  ]);
  render(<RouterProvider router={router} />);
  return reload;
}

describe('Model selection', () => {
  it.each([
    ['claude', 'opus'],
    ['codex', 'gpt-6.2-sol'],
    ['gemini', 'gemini-4-hydrogen-high'],
  ])('creates a project with the selected %s model for all roles', async (provider, model) => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ id: 'p' });
    renderNewProject();
    fireEvent.change(screen.getByLabelText('Project description'), { target: { value: 'Build it' } });
    fireEvent.change(screen.getByLabelText('GitHub repository'), { target: { value: 'me/project' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Agents run on' }), {
      target: { value: provider },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: model } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate plan' }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/api/projects',
        expect.objectContaining({
          settings: expect.objectContaining({
            providers: {
              planner: { provider, model },
              developer: { provider, model },
              qa: { provider, model },
              reviewer: { provider, model },
            },
          }),
        }),
      ),
    );
    expect(await screen.findByText('Plan created')).toBeInTheDocument();
  });

  it('resets the model when changing providers and offers custom IDs or provider defaults', () => {
    renderNewProject();
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'opus' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Agents run on' }), { target: { value: 'codex' } });
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('');
    expect(screen.queryByRole('option', { name: 'Claude Opus' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: '__custom__' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Model ID' }), {
      target: { value: 'my-codex-model' },
    });
    expect(screen.getByRole('textbox', { name: 'Model ID' })).toHaveValue('my-codex-model');
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: '' } });
    expect(screen.queryByRole('textbox', { name: 'Model ID' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Agents run on' }), { target: { value: 'mock' } });
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
  });

  it('loads, edits and saves different provider models for all four roles, preserving custom IDs', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({});
    const reload = renderSettings();
    expect(screen.getByRole('combobox', { name: 'Planner model' })).toHaveValue('opus');
    expect(screen.getByRole('combobox', { name: 'Developers model' })).toHaveValue('gpt-6.2-sol');
    expect(screen.getByRole('combobox', { name: 'QA model' })).toHaveValue('gemini-4-hydrogen-high');
    expect(screen.getByRole('textbox', { name: 'Reviewer model ID' })).toHaveValue('my-existing-model');

    fireEvent.change(screen.getByRole('combobox', { name: 'Developers' }), { target: { value: 'gemini' } });
    expect(screen.getByRole('combobox', { name: 'Developers model' })).toHaveValue('');
    fireEvent.change(screen.getByRole('combobox', { name: 'Developers model' }), {
      target: { value: 'gemini-4-carbon-high' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'QA' }), { target: { value: 'codex' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'QA model' }), { target: { value: 'gpt-6-luna' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Reviewer model ID' }), { target: { value: '' } });
    expect(screen.getByRole('textbox', { name: 'Reviewer model ID' })).toHaveValue('');
    fireEvent.change(screen.getByRole('textbox', { name: 'Reviewer model ID' }), {
      target: { value: 'my-new-model' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        '/api/projects/p',
        expect.objectContaining({
          settings: expect.objectContaining({
            providers: {
              planner: { provider: 'claude', model: 'opus' },
              developer: { provider: 'gemini', model: 'gemini-4-carbon-high' },
              qa: { provider: 'codex', model: 'gpt-6-luna' },
              reviewer: { provider: 'claude', model: 'my-new-model' },
            },
          }),
        }),
      ),
    );
    expect(reload).toHaveBeenCalledOnce();
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });
});
