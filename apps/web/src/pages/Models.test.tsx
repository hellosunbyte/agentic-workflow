import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, type ProjectDetail } from '@control-room/shared';
import { api } from '../lib/api';
import { NewProjectPage } from './NewProject';
import { ProjectSettingsPage } from './ProjectSettings';

afterEach(() => vi.restoreAllMocks());

const modelButton = (label = 'Model') => screen.getByRole('button', { name: new RegExp(`^${label}:`) });
function selectModel(label: string, name: string, level = 'Model default') {
  fireEvent.click(modelButton(label));
  const item = screen.getByRole('menuitem', { name });
  fireEvent.mouseEnter(item);
  if (item.getAttribute('aria-haspopup') === 'menu') {
    fireEvent.click(screen.getByRole('menuitemradio', { name: level }));
  } else fireEvent.click(item);
}

function renderNewProject() {
  const router = createMemoryRouter([
    { path: '/', element: <NewProjectPage /> },
    { path: '/projects/p/canvas', element: <p>Plan created</p> },
  ]);
  render(<RouterProvider router={router} />);
  fireEvent.click(screen.getByText(/^Rules and budget/));
  return router;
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
    ['claude', 'opus', 'Claude Opus', 'high', 'High'],
    ['codex', 'gpt-6.2-sol', 'GPT-6.2 Sol', 'max', 'Max'],
    ['gemini', 'gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'xhigh', 'Extra high'],
  ])(
    'creates a project with the selected %s model and effort for all roles',
    async (provider, model, name, effort, level) => {
      const post = vi.spyOn(api, 'post').mockResolvedValue({ id: 'p' });
      const router = renderNewProject();
      fireEvent.change(screen.getByLabelText('Project description'), { target: { value: 'Build it' } });
      fireEvent.change(screen.getByLabelText('GitHub repository'), { target: { value: 'me/project' } });
      fireEvent.change(screen.getByRole('combobox', { name: 'Agents run on' }), {
        target: { value: provider },
      });
      selectModel('Model', name, level);
      fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
      await waitFor(() =>
        expect(post).toHaveBeenCalledWith(
          '/api/projects',
          expect.objectContaining({
            generatePlan: false,
            discussFirst: true,
            settings: expect.objectContaining({
              providers: {
                planner: { provider, model, effort },
                developer: { provider, model, effort },
                qa: { provider, model, effort },
                reviewer: { provider, model, effort },
              },
            }),
          }),
        ),
      );
      await waitFor(() => expect(router.state.location.search).toBe('?project=p'));
      expect(screen.queryByText('Plan created')).not.toBeInTheDocument();
    },
  );

  it('resets the model when changing providers and offers custom IDs or provider defaults', () => {
    renderNewProject();
    selectModel('Model', 'Claude Opus', 'High');
    fireEvent.change(screen.getByRole('combobox', { name: 'Agents run on' }), { target: { value: 'codex' } });
    expect(modelButton()).toHaveTextContent('Provider default');
    expect(screen.queryByText('Thinking effort: High')).not.toBeInTheDocument();
    selectModel('Model', 'Custom model…');
    fireEvent.change(screen.getByRole('textbox', { name: 'Model ID' }), {
      target: { value: 'my-codex-model' },
    });
    expect(screen.getByRole('textbox', { name: 'Model ID' })).toHaveValue('my-codex-model');
    selectModel('Model', 'Provider default');
    expect(screen.queryByRole('textbox', { name: 'Model ID' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Agents run on' }), { target: { value: 'mock' } });
    expect(modelButton()).toBeDisabled();
  });

  it('loads, edits and saves different provider models for all four roles, preserving custom IDs', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({});
    const reload = renderSettings();
    expect(modelButton('Planner model')).toHaveTextContent('Claude Opus');
    expect(modelButton('Developers model')).toHaveTextContent('GPT-6.2 Sol');
    expect(modelButton('QA model')).toHaveTextContent('Gemini 4 Hydrogen');
    expect(screen.getByText('Thinking effort: High')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Reviewer model ID' })).toHaveValue('my-existing-model');

    fireEvent.change(screen.getByRole('combobox', { name: 'Developers' }), { target: { value: 'gemini' } });
    expect(modelButton('Developers model')).toHaveTextContent('Provider default');
    selectModel('Developers model', 'Gemini 4 Carbon', 'Medium');
    fireEvent.change(screen.getByRole('combobox', { name: 'QA' }), { target: { value: 'codex' } });
    selectModel('QA model', 'GPT-6 Luna', 'Max');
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
              developer: { provider: 'gemini', model: 'gemini-4-carbon', effort: 'medium' },
              qa: { provider: 'codex', model: 'gpt-6-luna', effort: 'max' },
              reviewer: { provider: 'claude', model: 'my-new-model' },
            },
          }),
        }),
      ),
    );
    expect(reload).toHaveBeenCalledOnce();
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('opens effort submenus on hover and only lists levels supported by that model', () => {
    renderNewProject();
    fireEvent.change(screen.getByRole('combobox', { name: 'Agents run on' }), {
      target: { value: 'gemini' },
    });
    fireEvent.click(modelButton());
    const models = screen.getByRole('menu', { name: 'Model models' });
    expect(within(models).queryByText(/\((High|Medium|Low)\)/)).not.toBeInTheDocument();
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: 'Gemini 4 Argon' }));
    const efforts = screen.getByRole('menu', { name: 'Gemini 4 Argon thinking effort' });
    expect(
      within(efforts)
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent?.replace('✓', '')),
    ).toEqual(['Model default', 'Medium', 'High']);
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: 'Gemini 4 Hydrogen' }));
    expect(screen.getByRole('menuitemradio', { name: 'Extra high' })).toBeInTheDocument();
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: 'Orchestrator (Carbon)' }));
    expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Orchestrator (Carbon)' }));
    expect(modelButton()).toHaveTextContent('Orchestrator (Carbon)');
  });

  it('supports touch-style clicks, keyboard navigation, Escape and outside clicks', async () => {
    const user = userEvent.setup();
    renderNewProject();
    await user.click(modelButton());
    await user.keyboard('{ArrowDown}{ArrowRight}');
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: 'Model default' })).toHaveFocus());
    await user.keyboard('{ArrowDown}{Enter}');
    expect(modelButton()).toHaveTextContent('Claude Sonnet');
    expect(screen.getByText('Thinking effort: Low')).toBeInTheDocument();
    expect(modelButton()).toHaveFocus();
    await user.click(modelButton());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(modelButton()).toHaveFocus();
    await user.click(modelButton());
    await user.click(screen.getByRole('menuitem', { name: 'Claude Opus' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'High' }));
    expect(modelButton()).toHaveTextContent('Claude Opus');
    await user.click(modelButton());
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
