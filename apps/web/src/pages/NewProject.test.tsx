import { fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultSettings,
  type PlanMessage,
  type ProjectDetail,
  type ProjectSettingsPatch,
} from '@control-room/shared';
import { api } from '../lib/api';
import { NewProjectPage } from './NewProject';

const now = '2026-12-09T12:00:00.000Z';
let detail: ProjectDetail;
let history: PlanMessage[];
let posts: { url: string; body: unknown }[];
let scroll: ReturnType<typeof vi.fn>;

beforeEach(() => {
  detail = {
    project: {
      id: 'p1',
      name: 'Garden app',
      brief: 'Grow vegetables with a planting calendar.',
      repo: 'owner/garden',
      baseBranch: 'main',
      status: 'discussion',
      running: false,
      settings: defaultSettings(),
      briefUpdatedAt: now,
      createdAt: now,
      updatedAt: now,
    },
    agents: [
      {
        id: 'a1',
        projectId: 'p1',
        role: 'planner',
        name: 'Atlas',
        status: 'idle',
        focus: '',
        currentTaskId: null,
        activity: '',
        statusSince: now,
        staffId: null,
      },
    ],
    tasks: [],
    milestones: [],
    decisions: [],
    events: [],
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
  history = [
    {
      id: 'brief',
      projectId: 'p1',
      role: 'user',
      kind: 'brief',
      content: detail.project.brief,
      createdAt: now,
    },
    {
      id: 'ideas',
      projectId: 'p1',
      role: 'assistant',
      content:
        'We could start with a seasonal calendar, then add weather alerts. Email is simpler than push notifications.',
      createdAt: now,
    },
  ];
  posts = [];
  scroll = vi.fn();
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
  vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
    if (url === '/api/projects/p1') return detail as never;
    if (url === '/api/projects/p1/plan/messages') return history as never;
    return { github: { mode: 'fake', tokenConfigured: false } } as never;
  });
  vi.spyOn(api, 'post').mockImplementation(async (url: string, body: unknown) => {
    posts.push({ url, body });
    if (url === '/api/projects') {
      const input = body as {
        name: string;
        brief: string;
        repo: string;
        settings: ProjectSettingsPatch;
        generatePlan: boolean;
      };
      detail = {
        ...detail,
        project: {
          ...detail.project,
          name: input.name,
          brief: input.brief,
          repo: input.repo,
          status: input.generatePlan ? 'planning' : 'discussing',
          settings: {
            ...detail.project.settings,
            ...input.settings,
            mergeRules: { ...detail.project.settings.mergeRules, ...input.settings.mergeRules },
            providers: { ...detail.project.settings.providers, ...input.settings.providers },
          },
        },
      };
      return { ...detail.project, stats: detail.stats } as never;
    }
    if (url.endsWith('/plan/messages')) {
      history = [
        ...history,
        {
          id: 'answer',
          projectId: 'p1',
          role: 'user',
          content: (body as { content: string }).content,
          createdAt: now,
        },
      ];
    }
    return { ...detail.project, stats: detail.stats } as never;
  });
});
afterEach(() => vi.restoreAllMocks());

function renderNew(initial = '/new') {
  const router = createMemoryRouter(
    [
      { path: '/new', element: <NewProjectPage /> },
      { path: '/projects/p1/canvas', element: <h1>Planner canvas</h1> },
    ],
    { initialEntries: [initial] },
  );
  const view = render(<RouterProvider router={router} />);
  return { ...view, router };
}

function fillBrief() {
  fireEvent.change(screen.getByRole('textbox', { name: 'Project description' }), {
    target: { value: 'Build a garden planner.' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'GitHub repository' }), {
    target: { value: 'owner/garden' },
  });
}

describe('New project discussion', () => {
  it('submits once and scrolls to an inline discussion on the same page without starting a plan', async () => {
    const { router } = renderNew();
    fillBrief();
    const form = screen.getByRole('form', { name: 'Describe your project' });
    fireEvent.submit(form);
    fireEvent.submit(form);
    const chat = await screen.findByRole('region', { name: 'Chat with Atlas' });
    await within(chat).findByText(history[1]!.content);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toEqual({
      url: '/api/projects',
      body: expect.objectContaining({
        brief: 'Build a garden planner.',
        generatePlan: false,
        discussFirst: true,
      }),
    });
    expect(router.state.location.pathname).toBe('/new');
    expect(router.state.location.search).toBe('?project=p1');
    expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Describe your project' })).not.toBeInTheDocument();
    expect(screen.getByText('Your submitted brief')).toBeInTheDocument();
    expect(within(chat).getByRole('button', { name: 'Start planning' })).toBeEnabled();
    expect(within(chat).getByRole('button', { name: 'Skip discussion' })).toBeEnabled();
  });

  it('resumes a saved discussion and brief after refresh without creating another project', async () => {
    renderNew('/new?project=p1');
    const chat = await screen.findByRole('region', { name: 'Chat with Atlas' });
    await within(chat).findByText(detail.project.brief);
    expect(screen.getAllByText(detail.project.brief)).toHaveLength(2);
    expect(posts).toHaveLength(0);
    expect(within(chat).getByRole('textbox', { name: 'Message to planner' })).toHaveFocus();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('bypasses discussion directly from the brief form', async () => {
    const { router } = renderNew();
    fillBrief();
    fireEvent.click(screen.getByRole('button', { name: 'Skip discussion' }));
    expect(await screen.findByRole('heading', { name: 'Planner canvas' })).toBeInTheDocument();
    expect(posts).toEqual([
      { url: '/api/projects', body: expect.objectContaining({ generatePlan: true, discussFirst: false }) },
    ]);
    expect(router.state.location.search).toBe('?planner=1');
  });

  it('starts planning explicitly from the discussion and navigates to its canvas', async () => {
    renderNew('/new?project=p1');
    const chat = await screen.findByRole('region', { name: 'Chat with Atlas' });
    await within(chat).findByText(history[1]!.content);
    fireEvent.click(within(chat).getByRole('button', { name: 'Start planning' }));
    expect(await screen.findByRole('heading', { name: 'Planner canvas' })).toBeInTheDocument();
    expect(posts).toEqual([{ url: '/api/projects/p1/plan', body: undefined }]);
  });

  it('can skip a slow ongoing discussion but protects an unsent message from Start planning', async () => {
    detail.project.status = 'discussing';
    const { unmount } = renderNew('/new?project=p1');
    let chat = await screen.findByRole('region', { name: 'Chat with Atlas' });
    expect(within(chat).getByRole('button', { name: 'Skip discussion' })).toBeEnabled();
    fireEvent.click(within(chat).getByRole('button', { name: 'Skip discussion' }));
    expect(await screen.findByRole('heading', { name: 'Planner canvas' })).toBeInTheDocument();
    expect(posts[0]).toEqual({ url: '/api/projects/p1/plan', body: undefined });
    unmount();
    posts = [];
    detail.project.status = 'discussion';
    renderNew('/new?project=p1');
    chat = await screen.findByRole('region', { name: 'Chat with Atlas' });
    await within(chat).findByText(history[1]!.content);
    fireEvent.change(within(chat).getByRole('textbox', { name: 'Message to planner' }), {
      target: { value: 'Use email alerts' },
    });
    expect(within(chat).getByRole('button', { name: 'Start planning' })).toBeDisabled();
    expect(within(chat).getByText('Send your draft message first, or skip discussion.')).toBeInTheDocument();
    expect(posts).toHaveLength(0);
  });

  it('keeps attachments and selected settings with the saved brief', async () => {
    const { container } = renderNew();
    fillBrief();
    const document = new File(['Plan from my notes'], 'notes.md', { type: 'text/markdown' });
    Object.defineProperty(document, 'text', { value: async () => 'Plan from my notes' });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [document] } });
    await screen.findByText('notes.md');
    fireEvent.click(screen.getByText(/^Rules and budget/));
    fireEvent.change(screen.getByRole('textbox', { name: 'Weekly budget (USD)' }), {
      target: { value: '250' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Agents run on' }), { target: { value: 'codex' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await screen.findByRole('region', { name: 'Chat with Atlas' });
    expect(posts[0]).toEqual({
      url: '/api/projects',
      body: expect.objectContaining({
        brief: 'Build a garden planner.\n\n## Attached: notes.md\n\nPlan from my notes',
        settings: expect.objectContaining({
          weeklyBudgetUsd: 250,
          providers: expect.objectContaining({ planner: { provider: 'codex', model: '' } }),
        }),
      }),
    });
    expect(screen.getByText(/codex · Provider default/)).toBeInTheDocument();
  });

  it('keeps messages in discussion even when the user says to build something', async () => {
    const { router } = renderNew('/new?project=p1');
    const chat = await screen.findByRole('region', { name: 'Chat with Atlas' });
    await within(chat).findByText(history[1]!.content);
    fireEvent.change(within(chat).getByRole('textbox', { name: 'Message to planner' }), {
      target: { value: 'Build it with email alerts' },
    });
    fireEvent.click(within(chat).getByRole('button', { name: 'Send message' }));
    await within(chat).findByText('Build it with email alerts');
    expect(posts).toEqual([
      { url: '/api/projects/p1/plan/messages', body: { content: 'Build it with email alerts' } },
    ]);
    expect(router.state.location.pathname).toBe('/new');
    expect(router.state.location.search).toBe('?project=p1');
    expect(screen.queryByRole('heading', { name: 'Planner canvas' })).not.toBeInTheDocument();
  });
});
