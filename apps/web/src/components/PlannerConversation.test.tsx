import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, type AppEvent, type PlanMessage, type ProjectDetail } from '@control-room/shared';
import { PlannerConversation } from './PlannerConversation';
import { LiveProvider, useResource } from '../lib/live';

const now = '2026-12-07T12:00:00.000Z';
const message = (id: string, role: PlanMessage['role'], content: string): PlanMessage => ({
  id,
  projectId: 'p1',
  role,
  content,
  createdAt: now,
});
const event = (id: number, type: string, text = type): AppEvent => ({
  id,
  type,
  message: text,
  projectId: 'p1',
  agentId: 'a1',
  taskId: null,
  at: now,
});

function projectDetail(status: ProjectDetail['project']['status'] = 'plan_review'): ProjectDetail {
  return {
    project: {
      id: 'p1',
      name: 'Launch a garden app',
      brief: 'Help people grow vegetables.',
      repo: 'owner/garden',
      baseBranch: 'main',
      status,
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
    milestones: [{ id: 'm1', projectId: 'p1', title: 'First release', position: 0 }],
    tasks: [
      {
        id: 't1',
        projectId: 'p1',
        milestoneId: 'm1',
        issueNumber: null,
        title: 'Create planting calendar',
        body: 'Start with seasonal crops.',
        acceptanceCriteria: ['Shows planting dates'],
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
    decisions: [],
    events: [event(1, 'plan.ready')],
  };
}

let history: PlanMessage[];
let getError: string | undefined;
let postError: string | undefined;
let posts: { url: string; body: unknown }[];

beforeEach(() => {
  history = [message('m1', 'assistant', 'I drafted the first release. What would you like to change?')];
  getError = undefined;
  postError = undefined;
  posts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { content: string };
        posts.push({ url, body });
        if (postError) return new Response(JSON.stringify({ error: postError }), { status: 409 });
        if (url.endsWith('/messages')) history = [...history, message('m2', 'user', body.content)];
        return new Response(JSON.stringify({ status: 'planning' }), { status: 202 });
      }
      if (getError) return new Response(JSON.stringify({ error: getError }), { status: 500 });
      return new Response(JSON.stringify(history));
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function banner(detail = projectDetail()) {
  const view = (value: ProjectDetail) => (
    <MemoryRouter>
      <PlannerConversation detail={value} />
    </MemoryRouter>
  );
  const rendered = render(view(detail));
  return { ...rendered, update: (value: ProjectDetail) => rendered.rerender(view(value)) };
}

async function openChat() {
  fireEvent.click(screen.getByRole('button', { name: 'Chat with planner' }));
  const dialog = screen.getByRole('dialog', { name: 'Chat with Atlas' });
  await within(dialog).findByText(history[0]!.content);
  return dialog;
}

describe('Planner conversation', () => {
  it('lets you stop an active planner turn', async () => {
    banner(projectDetail('planning'));
    const dialog = await openChat();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop planner' }));
    await waitFor(() => expect(posts).toContainEqual({ url: '/api/projects/p1/plan/stop', body: {} }));
  });

  it('shows publication progress without implying that the planner is writing or accepting edits', async () => {
    banner(projectDetail('publishing'));
    const dialog = await openChat();
    expect(within(dialog).getByText('Publishing approved tasks…')).toBeInTheDocument();
    expect(within(dialog).queryByText('Atlas is thinking…')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Approve plan' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Regenerate' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Download plan .md' })).toBeInTheDocument();
    expect(posts).toHaveLength(0);
  });

  it('replaces the waiting spinner with the saved plan when the completion event is missed', async () => {
    let detail = projectDetail('plan_waiting');
    history = [message('question', 'assistant', 'Should alerts use email or push notifications?')];
    vi.stubGlobal('EventSource', undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { content: string };
          posts.push({ url, body });
          history = [...history, message('answer', 'user', body.content)];
          detail = { ...detail, project: { ...detail.project, status: 'planning' } };
          return new Response(JSON.stringify({ status: 'planning' }), { status: 202 });
        }
        return new Response(JSON.stringify(url.endsWith('/messages') ? history : detail));
      }),
    );
    function ConnectedChat() {
      const { data, reload } = useResource<ProjectDetail>('/api/projects/p1');
      return data ? <PlannerConversation detail={data} showTrigger={false} onProjectChange={reload} /> : null;
    }
    vi.useFakeTimers();
    try {
      await act(async () => {
        render(
          <LiveProvider>
            <MemoryRouter initialEntries={['/projects/p1/canvas?planner=1']}>
              <ConnectedChat />
            </MemoryRouter>
          </LiveProvider>,
        );
      });
      const dialog = screen.getByRole('dialog');
      await act(async () => {
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Message to planner' }), {
          target: { value: 'Use email' },
        });
        fireEvent.submit(within(dialog).getByRole('form', { name: 'Message planner' }));
      });
      expect(within(dialog).getByText('Atlas is thinking…')).toBeInTheDocument();
      expect(within(dialog).getByText('Planning is in progress.')).toBeInTheDocument();
      expect(within(dialog).queryByText('The planner is paused until you answer.')).not.toBeInTheDocument();
      // The model finishes on the server, but no stream event reaches this browser.
      detail = {
        ...detail,
        project: { ...detail.project, status: 'plan_review' },
        events: [event(4, 'plan.ready')],
      };
      history = [...history, message('ready', 'assistant', 'The plan is ready with email alerts.')];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000);
      });
      expect(within(dialog).getByText('The plan is ready with email alerts.')).toBeInTheDocument();
      expect(within(dialog).queryByText('Atlas is thinking…')).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Approve plan' })).toBeEnabled();
      expect(posts).toHaveLength(1);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it('opens persisted history beside plan actions and restores focus on close', async () => {
    banner();
    const dialog = await openChat();
    const download = within(dialog).getByRole('link', { name: 'Download plan .md' });
    expect(download).toHaveAttribute('href', '/api/projects/p1/plan.md');
    expect(download).toHaveAttribute('download');
    expect(within(dialog).getByRole('log', { name: 'Planning conversation' })).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Message to planner' })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chat with planner' })).toHaveFocus();
  });

  it('sends feedback once, blocks approval until the reply, and refreshes on a fast completed turn', async () => {
    const detail = projectDetail();
    const view = banner(detail);
    const dialog = await openChat();
    const composer = within(dialog).getByRole('textbox', { name: 'Message to planner' });
    fireEvent.change(composer, { target: { value: '  Add weather alerts to the first release  ' } });
    fireEvent.submit(within(dialog).getByRole('form', { name: 'Message planner' }));
    fireEvent.submit(within(dialog).getByRole('form', { name: 'Message planner' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      url: '/api/projects/p1/plan/messages',
      body: { content: 'Add weather alerts to the first release' },
    });
    expect(screen.getByRole('button', { name: 'Approve plan' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeDisabled();
    await within(dialog).findByText('Add weather alerts to the first release');
    expect(composer).toHaveValue('');
    expect(composer).toBeDisabled();

    history = [...history, message('m3', 'assistant', 'I added weather alerts and updated the draft.')];
    // The server can complete before the browser observes a separate planning state.
    view.update({ ...detail, events: [event(3, 'plan.ready'), ...detail.events] });
    await within(dialog).findByText('I added weather alerts and updated the draft.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve plan' })).toBeEnabled());
    expect(composer).toBeEnabled();
    expect(posts).toHaveLength(1);
  });

  it('keeps your unsent message when the request fails so you can retry', async () => {
    postError = 'Already planning';
    banner();
    const dialog = await openChat();
    const composer = within(dialog).getByRole('textbox', { name: 'Message to planner' });
    fireEvent.change(composer, { target: { value: 'Why do we need a database?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send message' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Already planning');
    expect(composer).toHaveValue('Why do we need a database?');
    expect(within(dialog).getByRole('button', { name: 'Send message' })).toBeEnabled();
    postError = undefined;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(posts).toHaveLength(2));
  });

  it('shows history load errors and retries before allowing a message', async () => {
    getError = 'Storage unavailable';
    banner();
    fireEvent.click(screen.getByRole('button', { name: 'Chat with planner' }));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Storage unavailable');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Message to planner' }), {
      target: { value: 'Make it smaller' },
    });
    expect(within(dialog).getByRole('button', { name: 'Send message' })).toBeDisabled();
    getError = undefined;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await within(dialog).findByText(history[0]!.content);
    expect(within(dialog).getByRole('button', { name: 'Send message' })).toBeEnabled();
  });

  it('keeps keyboard focus inside chat while planning and prevents new messages', async () => {
    banner(projectDetail('planning'));
    const dialog = await openChat();
    expect(dialog).toHaveFocus();
    expect(within(dialog).getByRole('textbox', { name: 'Message to planner' })).toBeDisabled();
    expect(within(dialog).getByText('Atlas is thinking…')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Waiting for planner…' })).toBeDisabled();
  });

  it('shows a failed revision without discarding the draft or trapping the composer', async () => {
    const detail = projectDetail();
    const view = banner(detail);
    const dialog = await openChat();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Message to planner' }), {
      target: { value: 'Add alerts' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send message' }));
    await within(dialog).findByText('Add alerts');
    view.update({ ...detail, events: [event(4, 'plan.failed', 'Provider unavailable'), ...detail.events] });
    await waitFor(() =>
      expect(within(dialog).getByRole('textbox', { name: 'Message to planner' })).toBeEnabled(),
    );
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Provider unavailable Your existing draft is unchanged.',
    );
    expect(screen.getByRole('button', { name: 'Approve plan' })).toBeEnabled();
    expect(screen.getAllByRole('link', { name: 'Download plan .md' })).toHaveLength(1);
  });

  it('keeps approved conversations readable with a plan download and no message form', async () => {
    render(
      <MemoryRouter>
        <PlannerConversation detail={projectDetail('active')} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Plan conversation' }));
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByText(history[0]!.content);
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
    expect(
      within(dialog).getByText('This conversation is read-only after plan approval.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Download plan .md' })).toHaveAttribute(
      'href',
      '/api/projects/p1/plan.md',
    );
  });

  it('shows the brief and a question, then sends your answer before allowing approval', async () => {
    const detail = projectDetail('plan_waiting');
    history = [
      { ...message('brief', 'user', detail.project.brief), kind: 'brief' },
      message('question', 'assistant', 'Should weather alerts use email or push notifications?'),
    ];
    const view = banner(detail);
    const dialog = await openChat();
    expect(within(dialog).getByText('Project brief')).toBeInTheDocument();
    expect(within(dialog).getByText('Atlas needs your answer')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Approve plan' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Regenerate' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Generate plan' })).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Message to planner' }), {
      target: { value: 'Use email notifications' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send answer' }));
    await within(dialog).findByText('Use email notifications');
    expect(posts).toEqual([
      { url: '/api/projects/p1/plan/messages', body: { content: 'Use email notifications' } },
    ]);
    expect(within(dialog).getByRole('textbox', { name: 'Message to planner' })).toBeDisabled();
    history = [...history, message('ready', 'assistant', 'The plan is ready with email alerts.')];
    view.update({
      ...detail,
      project: { ...detail.project, status: 'plan_review' },
      events: [event(4, 'plan.ready')],
    });
    await within(dialog).findByText('The plan is ready with email alerts.');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Approve plan' })).toBeEnabled());
  });

  it('opens from a planner URL without rendering another trigger and preserves other parameters on close', async () => {
    function Location() {
      return <output aria-label="Current location">{useLocation().search}</output>;
    }
    render(
      <MemoryRouter initialEntries={['/projects/p1/canvas?filter=planned&planner=1']}>
        <PlannerConversation detail={projectDetail()} showTrigger={false} />
        <Location />
      </MemoryRouter>,
    );
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByText(history[0]!.content);
    expect(screen.queryByRole('button', { name: 'Chat with planner' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close planner chat' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Current location' })).toHaveTextContent('?filter=planned');
  });

  it('generates the initial plan and refreshes project state through its callback', async () => {
    const reloadProject = vi.fn(async () => {});
    render(
      <MemoryRouter initialEntries={['/projects/p1/canvas?planner=1']}>
        <PlannerConversation
          detail={projectDetail('draft')}
          showTrigger={false}
          onProjectChange={reloadProject}
        />
      </MemoryRouter>,
    );
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByText(history[0]!.content);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate plan' }));
    await waitFor(() => expect(reloadProject).toHaveBeenCalledTimes(1));
    expect(posts).toEqual([{ url: '/api/projects/p1/plan', body: {} }]);
    expect(within(dialog).getByRole('button', { name: 'Generate plan' })).toBeDisabled();
  });

  it('approves only the ready plan and refreshes project state', async () => {
    const reloadProject = vi.fn(async () => {});
    render(
      <MemoryRouter initialEntries={['/projects/p1/canvas?planner=1']}>
        <PlannerConversation detail={projectDetail()} showTrigger={false} onProjectChange={reloadProject} />
      </MemoryRouter>,
    );
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByText(history[0]!.content);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve plan' }));
    await waitFor(() => expect(reloadProject).toHaveBeenCalledTimes(1));
    expect(posts).toEqual([{ url: '/api/projects/p1/plan/approve', body: {} }]);
  });
});
