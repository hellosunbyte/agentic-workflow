import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { TerminalStatus } from '@control-room/shared';
import { api } from '../../lib/api';
import { ChevronIcon, MaximiseIcon, SmallCloseIcon, SmallPlusIcon } from './icons';
import './TerminalDrawer.css';

// xterm.js is only downloaded when a terminal is first opened.
const TerminalView = lazy(() => import('./TerminalView'));

interface Tab {
  id: number;
  title: string;
  command?: string;
}

const MIN_HEIGHT = 140;
const DEFAULT_HEIGHT = 320;
const HEADER_HEIGHT = 38;
const HEIGHT_KEY = 'control-room.terminal.height';

const maxHeight = () => Math.max(MIN_HEIGHT, window.innerHeight - 80);
const clampHeight = (h: number) => Math.round(Math.min(maxHeight(), Math.max(MIN_HEIGHT, h)));

function savedHeight() {
  const saved = Number(localStorage.getItem(HEIGHT_KEY));
  return clampHeight(Number.isFinite(saved) && saved > 0 ? saved : DEFAULT_HEIGHT);
}

export const TERMINAL_DRAWER_ID = 'terminal-drawer';

export interface TerminalDrawerProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The space the drawer covers at the bottom of the window (0 when hidden). */
  onDockedHeight?(px: number): void;
}

/**
 * A VS Code-style bottom panel with terminal tabs. It stays mounted once opened, so shells keep
 * running while you navigate or hide the panel; closing a tab ends its shell.
 */
export function TerminalDrawer({ open, onOpenChange, onDockedHeight }: TerminalDrawerProps) {
  const [opened, setOpened] = useState(open);
  const [status, setStatus] = useState<TerminalStatus | 'loading' | 'unreachable'>('loading');
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [height, setHeight] = useState(savedHeight);
  const [collapsed, setCollapsed] = useState(false);
  const [maximised, setMaximised] = useState(false);
  const nextId = useRef(1);

  if (open && !opened) setOpened(true);

  const loadStatus = useCallback(async () => {
    setStatus('loading');
    try {
      setStatus(await api.get<TerminalStatus>('/api/terminal/status'));
    } catch {
      setStatus('unreachable');
    }
  }, []);

  useEffect(() => {
    if (opened) void loadStatus();
  }, [opened, loadStatus]);

  const enabled = typeof status === 'object' && status.enabled;

  const addTab = useCallback((title?: string, command?: string) => {
    const id = nextId.current++;
    setTabs((t) => [...t, { id, title: title ?? `Terminal ${id}`, command }]);
    setActiveId(id);
    setCollapsed(false);
  }, []);

  // The first time the drawer opens on an enabled server, start a shell.
  const started = useRef(false);
  useEffect(() => {
    if (open && enabled && !started.current) {
      started.current = true;
      if (tabs.length === 0) addTab();
    }
  }, [open, enabled, tabs.length, addTab]);

  const closeTab = (id: number) => {
    const rest = tabs.filter((t) => t.id !== id);
    setTabs(rest);
    if (activeId === id) setActiveId(rest.at(-1)?.id ?? null);
    if (rest.length === 0) {
      started.current = false;
      onOpenChange(false);
    }
  };

  const signIn = (title: string, command: string) => {
    if (!open) onOpenChange(true);
    addTab(title, command);
  };

  const docked = !open ? 0 : collapsed ? HEADER_HEIGHT : maximised ? window.innerHeight : height;
  useEffect(() => {
    onDockedHeight?.(docked);
  }, [docked, onDockedHeight]);

  useEffect(() => {
    localStorage.setItem(HEIGHT_KEY, String(height));
  }, [height]);

  const startDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = maximised ? window.innerHeight : height;
    setMaximised(false);
    setCollapsed(false);
    const move = (ev: globalThis.PointerEvent) => setHeight(clampHeight(startH + startY - ev.clientY));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('term-resizing');
    };
    document.body.classList.add('term-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const keyResize = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 80 : 20;
    if (e.key === 'ArrowUp') setHeight((h) => clampHeight(h + step));
    else if (e.key === 'ArrowDown') setHeight((h) => clampHeight(h - step));
    else if (e.key === 'Home') setHeight(MIN_HEIGHT);
    else if (e.key === 'End') setHeight(maxHeight());
    else return;
    e.preventDefault();
    setMaximised(false);
    setCollapsed(false);
  };

  if (!opened) return null;

  const cls = ['term-drawer', collapsed && 'collapsed', maximised && !collapsed && 'maximised']
    .filter(Boolean)
    .join(' ');

  return (
    <section
      id={TERMINAL_DRAWER_ID}
      className={cls}
      aria-label="Terminal"
      hidden={!open}
      style={{ height: collapsed || maximised ? undefined : height }}
    >
      {!collapsed && !maximised && (
        <div
          className="term-resize"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize terminal"
          aria-valuemin={MIN_HEIGHT}
          aria-valuemax={maxHeight()}
          aria-valuenow={height}
          tabIndex={0}
          onPointerDown={startDrag}
          onKeyDown={keyResize}
        />
      )}
      <header className="term-header">
        <div className="term-tabs" role="tablist" aria-label="Terminals">
          {tabs.map((tab) => (
            <div key={tab.id} className={`term-tab${tab.id === activeId ? ' active' : ''}`}>
              <button
                type="button"
                role="tab"
                id={`term-tab-${tab.id}`}
                aria-selected={tab.id === activeId}
                aria-controls={`term-panel-${tab.id}`}
                onClick={() => {
                  setActiveId(tab.id);
                  setCollapsed(false);
                }}
              >
                {tab.title}
              </button>
              <button
                type="button"
                className="term-icon"
                aria-label={`Close ${tab.title}`}
                title="Close (ends the shell)"
                onClick={() => closeTab(tab.id)}
              >
                <SmallCloseIcon size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="term-icon"
            aria-label="New terminal"
            title="New terminal"
            disabled={!enabled}
            onClick={() => addTab()}
          >
            <SmallPlusIcon />
          </button>
        </div>
        <div className="term-actions">
          <button
            type="button"
            className="term-btn"
            disabled={!enabled}
            aria-label="Sign in to Claude"
            title="Opens Claude Code in a new tab; then type /login"
            onClick={() => signIn('Claude sign-in', 'claude')}
          >
            <span className="term-long">Sign in to </span>
            Claude
          </button>
          <button
            type="button"
            className="term-btn"
            disabled={!enabled}
            aria-label="Sign in to Codex"
            title="Runs codex login in a new tab"
            onClick={() => signIn('Codex sign-in', 'codex login')}
          >
            <span className="term-long">Sign in to </span>
            Codex
          </button>
          <button
            type="button"
            className="term-btn"
            disabled={!enabled}
            aria-label="Sign in to Gemini"
            title="Opens Gemini CLI in a new tab; choose Sign in with Google"
            onClick={() => signIn('Gemini sign-in', 'gemini')}
          >
            <span className="term-long">Sign in to </span>
            Gemini
          </button>
          <button
            type="button"
            className="term-icon"
            aria-label={collapsed ? 'Expand terminal' : 'Collapse terminal'}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((c) => !c)}
          >
            <ChevronIcon up={collapsed} />
          </button>
          <button
            type="button"
            className="term-icon"
            aria-label={maximised ? 'Restore terminal size' : 'Maximise terminal'}
            aria-pressed={maximised}
            onClick={() => {
              setMaximised((m) => !m);
              setCollapsed(false);
            }}
          >
            <MaximiseIcon restore={maximised} />
          </button>
          <button
            type="button"
            className="term-icon"
            aria-label="Hide terminal"
            title="Hide (Ctrl+`); shells keep running"
            onClick={() => onOpenChange(false)}
          >
            <SmallCloseIcon />
          </button>
        </div>
      </header>
      <div className="term-body" hidden={collapsed}>
        {status === 'loading' && <p className="term-message">Checking the terminal…</p>}
        {status === 'unreachable' && (
          <div className="term-message" role="alert">
            <p>Can't reach the Control Room server.</p>
            <button type="button" className="term-btn" onClick={() => void loadStatus()}>
              Retry
            </button>
          </div>
        )}
        {typeof status === 'object' && !status.enabled && (
          <div className="term-message" role="alert">
            <p>
              <strong>The terminal is turned off on this server.</strong>
            </p>
            <p>{status.reason}</p>
          </div>
        )}
        {enabled && tabs.length === 0 && (
          <div className="term-message">
            <button type="button" className="term-btn" onClick={() => addTab()}>
              New terminal
            </button>
          </div>
        )}
        {enabled &&
          tabs.map((tab) => (
            <div
              key={tab.id}
              id={`term-panel-${tab.id}`}
              role="tabpanel"
              aria-labelledby={`term-tab-${tab.id}`}
              className="term-panel"
              hidden={tab.id !== activeId}
            >
              <Suspense fallback={<p className="term-message">Loading terminal…</p>}>
                <TerminalView
                  active={open && !collapsed && tab.id === activeId}
                  command={tab.command}
                  onClose={() => closeTab(tab.id)}
                />
              </Suspense>
            </div>
          ))}
      </div>
    </section>
  );
}
