import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DefaultAgent, GitHubApp } from '@control-room/shared';
import { App } from '../App';

const now = new Date().toISOString();
const githubApp: GitHubApp = {
  id: 'gha1',
  appId: '42',
  name: 'Acme Dev',
  slug: 'acme-dev',
  url: 'https://github.com/apps/acme-dev',
  owner: 'acme',
  createdAt: now,
  updatedAt: now,
};

function mockApi() {
  const writes: { method: string; url: string; body: unknown }[] = [];
  const defaults: DefaultAgent[] = [
    { role: 'planner', name: 'Atlas', githubAppId: null, projectIds: [] },
    { role: 'developer', name: 'Nova', githubAppId: 'gha1', projectIds: [] },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (v: unknown) => new Response(JSON.stringify(v));
      if (init?.method && init.method !== 'GET') {
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        writes.push({ method: init.method, url, body });
        if (url === '/api/github-apps/manifest')
          return json({ action: 'https://github.com/settings/apps/new?state=s', manifest: { name: 'x' } });
        if (url.endsWith('/test'))
          return json({ ok: true, accounts: ['me'], missingRepos: ['me/repo'], missingPermissions: [] });
        if (url === '/api/staff/defaults') defaults[0] = { ...defaults[0]!, githubAppId: body.githubAppId };
        return json({});
      }
      if (url === '/api/staff/defaults') return json(defaults);
      if (url === '/api/github-apps') return json([githubApp]);
      if (url === '/api/settings') return json({ github: { mode: 'live', tokenConfigured: true } });
      if (url === '/api/overview') return json({ decisionsOpen: 0 });
      return json([]);
    }),
  );
  return writes;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Default agents in Staff', () => {
  it('lists them and connects one to a GitHub App', async () => {
    const writes = mockApi();
    render(<App initialPath="/staff/members" />);
    expect(await screen.findByRole('button', { name: /Nova Default.*acme-dev\[bot\]/ })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Atlas', level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    const select = screen.getByRole('combobox', { name: /Acts as/ });
    fireEvent.change(select, { target: { value: 'gha1' } });
    await waitFor(() => expect(select).toHaveValue('gha1'));
    expect(writes).toEqual([
      {
        method: 'PUT',
        url: '/api/staff/defaults',
        body: { role: 'planner', name: 'Atlas', githubAppId: 'gha1' },
      },
    ]);
  });
});

describe('GitHub Apps page', () => {
  it('shows who uses an App and what a test found', async () => {
    mockApi();
    render(<App initialPath="/staff/github" />);
    expect(await screen.findByText(/Used by Nova/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText(/Not installed on me\/repo/)).toBeInTheDocument();
  });

  it('sends a new App to GitHub for the agent it was opened from', async () => {
    const writes = mockApi();
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    render(<App initialPath="/staff/github?add=1&role=reviewer&name=Sage" />);
    const dialog = await screen.findByRole('dialog', { name: 'GitHub App for Sage' });
    expect(within(dialog).getByRole('checkbox', { name: 'Reviewer' })).toBeChecked();
    fireEvent.change(within(dialog).getByRole('textbox', { name: /App name/ }), {
      target: { value: 'acme-reviewer' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue on GitHub' }));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(writes[0]!.body).toMatchObject({
      name: 'acme-reviewer',
      roles: ['reviewer'],
      assignTo: { role: 'reviewer', name: 'Sage' },
    });
  });
});
