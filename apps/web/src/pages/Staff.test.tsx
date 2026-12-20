import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Connection, StaffMember } from '@control-room/shared';
import { App } from '../App';

const now = new Date().toISOString();
const connection: Connection = {
  id: 'con1',
  name: 'OpenRouter',
  kind: 'openrouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  hasKey: true,
  keyHint: 'abcd',
  createdAt: now,
  updatedAt: now,
};
const ada: StaffMember = {
  id: 'stf1',
  name: 'Ada',
  role: 'developer',
  title: 'Frontend',
  engine: 'api',
  connectionId: 'con1',
  model: 'z/model',
  instructions: '# Rules\n\n- Write **tests**',
  githubAppId: null,
  projectIds: [],
  createdAt: now,
  updatedAt: now,
};

function mockApi(staff: StaffMember[] = [ada]) {
  const writes: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET') {
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        writes.push({ method: init.method, url, body });
        if (url === '/api/staff') return new Response(JSON.stringify({ ...ada, ...body, id: 'stf2' }));
        if (url === '/api/connections/test') return new Response(JSON.stringify({ ok: true, models: 2 }));
        return new Response(JSON.stringify({ ...connection, ...body }));
      }
      if (url === '/api/staff') return new Response(JSON.stringify(staff));
      if (url === '/api/connections') return new Response(JSON.stringify([connection]));
      if (url.startsWith('/api/connections/con1/models'))
        return new Response(
          JSON.stringify([
            { id: 'z/model', name: 'Zed', contextLength: 131072, tools: true },
            { id: 'y/no-tools', tools: false },
          ]),
        );
      if (url === '/api/projects') return new Response(JSON.stringify([]));
      if (url === '/api/overview') return new Response(JSON.stringify({ decisionsOpen: 0 }));
      return new Response('[]');
    }),
  );
  return writes;
}

afterEach(() => vi.unstubAllGlobals());

describe('Staff page', () => {
  it('lists members and previews their Markdown instructions', async () => {
    mockApi();
    render(<App initialPath="/staff" />);
    expect(await screen.findByRole('heading', { name: 'Ada', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Staff' })).toHaveClass('active');
    expect(screen.getByRole('button', { name: /^Ada.*Frontend/ })).toBeInTheDocument();
    expect(await screen.findByText(/Supports tool calling/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByRole('heading', { name: 'Rules' })).toBeInTheDocument();
    expect(screen.getByText('tests').tagName).toBe('STRONG');
  });

  it('creates a member on an API connection', async () => {
    const writes = mockApi([]);
    render(<App initialPath="/staff/members?member=new" />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Grace' } });
    fireEvent.click(screen.getByRole('radio', { name: /Reviewer/ }));
    const model = await screen.findByPlaceholderText(/vendor\/model-name/);
    fireEvent.change(model, { target: { value: 'y/no-tools' } });
    expect(await screen.findByText(/doesn’t list tool calling/)).toBeInTheDocument();
    fireEvent.change(model, { target: { value: 'z/model' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start from a template' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create member' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      method: 'POST',
      url: '/api/staff',
      body: { name: 'Grace', role: 'reviewer', engine: 'api', connectionId: 'con1', model: 'z/model' },
    });
    expect((writes[0]!.body as { instructions: string }).instructions).toContain('# How I review');
  });
});

describe('GitHub identity of a member', () => {
  it('only leaves to create an App once the member is saved', async () => {
    mockApi();
    render(<App initialPath="/staff/members?member=stf1" />);
    expect(await screen.findByRole('link', { name: 'Create GitHub App' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Ada L' } });
    expect(screen.getByRole('button', { name: 'Create GitHub App' })).toBeDisabled();
    expect(screen.getByText('Save your changes first.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /New member/ }));
    expect(await screen.findByText(/Create the member first/)).toBeInTheDocument();
  });

  it('still edits members when GitHub Apps can’t be listed, keeping their App', async () => {
    const writes = mockApi([{ ...ada, githubAppId: 'gha1' }]);
    const working = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url === '/api/github-apps'
        ? new Response(JSON.stringify({ error: 'Broken' }), { status: 500 })
        : working(url, init),
    );
    render(<App initialPath="/staff/members?member=stf1" />);
    expect(await screen.findByRole('heading', { name: 'Ada', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load GitHub Apps');
    expect(screen.getByRole('combobox', { name: /Acts as/ })).toHaveValue('gha1');
    fireEvent.click(screen.getByRole('button', { name: 'Save member' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toMatchObject({ githubAppId: 'gha1' });
  });
});

describe('Connections page', () => {
  it('shows saved keys only by their last characters and adds a connection', async () => {
    const writes = mockApi();
    render(<App initialPath="/staff/connections" />);
    expect(await screen.findByText('Key ••••abcd · Used by Ada')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Add connection/ })[0]!);
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Provider' }), {
      target: { value: 'nvidia' },
    });
    expect(within(dialog).getByRole('textbox', { name: /API base URL/ })).toHaveValue(
      'https://integrate.api.nvidia.com/v1',
    );
    fireEvent.change(within(dialog).getByLabelText(/API key/), { target: { value: 'nvapi-123' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test connection' }));
    expect(await within(dialog).findByText(/2 models available/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add connection' }));
    await waitFor(() => expect(writes.some((w) => w.url === '/api/connections')).toBe(true));
    expect(writes.find((w) => w.url === '/api/connections')!.body).toEqual({
      name: 'NVIDIA Build (NIM)',
      kind: 'nvidia',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      apiKey: 'nvapi-123',
    });
  });
});
