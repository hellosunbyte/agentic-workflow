import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlannerNotification } from '@control-room/shared';
import { PlannerNotifications } from './PlannerNotifications';

const resource = vi.hoisted(() => ({
  data: [] as PlannerNotification[],
  error: undefined as Error | undefined,
  loading: false,
  reload: vi.fn(async () => {}),
}));
vi.mock('../lib/live', () => ({ useResource: () => resource }));

const question: PlannerNotification = {
  id: 'plan-question-10',
  projectId: 'garden',
  projectName: 'Garden app',
  kind: 'question',
  message: 'Should weather alerts use email or push notifications?',
  createdAt: '2026-12-08T12:00:00.000Z',
};
const ready: PlannerNotification = {
  id: 'plan-ready-11',
  projectId: 'shop',
  projectName: 'Book shop',
  kind: 'ready',
  message: 'Your plan is ready to review.',
  createdAt: '2026-12-08T12:01:00.000Z',
};

beforeEach(() => {
  localStorage.clear();
  resource.data = [];
  resource.error = undefined;
  resource.loading = false;
  resource.reload.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

function Location() {
  const location = useLocation();
  return (
    <output aria-label="Current page">
      {location.pathname}
      {location.search}
    </output>
  );
}

function renderNotifications(initial = '/settings') {
  const page = () => (
    <MemoryRouter initialEntries={[initial]}>
      <PlannerNotifications />
      <Location />
    </MemoryRouter>
  );
  const rendered = render(page());
  return { ...rendered, update: () => rendered.rerender(page()) };
}

describe('Planner notifications', () => {
  it('shows a new question anywhere in the app and opens its planner conversation', async () => {
    const requestPermission = vi.fn();
    vi.stubGlobal('Notification', { requestPermission });
    const view = renderNotifications();
    expect(screen.getByRole('button', { name: 'Planner notifications' })).toBeInTheDocument();
    resource.data = [question];
    view.update();
    const toast = await screen.findByRole('status', { name: '' });
    expect(toast).toHaveTextContent('Your answer is needed');
    expect(toast).toHaveTextContent('Garden app');
    const link = within(toast).getByRole('link');
    expect(link).toHaveAttribute('href', '/projects/garden/canvas?planner=1');
    fireEvent.click(link);
    expect(screen.getByRole('status', { name: 'Current page' })).toHaveTextContent(
      '/projects/garden/canvas?planner=1',
    );
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('keeps a dismissed question actionable in the inbox and after a reload', async () => {
    resource.data = [question];
    const view = renderNotifications();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Dismiss planner notification for Garden app' }),
    );
    expect(screen.queryByText('Answer planner →')).not.toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: 'Planner notifications (1)' });
    fireEvent.click(trigger);
    const center = screen.getByRole('region', { name: 'Planner notifications' });
    expect(within(center).getByRole('link')).toHaveAttribute('href', '/projects/garden/canvas?planner=1');
    fireEvent.keyDown(center, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    view.unmount();
    renderNotifications();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Dismiss planner notification for Garden app' }),
      ).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Planner notifications (1)' }));
    expect(
      within(screen.getByRole('region', { name: 'Planner notifications' })).getByText(question.message),
    ).toBeInTheDocument();
  });

  it('shows ready notifications and removes resolved states without leaving stale toasts', async () => {
    const view = renderNotifications();
    resource.data = [ready];
    view.update();
    expect(await screen.findByText('Plan ready for review')).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/projects/shop/canvas?planner=1');
    resource.data = [];
    view.update();
    await waitFor(() => expect(screen.queryByText('Plan ready for review')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Planner notifications' }));
    expect(
      screen.getByText('You’re up to date. Planner questions and finished plans appear here.'),
    ).toBeInTheDocument();
  });

  it('retains every pending notification in the inbox even when compact toasts are limited', async () => {
    resource.data = [
      {
        ...question,
        id: 'plan-question-12',
        projectId: 'other',
        projectName: 'Other app',
        createdAt: '2026-12-08T12:02:00.000Z',
      },
      ready,
      question,
    ];
    renderNotifications();
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /Dismiss planner notification/ })).toHaveLength(2),
    );
    expect(
      screen.getByRole('button', { name: 'Dismiss planner notification for Other app' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Dismiss planner notification for Book shop' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Dismiss planner notification for Garden app' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Planner notifications (3)' }));
    expect(
      within(screen.getByRole('region', { name: 'Planner notifications' })).getAllByRole('link'),
    ).toHaveLength(3);
  });

  it('lets you retry notification failures from the permanent inbox control', () => {
    resource.error = new Error('Offline');
    renderNotifications();
    fireEvent.click(screen.getByRole('button', { name: 'Planner notifications' }));
    const center = screen.getByRole('region', { name: 'Planner notifications' });
    expect(within(center).getByRole('alert')).toHaveTextContent('Could not load planner notifications.');
    fireEvent.click(within(center).getByRole('button', { name: 'Try again' }));
    expect(resource.reload).toHaveBeenCalledTimes(1);
  });

  it.each(['discussion', 'error'] as const)(
    'keeps the current inline %s in the inbox without covering its composer with a toast',
    async (kind) => {
      resource.data = [{ ...question, kind }];
      renderNotifications('/new?project=garden');
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Planner notifications (1)' })).toBeInTheDocument(),
      );
      expect(
        screen.queryByRole('button', { name: 'Dismiss planner notification for Garden app' }),
      ).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Planner notifications (1)' }));
      const center = screen.getByRole('region', { name: 'Planner notifications' });
      expect(within(center).getByRole('link')).toHaveAttribute(
        'href',
        kind === 'discussion' ? '/new?project=garden' : '/projects/garden/canvas?planner=1',
      );
      expect(localStorage.getItem('control-room.planner.notifications.seen')).toContain(question.id);
    },
  );

  it.each(['discussion', 'error'] as const)(
    'removes an existing %s toast when you navigate into that inline discussion',
    async (kind) => {
      resource.data = [{ ...question, kind }];
      render(
        <MemoryRouter initialEntries={['/settings']}>
          <PlannerNotifications />
          <Link to="/new?project=garden">Resume garden</Link>
          <Link to="/settings">Settings</Link>
        </MemoryRouter>,
      );
      await screen.findByRole('button', { name: 'Dismiss planner notification for Garden app' });
      fireEvent.click(screen.getByRole('link', { name: 'Resume garden' }));
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Dismiss planner notification for Garden app' }),
        ).not.toBeInTheDocument(),
      );
      fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
      expect(
        screen.queryByRole('button', { name: 'Dismiss planner notification for Garden app' }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Planner notifications (1)' })).toBeInTheDocument();
    },
  );
});
