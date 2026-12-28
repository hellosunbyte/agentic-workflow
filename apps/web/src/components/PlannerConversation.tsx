import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router';
import type { AppEvent, PlanMessage, ProjectDetail } from '@control-room/shared';
import { api } from '../lib/api';
import { useResource } from '../lib/live';
import { CloseIcon, Spinner } from './icons';
import './PlannerConversation.css';

export function PlannerConversation({
  detail,
  disabled = false,
  showTrigger = true,
  onPendingChange,
  onProjectChange,
  presentation = 'modal',
  onPlanningStarted,
}: {
  detail: ProjectDetail;
  disabled?: boolean;
  showTrigger?: boolean;
  onPendingChange?(pending: boolean): void;
  onProjectChange?(): Promise<void>;
  presentation?: 'modal' | 'inline';
  onPlanningStarted?(): void;
}) {
  const [params, setParams] = useSearchParams();
  const open = params.get('planner') === '1';
  const trigger = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) previousFocus.current = document.activeElement as HTMLElement | null;
  wasOpen.current = open;
  const approved = detail.project.status === 'active' || detail.project.status === 'done';
  const setOpen = (value: boolean) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set('planner', '1');
        else next.delete('planner');
        return next;
      },
      { replace: true },
    );
  const close = () => {
    setOpen(false);
    (trigger.current ?? previousFocus.current)?.focus();
  };

  if (presentation === 'inline')
    return (
      <PlannerChat
        key={detail.project.id}
        detail={detail}
        onClose={() => {}}
        onPendingChange={onPendingChange}
        onProjectChange={onProjectChange}
        presentation="inline"
        onPlanningStarted={onPlanningStarted}
      />
    );

  return (
    <>
      {showTrigger && (
        <button
          ref={trigger}
          type="button"
          className="btn ghost"
          disabled={disabled}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          {approved ? 'Plan conversation' : 'Chat with planner'}
        </button>
      )}
      {open && (
        <PlannerChat
          key={detail.project.id}
          detail={detail}
          onClose={close}
          onPendingChange={onPendingChange}
          onProjectChange={onProjectChange}
          presentation="modal"
          onPlanningStarted={onPlanningStarted}
        />
      )}
    </>
  );
}

function PlannerChat({
  detail,
  onClose,
  onPendingChange,
  onProjectChange,
  presentation,
  onPlanningStarted,
}: {
  detail: ProjectDetail;
  onClose(): void;
  onPendingChange?: (pending: boolean) => void;
  onProjectChange?: () => Promise<void>;
  presentation: 'modal' | 'inline';
  onPlanningStarted?: () => void;
}) {
  const { project, agents, tasks, events } = detail;
  const endpoint = `/api/projects/${project.id}/plan/messages`;
  const { data: messages, error: loadError, loading, reload } = useResource<PlanMessage[]>(endpoint);
  const [content, setContent] = useState('');
  const [error, setError] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const actionInFlight = useRef(false);
  const sending = useRef(false);
  const beforeSend = useRef({ assistantId: '', eventId: 0 });
  const lastEventId = useRef(events[0]?.id);
  const dialog = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const planner = agents.find((a) => a.role === 'planner')?.name ?? 'Planner';
  const approved = project.status === 'active' || project.status === 'done';
  const publishing = project.status === 'publishing';
  const needsAnswer = project.status === 'plan_waiting';
  const ready = project.status === 'plan_review';
  const discussion = project.status === 'discussion' || project.status === 'discussing';
  const inline = presentation === 'inline';
  const pending = waiting || project.status === 'planning' || project.status === 'discussing';
  const lastAssistant = messages
    ?.slice()
    .reverse()
    .find((m) => m.role === 'assistant');
  const isFailure = (e?: AppEvent) => e?.type === 'plan.failed' || !!e?.type.startsWith('plan.limited');
  const lastFailure = events.find(isFailure);
  const latestPlanEvent = events.find((e) => e.type.startsWith('plan.'));
  const failed = isFailure(latestPlanEvent) ? latestPlanEvent : undefined;

  useEffect(() => {
    if (lastEventId.current === events[0]?.id) return;
    lastEventId.current = events[0]?.id;
    void reload();
  }, [events, reload]);

  useEffect(() => {
    if (!waiting) return;
    if (
      (lastAssistant && lastAssistant.id !== beforeSend.current.assistantId) ||
      (lastFailure && lastFailure.id > beforeSend.current.eventId)
    ) {
      setWaiting(false);
    }
  }, [waiting, lastAssistant, lastFailure]);

  useEffect(() => {
    if (project.status === 'plan_waiting') setWaiting(false);
  }, [project.status]);

  useEffect(() => {
    onPendingChange?.(pending || publishing);
    return () => onPendingChange?.(false);
  }, [pending, publishing, onPendingChange]);

  useEffect(() => {
    if (inline) return;
    if (approved || publishing || pending || actionBusy) dialog.current?.focus();
    else composer.current?.focus();
  }, [approved, publishing, pending, actionBusy, inline]);

  useEffect(() => {
    const el = thread.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, pending]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = content.trim();
    if (
      !text ||
      text.length > 5000 ||
      pending ||
      actionBusy ||
      publishing ||
      approved ||
      loading ||
      loadError ||
      sending.current
    )
      return;
    sending.current = true;
    beforeSend.current = { assistantId: lastAssistant?.id ?? '', eventId: events[0]?.id ?? 0 };
    setWaiting(true);
    setError(undefined);
    try {
      await api.post(endpoint, { content: text });
      setContent('');
      await Promise.all([reload(), onProjectChange?.()]);
    } catch (e) {
      setError((e as Error).message);
      setWaiting(false);
    } finally {
      sending.current = false;
    }
  };

  const planAction = async (path: 'plan' | 'plan/approve') => {
    if (actionInFlight.current || (pending && !discussion) || approved || publishing || needsAnswer) return;
    actionInFlight.current = true;
    setActionBusy(true);
    setError(undefined);
    if (path === 'plan') {
      beforeSend.current = { assistantId: lastAssistant?.id ?? '', eventId: events[0]?.id ?? 0 };
      setWaiting(true);
    }
    try {
      await api.post(`/api/projects/${project.id}/${path}`);
      if (path === 'plan' && onPlanningStarted) {
        onPlanningStarted();
        return;
      }
      await onProjectChange?.();
      await reload();
    } catch (e) {
      setError((e as Error).message);
      if (path === 'plan') setWaiting(false);
    } finally {
      actionInFlight.current = false;
      setActionBusy(false);
    }
  };

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'Tab') {
      const controls = dialog.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], textarea:not(:disabled), [tabindex="0"]',
      );
      if (!controls?.length) return;
      const first = controls[0]!;
      const last = controls[controls.length - 1]!;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const chat = (
    <div
      className={`planner-chat${inline ? ' planner-chat-inline' : ''}`}
      role={inline ? 'region' : 'dialog'}
      aria-modal={inline ? undefined : true}
      aria-labelledby="planner-chat-title"
      aria-describedby="planner-chat-description"
      ref={dialog}
      tabIndex={inline ? undefined : -1}
      onKeyDown={inline ? undefined : keyDown}
    >
      <header className="planner-chat-head">
        <div>
          <span className="planner-chat-eyebrow">{project.name}</span>
          <h2 id="planner-chat-title">Chat with {planner}</h2>
          <p id="planner-chat-description">
            {discussion
              ? 'Explore ideas, compare options, and decide what to build before planning.'
              : approved
                ? 'Your planning conversation. The plan has been approved.'
                : 'Ask questions or describe changes. You approve the plan before work begins.'}
          </p>
        </div>
        {!inline && (
          <button type="button" className="icon-btn" aria-label="Close planner chat" onClick={onClose}>
            <CloseIcon size={18} />
          </button>
        )}
      </header>
      <div
        className={`planner-state ${!pending && needsAnswer ? 'needs-answer' : !pending && ready ? 'ready' : ''}`}
        role="status"
      >
        {publishing ? (
          <>
            <Spinner size={14} /> Publishing approved tasks…
          </>
        ) : pending ? (
          <>
            <Spinner size={14} />{' '}
            {discussion ? `${planner} is exploring your brief` : `${planner} is working on your plan`}
          </>
        ) : needsAnswer ? (
          <>
            <span className="status-dot" style={{ background: 'var(--attention)' }} /> {planner} needs your
            answer
          </>
        ) : discussion ? (
          'Discuss the approach first. No plan or tasks will be created until you start planning.'
        ) : ready ? (
          <>
            <span className="status-dot" style={{ background: 'var(--done)' }} /> Plan ready for review ·{' '}
            {tasks.filter((t) => t.status === 'draft').length} tasks
          </>
        ) : approved ? (
          'Plan approved'
        ) : (
          'Start with your brief, then shape the plan together.'
        )}
      </div>
      {pending && ['planning', 'discussing'].includes(project.status) && (
        <button
          type="button"
          className="btn danger sm"
          disabled={actionBusy}
          onClick={async () => {
            setActionBusy(true);
            setError(undefined);
            try {
              await api.post(`/api/projects/${project.id}/plan/stop`);
              setWaiting(false);
              await onProjectChange?.();
              await reload();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setActionBusy(false);
            }
          }}
        >
          Stop planner
        </button>
      )}
      {(tasks.length > 0 || project.status === 'draft' || discussion) && (
        <div className="planner-plan-links" aria-label="Plan actions">
          {tasks.length > 0 && (
            <>
              <Link className="btn ghost sm" to={`/projects/${project.id}/tasks`} onClick={onClose}>
                Review tasks
              </Link>
              <a className="btn ghost sm" href={`/api/projects/${project.id}/plan.md`} download>
                Download plan .md
              </a>
            </>
          )}
          {project.status === 'draft' && (
            <button
              type="button"
              className="btn primary sm"
              disabled={pending || actionBusy}
              onClick={() => void planAction('plan')}
            >
              Generate plan
            </button>
          )}
          {discussion && (
            <>
              <button
                type="button"
                className="btn primary sm"
                disabled={actionBusy || !!content.trim()}
                onClick={() => void planAction('plan')}
              >
                Start planning
              </button>
              <button
                type="button"
                className="btn ghost sm"
                disabled={actionBusy}
                onClick={() => void planAction('plan')}
              >
                Skip discussion
              </button>
              {content.trim() && (
                <span className="hint">Send your draft message first, or skip discussion.</span>
              )}
            </>
          )}
          {ready && (
            <>
              <button
                type="button"
                className="btn ghost sm"
                disabled={pending || actionBusy}
                onClick={() => void planAction('plan')}
              >
                Regenerate
              </button>
              <button
                type="button"
                className="btn primary sm"
                disabled={pending || actionBusy}
                onClick={() => void planAction('plan/approve')}
              >
                {actionBusy ? 'Please wait…' : 'Approve plan'}
              </button>
            </>
          )}
        </div>
      )}
      <div
        className="planner-thread"
        ref={thread}
        role="log"
        aria-label="Planning conversation"
        aria-live="polite"
      >
        {loading && <p className="muted">Loading conversation…</p>}
        {loadError && (
          <div className="error-banner" role="alert">
            <span>Could not load the conversation: {loadError.message}</span>
            <button type="button" className="btn ghost sm" onClick={() => void reload()}>
              Try again
            </button>
          </div>
        )}
        {!loading && !loadError && messages?.length === 0 && (
          <div className="planner-chat-empty">
            <span className="planner-chat-avatar">{planner.charAt(0)}</span>
            <h3>Shape the plan together</h3>
            <p>Ask why a task is needed, adjust the scope, or tell {planner} what to change.</p>
          </div>
        )}
        {messages?.map((message) => (
          <article
            key={message.id}
            className={`planner-message ${message.role}${message.kind === 'brief' ? ' brief' : ''}`}
          >
            <div className="planner-message-author">
              {message.kind === 'brief' ? 'Project brief' : message.role === 'user' ? 'You' : planner}
            </div>
            <div className="planner-message-content">{message.content}</div>
          </article>
        ))}
        {pending && (
          <div className="planner-thinking" role="status">
            <Spinner size={14} /> {planner} is thinking…
          </div>
        )}
      </div>
      {!pending && failed && (
        <div className="planner-chat-error error-banner" role="alert">
          {failed.message}
          {tasks.some((t) => t.status === 'draft') && ' Your existing draft is unchanged.'}
        </div>
      )}
      {publishing ? (
        <div className="planner-chat-footer muted">
          Approval is in progress. Tasks are being published before work begins.
        </div>
      ) : approved ? (
        <div className="planner-chat-footer muted">This conversation is read-only after plan approval.</div>
      ) : (
        <form className="planner-composer" onSubmit={submit} aria-label="Message planner">
          <label className="sr-only" htmlFor="planner-message">
            Message to planner
          </label>
          <textarea
            id="planner-message"
            className="textarea"
            ref={composer}
            rows={3}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={
              needsAnswer
                ? `Answer ${planner}’s question…`
                : discussion
                  ? 'Share your ideas, ask about options, or explore tradeoffs…'
                  : 'What would you like to change or discuss?'
            }
            maxLength={5000}
            disabled={pending || actionBusy}
          />
          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}
          <div className="planner-composer-actions">
            <span className="hint">
              {pending
                ? discussion
                  ? 'Exploring the approach. You can start planning or skip discussion at any time.'
                  : 'Planning is in progress.'
                : needsAnswer
                  ? 'The planner is paused until you answer.'
                  : discussion
                    ? 'This is a discussion. Start planning when you are ready.'
                    : 'Changes stay in draft until you approve.'}
            </span>
            <button
              type="submit"
              className="btn primary"
              disabled={!content.trim() || pending || actionBusy || loading || !!loadError}
            >
              {pending ? 'Waiting for planner…' : needsAnswer ? 'Send answer' : 'Send message'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
  return inline
    ? chat
    : createPortal(
        <div className="planner-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
          {chat}
        </div>,
        document.body,
      );
}
