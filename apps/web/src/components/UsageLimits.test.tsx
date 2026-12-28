import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Agent, UsageLimit } from '@control-room/shared';
import { api } from '../lib/api';
import { UsageLimits } from './UsageLimits';

vi.mock('../lib/api', () => ({ api: { post: vi.fn() } }));

const agent = (id: string, name: string) => ({ id, name }) as Agent;
const agents = [agent('a1', 'Nova'), agent('a2', 'Rio'), agent('a3', 'Vera')];
const limit: UsageLimit = {
  id: 'claude',
  label: 'Claude',
  message: "You've hit your session limit",
  resetsAt: new Date().toISOString(),
  until: new Date().toISOString(),
  agentIds: ['a1', 'a2'],
};

beforeEach(() => vi.resetAllMocks());

it('shows nothing without a limit', () => {
  const { container } = render(<UsageLimits projectId="p" agents={agents} onRetry={vi.fn()} />);
  expect(container.innerHTML).toBe('');
});

it('names the paused agents and sends them back on request', async () => {
  const onRetry = vi.fn().mockResolvedValue(undefined);
  render(<UsageLimits projectId="p" limits={[limit]} agents={agents} onRetry={onRetry} />);
  expect(screen.getByText(/^Claude usage limit reached, resets/)).toBeTruthy();
  expect(screen.getByText('Nova and Rio are paused and will continue automatically.')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Try Claude again now' }));
  await waitFor(() => expect(onRetry).toHaveBeenCalled());
  expect(api.post).toHaveBeenCalledWith('/api/projects/p/usage-limits/retry', { limitId: 'claude' });
});

it('says why a retry was refused', async () => {
  vi.mocked(api.post).mockRejectedValue(new Error('This usage limit is already over'));
  render(
    <UsageLimits
      projectId="p"
      limits={[limit]}
      agents={agents}
      onRetry={vi.fn().mockResolvedValue(undefined)}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Try Claude again now' }));
  expect((await screen.findByRole('alert')).textContent).toBe('This usage limit is already over');
});
