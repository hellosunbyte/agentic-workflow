import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  ago,
  TASK_STAGES,
  TASK_STATUS_TEXT,
  taskTone,
  type Task,
  type TaskStatus,
} from '@control-room/shared';
import { useProject } from '../layouts/ProjectLayout';
import { revealDetail } from '../components/split';
import { CloseIcon, ExternalIcon, PlusIcon } from '../components/icons';
import { api } from '../lib/api';
import { useGitHubLinks } from '../lib/github';

/** Filters; QA is its own stage (the prototype missed it). */
const FILTERS: { key: string; label: string; match: (s: TaskStatus) => boolean }[] = [
  { key: 'all', label: 'All', match: (s) => s !== 'cancelled' },
  { key: 'planned', label: 'Planned', match: (s) => s === 'draft' },
  { key: 'queued', label: 'Queued', match: (s) => s === 'ready' },
  { key: 'coding', label: 'Coding', match: (s) => s === 'coding' },
  { key: 'qa', label: 'QA', match: (s) => s === 'qa' },
  { key: 'review', label: 'Review', match: (s) => s === 'review' },
  { key: 'waiting', label: 'Waiting on you', match: (s) => s === 'waiting' },
  { key: 'done', label: 'Done', match: (s) => s === 'done' },
  { key: 'cancelled', label: 'Cancelled', match: (s) => s === 'cancelled' },
];

export const toneColor = (status: TaskStatus) => `var(--${taskTone(status)})`;
const PLANNING_HINT = 'Task edits are unavailable during discussion, planning, or publication.';

export function TasksPage() {
  const { detail } = useProject();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const detailRef = useRef<HTMLElement>(null);
  const { tasks, milestones, agents, project } = detail;
  const planning = ['planning', 'discussion', 'discussing', 'publishing'].includes(project.status);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const f of FILTERS) c[f.key] = tasks.filter((t) => f.match(t.status)).length;
    return c;
  }, [tasks]);

  const filterKey = params.get('filter') ?? 'all';
  const filter = FILTERS.find((f) => f.key === filterKey) ?? FILTERS[0]!;
  const visible = tasks.filter((t) => filter.match(t.status));
  const selected = tasks.find((t) => t.id === params.get('task')) ?? visible[0];

  const set = (key: string, value: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );

  const groups = milestones
    .map((m) => ({ title: m.title, tasks: visible.filter((t) => t.milestoneId === m.id) }))
    .concat([
      { title: 'Added later', tasks: visible.filter((t) => !milestones.some((m) => m.id === t.milestoneId)) },
    ])
    .filter((g) => g.tasks.length);

  const agentName = (id: string | null) => agents.find((a) => a.id === id)?.name;

  return (
    <div className="split">
      <section className="list" aria-label="Tasks">
        <div className="list-head">
          <div className="chips" role="group" aria-label="Filter tasks">
            {FILTERS.filter((f) => f.key === 'all' || counts[f.key] || f.key === filterKey).map((f) => (
              <button
                key={f.key}
                type="button"
                className="chip"
                aria-pressed={f.key === filter.key}
                onClick={() => set('filter', f.key === 'all' ? null : f.key)}
              >
                {f.label} <span className="faint">{counts[f.key]}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn ghost sm"
            disabled={planning}
            title={planning ? PLANNING_HINT : undefined}
            onClick={() => setAdding(true)}
          >
            <PlusIcon size={14} /> Add task
          </button>
        </div>
        {visible.length === 0 ? (
          <div className="empty">
            {tasks.length === 0
              ? project.status === 'discussion' || project.status === 'discussing'
                ? 'Discuss the approach with your planner, then start planning to create tasks.'
                : project.status === 'plan_waiting'
                  ? 'The planner needs your answer before finishing the plan. Open Planner to reply.'
                  : 'No tasks yet. Open Planner to generate a plan, or add a task.'
              : `No ${filter.label.toLowerCase()} tasks.`}
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.title}>
              <h2 className="group-title">{g.title}</h2>
              <ul className="plain">
                {g.tasks.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      className="row"
                      aria-current={t.id === selected?.id}
                      onClick={() => {
                        set('task', t.id);
                        revealDetail(detailRef.current);
                      }}
                    >
                      <span className="status-dot" style={{ background: toneColor(t.status) }} />
                      <span className="row-main">
                        <span className="row-title">{t.title}</span>
                        <span className="row-sub">
                          {t.issueNumber ? `#${t.issueNumber} · ` : ''}
                          {TASK_STATUS_TEXT[t.status]}
                          {agentName(t.assigneeId) ? ` · ${agentName(t.assigneeId)}` : ''}
                        </span>
                      </span>
                      <span className="faint row-age">{ago(t.updatedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </section>
      <section className="detail" aria-label="Task detail" ref={detailRef}>
        {selected ? (
          <div className="detail-inner">
            <TaskDetail key={selected.id} task={selected} />
          </div>
        ) : (
          <div className="empty">
            {tasks.length === 0
              ? 'Tasks appear here once the planner has resolved your requirements.'
              : 'Select a task.'}
          </div>
        )}
      </section>
      {adding && <AddTaskDialog onClose={() => setAdding(false)} onAdded={(t) => set('task', t.id)} />}
    </div>
  );
}

function TaskDetail({ task }: { task: Task }) {
  const { detail, base, reload } = useProject();
  const links = useGitHubLinks(detail.project.repo);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState(false);
  const planning = ['planning', 'discussion', 'discussing', 'publishing'].includes(detail.project.status);
  const assignee = detail.agents.find((a) => a.id === task.assigneeId);
  const deps = task.dependsOn.map((id) => detail.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
  const decision = detail.decisions.find((d) => d.taskId === task.id && d.status === 'open');

  const act = async (fn: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await fn();
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const reached = new Map(task.timeline.map((e) => [e.stage, e]));

  return (
    <>
      <div className="detail-head">
        <span className={`pill tone-${taskTone(task.status)}`}>{TASK_STATUS_TEXT[task.status]}</span>
        {task.issueNumber &&
          (links.issue(task.issueNumber) ? (
            <a className="link" href={links.issue(task.issueNumber)!} target="_blank" rel="noreferrer">
              Issue #{task.issueNumber} <ExternalIcon size={12} />
            </a>
          ) : (
            <span className="faint">Issue #{task.issueNumber}</span>
          ))}
        {task.prNumber &&
          (links.pr(task.prNumber, task.prUrl) ? (
            <a className="link" href={links.pr(task.prNumber, task.prUrl)!} target="_blank" rel="noreferrer">
              PR #{task.prNumber} <ExternalIcon size={12} />
            </a>
          ) : (
            <span className="faint">PR #{task.prNumber}</span>
          ))}
        {task.branch && <code className="faint">{task.branch}</code>}
      </div>

      {editing ? (
        <EditTask task={task} onDone={() => setEditing(false)} />
      ) : (
        <>
          <h1>{task.title}</h1>
          {task.body && <p className="prose">{task.body}</p>}
        </>
      )}

      {decision && (
        <div className="callout attention">
          <span className="status-dot" style={{ background: 'var(--attention)' }} />
          <span className="grow">
            <b>Waiting on you:</b> {decision.title}
          </span>
          <Link className="btn primary sm" to={`${base}/decisions?d=${decision.id}`}>
            Decide
          </Link>
        </div>
      )}

      <div>
        <h2 className="section-title">Progress</h2>
        <ol className="timeline">
          {TASK_STAGES.map((stage) => {
            const e = reached.get(stage);
            return (
              <li key={stage} className={e ? 'reached' : undefined}>
                <span className="tl-dot" />
                <span className="tl-stage">{stage}</span>
                <span className="tl-note">{e ? e.note : ''}</span>
                <span className="faint tl-at">{e ? ago(e.at) : ''}</span>
              </li>
            );
          })}
        </ol>
      </div>

      <dl className="facts">
        <dt>Assignee</dt>
        <dd>
          {assignee
            ? `${assignee.name}${assignee.currentTaskId === task.id && assignee.activity ? ` · ${assignee.activity}` : ''}`
            : task.status === 'draft' || task.status === 'ready'
              ? 'Not started'
              : '—'}
        </dd>
        {deps.length > 0 && (
          <>
            <dt>Depends on</dt>
            <dd>
              {deps.map((d, i) => (
                <span key={d.id}>
                  {i > 0 && ', '}
                  <Link className="link" to={`?task=${d.id}`}>
                    {d.title}
                  </Link>{' '}
                  <span className="faint">({TASK_STATUS_TEXT[d.status]})</span>
                </span>
              ))}
            </dd>
          </>
        )}
        {task.reviewRounds > 0 && (
          <>
            <dt>Review rounds</dt>
            <dd>{task.reviewRounds}</dd>
          </>
        )}
      </dl>

      {task.acceptanceCriteria.length > 0 && (
        <div>
          <h2 className="section-title">Acceptance criteria</h2>
          <ul className="criteria">
            {task.acceptanceCriteria.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}

      {task.notes.length > 0 && (
        <div>
          <h2 className="section-title">Notes for the developer</h2>
          <ul className="notes">
            {task.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <div className="actions">
        {task.status === 'draft' && ['active', 'done'].includes(detail.project.status) && (
          <button
            type="button"
            className="btn primary"
            onClick={() => act(() => api.post(`/api/tasks/${task.id}/publish`))}
          >
            Publish task
          </button>
        )}
        {task.status === 'draft' && !editing && (
          <>
            <button type="button" className="btn ghost" disabled={planning} onClick={() => setEditing(true)}>
              Edit
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={planning}
              onClick={() => act(() => api.del(`/api/tasks/${task.id}`))}
            >
              Remove from plan
            </button>
          </>
        )}
        {['ready', 'waiting', 'coding', 'qa', 'review'].includes(task.status) && (
          <button
            type="button"
            className="btn danger"
            onClick={() => {
              if (confirm(`Cancel “${task.title}”? Its PR, if any, is closed.`))
                void act(() => api.post(`/api/tasks/${task.id}/cancel`));
            }}
          >
            Cancel task
          </button>
        )}
      </div>
      {planning && !editing && task.status === 'draft' && (
        <p className="hint" role="status">
          {PLANNING_HINT}
        </p>
      )}
    </>
  );
}

function EditTask({ task, onDone }: { task: Task; onDone: () => void }) {
  const { detail, reload } = useProject();
  const planning = ['planning', 'discussion', 'discussing', 'publishing'].includes(detail.project.status);
  const [title, setTitle] = useState(task.title);
  const [body, setBody] = useState(task.body);
  const [criteria, setCriteria] = useState(task.acceptanceCriteria.join('\n'));
  const [error, setError] = useState<string>();

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (planning) return;
    try {
      await api.patch(`/api/tasks/${task.id}`, {
        title,
        body,
        acceptanceCriteria: criteria
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      await reload();
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <form className="stack" onSubmit={save} aria-label="Edit task">
      <TaskFields
        title={title}
        setTitle={setTitle}
        body={body}
        setBody={setBody}
        criteria={criteria}
        setCriteria={setCriteria}
        disabled={planning}
      />
      {planning && (
        <p className="hint" role="status">
          {PLANNING_HINT}
        </p>
      )}
      {error && <div className="error-banner">{error}</div>}
      <div className="actions">
        <button type="submit" className="btn primary" disabled={planning}>
          Save
        </button>
        <button type="button" className="btn ghost" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function TaskFields(p: {
  title: string;
  setTitle: (v: string) => void;
  body: string;
  setBody: (v: string) => void;
  criteria: string;
  setCriteria: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <>
      <label className="field">
        Title
        <input
          className="input"
          value={p.title}
          disabled={p.disabled}
          onChange={(e) => p.setTitle(e.target.value)}
          required
        />
      </label>
      <label className="field">
        What to do
        <textarea
          className="textarea"
          rows={4}
          value={p.body}
          disabled={p.disabled}
          onChange={(e) => p.setBody(e.target.value)}
        />
      </label>
      <label className="field">
        Acceptance criteria <span className="hint">One per line. QA checks each.</span>
        <textarea
          className="textarea"
          rows={3}
          value={p.criteria}
          disabled={p.disabled}
          onChange={(e) => p.setCriteria(e.target.value)}
        />
      </label>
    </>
  );
}

function AddTaskDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (t: Task) => void }) {
  const { detail, reload } = useProject();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [criteria, setCriteria] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const active = detail.project.status === 'active' || detail.project.status === 'done';
  const planning = ['planning', 'discussion', 'discussing', 'publishing'].includes(detail.project.status);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (planning || busy) return;
    setBusy(true);
    try {
      const t = await api.post<Task>(`/api/projects/${detail.project.id}/tasks`, {
        title,
        body,
        acceptanceCriteria: criteria
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      await reload();
      onAdded(t);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal stack"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-task-title"
        onSubmit={submit}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="modal-head">
          <h2 id="add-task-title">Add a task</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          {active
            ? 'It becomes a GitHub issue and joins the queue.'
            : 'It is added to the plan you are reviewing.'}
        </p>
        <TaskFields
          title={title}
          setTitle={setTitle}
          body={body}
          setBody={setBody}
          criteria={criteria}
          setCriteria={setCriteria}
          disabled={planning || busy}
        />
        {planning && (
          <p className="hint" role="status">
            {PLANNING_HINT}
          </p>
        )}
        {error && <div className="error-banner">{error}</div>}
        <div className="actions end">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={planning || busy || !title.trim()}>
            Add task
          </button>
        </div>
      </form>
    </div>
  );
}
