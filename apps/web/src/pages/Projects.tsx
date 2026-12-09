import { Link } from 'react-router';
import type { ProjectStatus, ProjectSummary } from '@control-room/shared';
import { PlusIcon } from '../components/icons';
import { Switch } from '../components/Switch';
import { TopBar } from '../components/TopBar';
import { api } from '../lib/api';
import { money, plural } from '../lib/format';
import { useResource } from '../lib/live';

const STATUS: Record<ProjectStatus, { text: string; tone: string }> = {
  draft: { text: 'No plan yet', tone: 'idle' },
  discussion: { text: 'Discussing the approach', tone: 'idle' },
  discussing: { text: 'Planner is exploring ideas', tone: 'working' },
  planning: { text: 'Planning', tone: 'working' },
  publishing: { text: 'Publishing tasks', tone: 'working' },
  plan_waiting: { text: 'Planner needs your answer', tone: 'attention' },
  plan_review: { text: 'Plan ready for you', tone: 'attention' },
  active: { text: 'Active', tone: 'working' },
  done: { text: 'Done', tone: 'done' },
};

export function ProjectsPage() {
  const { data, error, reload } = useResource<ProjectSummary[]>('/api/projects');

  const setRunning = async (p: ProjectSummary, running: boolean) => {
    await api.patch(`/api/projects/${p.id}`, { running });
    await reload();
  };

  return (
    <>
      <TopBar crumbs={[{ label: 'Projects' }]} />
      <div className="page">
        <div className="page-head">
          <div>
            <h1>Projects</h1>
            <p className="page-sub">
              {data && data.length > 0
                ? `${plural(data.length, 'project')} · ${plural(
                    data.reduce((n, p) => n + p.stats.agentsWorking, 0),
                    'agent',
                  )} working`
                : 'Each project is a repository and a team of agents.'}
            </p>
          </div>
          {data && data.length > 0 && (
            <Link className="btn primary" to="/new">
              <PlusIcon size={16} /> New project
            </Link>
          )}
        </div>
        {error && <div className="error-banner">{error.message}</div>}
        {data && data.length === 0 && (
          <div className="card empty empty-state">
            <b>No projects yet</b>
            <span>Describe what you want built and the planner turns it into tasks for the team.</span>
            <Link className="btn primary" to="/new">
              <PlusIcon size={16} /> Start a project
            </Link>
          </div>
        )}
        {data && data.length > 0 && (
          <ul className="project-grid plain">
            {data?.map((p) => {
              const s = STATUS[p.status];
              const st = p.stats;
              const pct = st.tasksTotal ? Math.round((st.tasksDone / st.tasksTotal) * 100) : 0;
              const budgetPct = p.settings.weeklyBudgetUsd
                ? Math.min(100, Math.round((st.spendThisWeekUsd / p.settings.weeklyBudgetUsd) * 100))
                : 0;
              return (
                <li key={p.id} className="card project-card">
                  <div className="project-card-head">
                    <div className="project-title">
                      <Link
                        to={
                          p.status === 'discussion' || p.status === 'discussing'
                            ? `/new?project=${p.id}`
                            : `/projects/${p.id}/canvas`
                        }
                        className="project-name"
                      >
                        {p.name}
                      </Link>
                      <span className="faint mono">{p.repo}</span>
                    </div>
                    <Switch
                      checked={p.running}
                      onChange={(v) => setRunning(p, v)}
                      label={`Agents running for ${p.name}`}
                      showLabel={false}
                      disabled={p.status !== 'active'}
                    />
                  </div>
                  <div className="project-badges">
                    <span className={`pill tone-${s.tone}`}>{s.text}</span>
                    {(p.status === 'discussion' || p.status === 'discussing') && (
                      <Link className="link" to={`/new?project=${p.id}`}>
                        Continue discussion
                      </Link>
                    )}
                    {p.status === 'plan_waiting' && (
                      <Link className="link" to={`/projects/${p.id}/canvas?planner=1`}>
                        Answer planner
                      </Link>
                    )}
                    {st.decisionsOpen > 0 && (
                      <Link className="pill tone-attention" to={`/projects/${p.id}/decisions`}>
                        {plural(st.decisionsOpen, 'decision')} waiting
                      </Link>
                    )}
                    {p.status === 'active' && !p.running && <span className="pill tone-idle">Paused</span>}
                  </div>
                  <div className="meter" aria-label={`${st.tasksDone} of ${st.tasksTotal} tasks done`}>
                    <span style={{ width: `${pct}%` }} />
                  </div>
                  <dl className="project-stats">
                    <div>
                      <dt>Tasks</dt>
                      <dd>
                        {st.tasksDone}/{st.tasksTotal} done
                      </dd>
                    </div>
                    <div>
                      <dt>Agents working</dt>
                      <dd>{st.agentsWorking}</dd>
                    </div>
                    <div>
                      <dt>This week</dt>
                      <dd>
                        {money(st.spendThisWeekUsd)} of {money(p.settings.weeklyBudgetUsd)}
                        <span className="faint"> ({budgetPct}%)</span>
                      </dd>
                    </div>
                    {st.currentMilestone && (
                      <div>
                        <dt>Milestone</dt>
                        <dd>
                          {st.currentMilestone.position}/{st.currentMilestone.total} ·{' '}
                          {st.currentMilestone.title}
                        </dd>
                      </div>
                    )}
                  </dl>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
