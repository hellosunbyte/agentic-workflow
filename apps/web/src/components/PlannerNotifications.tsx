import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { PlannerNotification } from '@control-room/shared';
import { plainText } from '../lib/format';
import { useResource } from '../lib/live';
import { BellIcon, CloseIcon } from './icons';
import './PlannerNotifications.css';

const SEEN_KEY = 'control-room.planner.notifications.seen';

function readSeen(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]');
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

const label = (kind: PlannerNotification['kind']) =>
  kind === 'question'
    ? 'Your answer is needed'
    : kind === 'discussion'
      ? 'Your planner has ideas to discuss'
      : kind === 'ready'
        ? 'Plan ready for review'
        : 'Planning needs attention';
const target = (notification: PlannerNotification) =>
  notification.kind === 'discussion'
    ? `/new?project=${notification.projectId}`
    : `/projects/${notification.projectId}/canvas?planner=1`;

/** All notifications stay actionable in the inbox; dismissing only hides a toast. */
export function PlannerNotifications() {
  const location = useLocation();
  const activeDiscussion =
    location.pathname === '/new' ? new URLSearchParams(location.search).get('project') : null;
  const { data, error, loading, reload } = useResource<PlannerNotification[]>('/api/planner/notifications');
  const notifications = Array.isArray(data) ? data : [];
  const [open, setOpen] = useState(false);
  const [toasts, setToasts] = useState<PlannerNotification[]>([]);
  const seen = useRef<Set<string>>(readSeen());
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!Array.isArray(data)) return;
    const fresh = data.filter((notification) => !seen.current.has(notification.id));
    for (const notification of fresh) seen.current.add(notification.id);
    if (fresh.length) {
      try {
        localStorage.setItem(SEEN_KEY, JSON.stringify([...seen.current].slice(-500)));
      } catch {
        /* Storage is optional. */
      }
    }
    setToasts((current) => {
      const visible = new Set([...current, ...fresh].map((item) => item.id));
      // The API returns newest first; keep the most recent questions visible.
      return data
        .filter(
          (item) =>
            visible.has(item.id) &&
            !((item.kind === 'discussion' || item.kind === 'error') && item.projectId === activeDiscussion),
        )
        .slice(0, 2);
    });
  }, [data, activeDiscussion]);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onClick = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const dismiss = (id: string) => setToasts((current) => current.filter((item) => item.id !== id));
  const visit = (id: string) => {
    dismiss(id);
    setOpen(false);
  };

  return (
    <div className="planner-notifications" ref={root}>
      {!open &&
        toasts.map((notification) => (
          <div className={`planner-toast ${notification.kind}`} role="status" key={notification.id}>
            <Link
              className="planner-notification-link"
              to={target(notification)}
              onClick={() => visit(notification.id)}
            >
              <strong>{label(notification.kind)}</strong>
              <span className="planner-notification-project">{notification.projectName}</span>
              <span className="planner-notification-copy">{plainText(notification.message)}</span>
              <span className="planner-notification-action">
                {notification.kind === 'question' ? 'Answer planner →' : 'Open planner →'}
              </span>
            </Link>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Dismiss planner notification for ${notification.projectName}`}
              onClick={() => dismiss(notification.id)}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        ))}
      {open && (
        <section
          className="planner-notification-center"
          aria-label="Planner notifications"
          tabIndex={-1}
          ref={panel}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setOpen(false);
              trigger.current?.focus();
            }
          }}
        >
          <div className="planner-notification-head">
            <h2>Planner notifications</h2>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close planner notifications"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <CloseIcon size={14} />
            </button>
          </div>
          {loading && <p className="planner-notification-empty">Loading…</p>}
          {error && (
            <div className="planner-notification-error error-banner" role="alert">
              Could not load planner notifications.{' '}
              <button type="button" className="btn ghost sm" onClick={() => void reload()}>
                Try again
              </button>
            </div>
          )}
          {!loading && !error && notifications.length === 0 && (
            <p className="planner-notification-empty">
              You’re up to date. Planner questions and finished plans appear here.
            </p>
          )}
          <ul className="plain">
            {notifications.map((notification) => (
              <li key={notification.id}>
                <Link
                  className={`planner-notification-item ${notification.kind}`}
                  to={target(notification)}
                  onClick={() => visit(notification.id)}
                >
                  <span className="planner-notification-project">{notification.projectName}</span>
                  <strong>{label(notification.kind)}</strong>
                  <span className="planner-notification-copy">{plainText(notification.message)}</span>
                  <span className="planner-notification-action">
                    {notification.kind === 'question' ? 'Answer planner →' : 'Open planner →'}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <button
        ref={trigger}
        type="button"
        className={`planner-notification-trigger${notifications.length ? ' has-updates' : ''}`}
        aria-label={`Planner notifications${notifications.length ? ` (${notifications.length})` : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <BellIcon size={16} />
        <span>Planner</span>
        {notifications.length > 0 && (
          <span className="planner-notification-count">{notifications.length}</span>
        )}
      </button>
    </div>
  );
}
