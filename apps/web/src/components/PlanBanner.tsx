import { useState } from 'react';
import { Link } from 'react-router';
import type { ProjectDetail } from '@control-room/shared';
import { api } from '../lib/api';
import { plural } from '../lib/format';
import { Spinner } from './icons';
import { PlannerConversation } from './PlannerConversation';

/** Shown on the canvas until the plan is approved. */
export function PlanBanner({ detail, base }: { detail: ProjectDetail; base: string }) {
  const { project, milestones, tasks } = detail;
  const [busy, setBusy] = useState(false);
  const [chatPending, setChatPending] = useState(false);
  const [error, setError] = useState<string>();
  const drafts = tasks.filter((t) => t.status === 'draft');

  const call = async (path: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await api.post(`/api/projects/${project.id}/${path}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const latestPlanEvent = detail.events.find((e) => e.type.startsWith('plan.'));
  const lastError = latestPlanEvent?.type === 'plan.failed' ? latestPlanEvent : undefined;
  const disabled = busy || chatPending;

  return (
    <div className="canvas-banner" role="region" aria-label="Plan">
      {project.status === 'planning' ? (
        <>
          <Spinner size={16} />
          <div className="grow">
            <b>The planner is writing the plan</b>
            <span className="muted">Milestones and tasks will appear here for you to review.</span>
          </div>
        </>
      ) : project.status === 'plan_review' ? (
        <>
          <span className="status-dot" style={{ background: 'var(--attention)' }} />
          <div className="grow">
            <b>Plan ready for your approval</b>
            <span className="muted">
              {plural(milestones.length, 'milestone')} · {plural(drafts.length, 'task')}. No agent starts
              until you approve.
            </span>
          </div>
          <Link className="btn ghost" to={`${base}/tasks`}>
            Review tasks
          </Link>
          <button type="button" className="btn ghost" disabled={disabled} onClick={() => call('plan')}>
            Regenerate
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={disabled}
            onClick={() => call('plan/approve')}
          >
            Approve plan
          </button>
        </>
      ) : (
        <>
          <span className="status-dot" style={{ background: 'var(--idle)' }} />
          <div className="grow">
            <b>No plan yet</b>
            <span className="muted">
              {lastError
                ? `Last attempt failed: ${lastError.message}`
                : 'The planner turns the brief into milestones and tasks.'}
            </span>
          </div>
          <button type="button" className="btn primary" disabled={disabled} onClick={() => call('plan')}>
            Generate plan
          </button>
        </>
      )}
      <PlannerConversation detail={detail} disabled={busy} onPendingChange={setChatPending} />
      {tasks.length > 0 && (
        <a className="btn ghost" href={`/api/projects/${project.id}/plan.md`} download>
          Download plan .md
        </a>
      )}
      {project.status === 'plan_review' && lastError && (
        <div className="error-banner" role="alert" style={{ flexBasis: '100%' }}>
          Last attempt failed: {lastError.message} Your existing draft is unchanged.
        </div>
      )}
      {error && (
        <div className="error-banner" style={{ flexBasis: '100%' }}>
          {error}
        </div>
      )}
    </div>
  );
}
