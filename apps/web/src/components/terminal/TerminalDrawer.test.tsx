import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalStatus } from '@control-room/shared';
import { AppLayout } from '../../layouts/AppLayout';

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    loadAddon() {}
    attachCustomKeyEventHandler() {}
    open() {}
    onData() {
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    write() {}
    focus() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: unknown[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

let status: TerminalStatus;

beforeEach(() => {
  status = { enabled: true };
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body = url === '/api/terminal/status' ? status : { decisionsOpen: 0 };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function renderLayout() {
  const router = createMemoryRouter([
    { element: <AppLayout />, children: [{ path: '/', element: <p>Home</p> }] },
  ]);
  return render(<RouterProvider router={router} />);
}

const railButton = () =>
  within(screen.getByRole('navigation', { name: 'App' })).getByRole('button', { name: 'Terminal' });

describe('Terminal drawer', () => {
  it('toggles from the rail and with Ctrl+`', async () => {
    const user = userEvent.setup();
    renderLayout();
    expect(screen.queryByRole('region', { name: 'Terminal' })).not.toBeInTheDocument();
    expect(railButton()).toHaveAttribute('aria-expanded', 'false');

    await user.click(railButton());
    const drawer = await screen.findByRole('region', { name: 'Terminal' });
    expect(railButton()).toHaveAttribute('aria-expanded', 'true');
    expect(await within(drawer).findByRole('tab', { name: 'Terminal 1' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await vi.waitFor(() => expect(FakeSocket.all.length).toBeGreaterThan(0));
    expect(FakeSocket.all.at(-1)!.url).toMatch(/\/api\/terminal\?cols=80&rows=24$/);

    await user.click(railButton());
    expect(screen.queryByRole('region', { name: 'Terminal' })).not.toBeInTheDocument();
    expect(railButton()).toHaveAttribute('aria-expanded', 'false');

    fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true });
    expect(await screen.findByRole('region', { name: 'Terminal' })).toBeVisible();
    // Hiding keeps the shell: the tab is still there when it comes back.
    expect(screen.getByRole('tab', { name: 'Terminal 1' })).toBeInTheDocument();
  });

  it.each([
    ['Claude', 'claude'],
    ['Codex', 'codex login'],
    ['Gemini', 'gemini'],
  ])('types the %s sign-in command into a new tab once the shell is ready', async (provider, command) => {
    const user = userEvent.setup();
    renderLayout();
    await user.click(railButton());
    await screen.findByRole('tab', { name: 'Terminal 1' });
    await user.click(screen.getByRole('button', { name: `Sign in to ${provider}` }));
    expect(await screen.findByRole('tab', { name: `${provider} sign-in` })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await vi.waitFor(() => expect(FakeSocket.all.length).toBeGreaterThan(1));
    const socket = FakeSocket.all.at(-1)!;
    act(() => socket.receive({ type: 'ready', shell: '/bin/bash', cwd: '/home/me' }));
    expect(socket.sent).toContainEqual({ type: 'input', data: `${command}\r` });

    act(() => socket.onclose?.());
    expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: `Close ${provider} sign-in` }));
    expect(screen.queryByRole('tab', { name: `${provider} sign-in` })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Terminal 1' })).toHaveAttribute('aria-selected', 'true');
  });

  it('explains when the server has the terminal turned off', async () => {
    status = { enabled: false, reason: 'Set ENABLE_TERMINAL=1 to allow it.' };
    const user = userEvent.setup();
    renderLayout();
    await user.click(railButton());
    expect(await screen.findByText('Set ENABLE_TERMINAL=1 to allow it.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in to Codex' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Sign in to Gemini' })).toBeDisabled();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(FakeSocket.all).toHaveLength(0);
  });
});
