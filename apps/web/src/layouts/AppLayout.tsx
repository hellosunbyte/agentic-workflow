import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, Outlet } from 'react-router';
import type { Overview } from '@control-room/shared';
import { Rail } from '../components/Rail';
import { CloseIcon } from '../components/icons';
import { PlannerNotifications } from '../components/PlannerNotifications';
import { TerminalDrawer } from '../components/terminal/TerminalDrawer';
import { isTerminalShortcut } from '../components/terminal/shortcut';
import { useResource } from '../lib/live';

export function AppLayout() {
  const { data } = useResource<Overview>('/api/overview');
  const waiting = data?.decisionsOpen ?? 0;
  const seen = useRef<number | null>(null);
  const [toast, setToast] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalHeight, setTerminalHeight] = useState(0);

  // Ctrl+` toggles the terminal from anywhere, including from inside it (capture phase).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isTerminalShortcut(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setTerminalOpen((o) => !o);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // Tell you when a new decision arrives, wherever you are in the app.
  useEffect(() => {
    if (!data) return;
    if (seen.current !== null && waiting > seen.current) setToast(true);
    if (waiting === 0) setToast(false);
    seen.current = waiting;
  }, [data, waiting]);

  return (
    <div
      className={terminalHeight > 0 ? 'app terminal-docked' : 'app'}
      style={{ '--terminal-docked-height': `${terminalHeight}px` } as CSSProperties}
    >
      <Rail
        decisionsWaiting={waiting}
        terminalOpen={terminalOpen}
        onToggleTerminal={() => setTerminalOpen((o) => !o)}
      />
      <div className="main">
        <Outlet />
      </div>
      <TerminalDrawer open={terminalOpen} onOpenChange={setTerminalOpen} onDockedHeight={setTerminalHeight} />
      <div className="app-notifications">
        {toast && (
          <div className="toast" role="status">
            <span className="status-dot" style={{ background: 'var(--attention)' }} />
            <span>A new decision is waiting on you{waiting > 1 ? ` (${waiting} open)` : ''}.</span>
            <Link className="btn primary sm" to="/decisions" onClick={() => setToast(false)}>
              Open
            </Link>
            <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setToast(false)}>
              <CloseIcon size={14} />
            </button>
          </div>
        )}
        <PlannerNotifications />
      </div>
    </div>
  );
}
