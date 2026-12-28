import { Link, Outlet, useLocation, useOutletContext, useParams } from 'react-router';
import type { ProjectDetail, ProjectSummary } from '@control-room/shared';
import { GearIcon } from '../components/icons';
import { Switch } from '../components/Switch';
import { TopBar } from '../components/TopBar';
import { PlannerConversation } from '../components/PlannerConversation';
import { UsageLimits } from '../components/UsageLimits';
import { api } from '../lib/api';
import { useResource } from '../lib/live';

export interface ProjectOutlet {
  detail: ProjectDetail;
  reload: () => Promise<void>;
  base: string;
}

export function useProject(): ProjectOutlet {
  return useOutletContext<ProjectOutlet>();
}

export function ProjectLayout() {
  const { projectId = '' } = useParams();
  const location = useLocation();
  const base = `/projects/${projectId}`;
  const { data: resource, error, reload } = useResource<ProjectDetail>(`/api/projects/${projectId}`);
  // A notification can navigate between projects while the previous resource is still cached.
  const data = resource?.project.id === projectId ? resource : undefined;
  const plannerSearch = new URLSearchParams(location.search);
  plannerSearch.set('planner', '1');

  const tabs = [
    { label: 'Canvas', to: `${base}/canvas` },
    { label: 'Tasks', to: `${base}/tasks` },
    { label: 'Decisions', to: `${base}/decisions`, count: data?.stats.decisionsOpen },
  ];

  const setRunning = async (running: boolean) => {
    await api.patch<ProjectSummary>(`/api/projects/${projectId}`, { running });
    await reload();
  };

  return (
    <>
      <TopBar
        crumbs={[{ label: 'Projects', to: '/projects' }, { label: data?.project.name ?? '…' }]}
        tabs={tabs}
        actions={
          data && (
            <>
              <Link
                to={
                  data.project.status === 'discussion' || data.project.status === 'discussing'
                    ? `/new?project=${projectId}`
                    : `${location.pathname}?${plannerSearch}`
                }
                className="btn ghost sm"
                aria-label={
                  data.project.status === 'plan_waiting'
                    ? 'Planner needs your answer'
                    : 'Open planner conversation'
                }
              >
                {data.project.status === 'plan_waiting' && (
                  <span className="status-dot" style={{ background: 'var(--attention)' }} />
                )}
                Planner
              </Link>
              <Switch
                checked={data.project.running}
                onChange={setRunning}
                label="Agents running"
                disabled={data.project.status !== 'active'}
              />
              <Link to={`${base}/settings`} className="icon-btn" aria-label="Project settings">
                <GearIcon size={18} />
              </Link>
            </>
          )
        }
      />
      {error && !data ? (
        <div className="empty">
          <p>{error.message}</p>
          <Link className="btn" to="/projects">
            Back to projects
          </Link>
        </div>
      ) : data ? (
        <>
          <UsageLimits projectId={projectId} limits={data.limits} agents={data.agents} onRetry={reload} />
          <Outlet context={{ detail: data, reload, base } satisfies ProjectOutlet} />
          <PlannerConversation key={projectId} detail={data} showTrigger={false} onProjectChange={reload} />
        </>
      ) : (
        <div className="empty">Loading…</div>
      )}
    </>
  );
}
