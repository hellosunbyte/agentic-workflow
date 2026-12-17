import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import type { AgentRole, ProjectSettings, ProviderId, StaffMember } from '@control-room/shared';
import { useProject } from '../layouts/ProjectLayout';
import { api } from '../lib/api';
import { useResource } from '../lib/live';
import { ModelSelect } from '../components/ModelSelect';
import { Avatar } from './Staff';
import { ROLE_OPTIONS } from '../lib/staff';

/** Pick Staff members for this project; a role with members uses only them. Saves on change. */
function TeamFromStaff() {
  const { detail, reload } = useProject();
  const staff = useResource<StaffMember[]>('/api/staff');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const projectId = detail.project.id;
  const onTeam = new Set(detail.agents.map((a) => a.staffId).filter(Boolean));

  const toggle = async (m: StaffMember, on: boolean) => {
    setError(undefined);
    setBusy(true);
    let next = [...onTeam].filter((id): id is string => !!id);
    if (on) {
      // One planner per project: picking a planner replaces the current one.
      if (m.role === 'planner') {
        const planners = new Set((staff.data ?? []).filter((x) => x.role === 'planner').map((x) => x.id));
        next = next.filter((id) => !planners.has(id));
      }
      next.push(m.id);
    } else next = next.filter((id) => id !== m.id);
    try {
      await api.put(`/api/projects/${projectId}/staff`, { staffIds: next });
      await Promise.all([reload(), staff.reload()]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const members = staff.data ?? [];
  return (
    <section className="card stack" aria-labelledby="ps-staff">
      <h2 id="ps-staff" className="card-title">
        Team from Staff
      </h2>
      <p className="muted" style={{ margin: 0 }}>
        Put your own agents on this project. A role with Staff members uses only them, with their model, key
        and instructions; other roles keep the default team. A project has one planner. Changes apply right
        away.
      </p>
      {staff.data && members.length === 0 && (
        <p className="faint small" style={{ margin: 0 }}>
          No staff yet. <Link to="/staff/members?member=new">Create a member</Link> to choose their model and
          instructions.
        </p>
      )}
      {members.length > 0 && (
        <div className="team-roles">
          {ROLE_OPTIONS.map(({ role, label }) => {
            const group = members.filter((m) => m.role === role);
            return (
              <div key={role} className="team-role">
                <h3>{label}</h3>
                {group.length === 0 && <span className="faint small">None in Staff</span>}
                {group.map((m) => (
                  <div key={m.id} className="team-member">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={onTeam.has(m.id)}
                        disabled={busy}
                        onChange={(e) => void toggle(m, e.target.checked)}
                      />
                      <Avatar member={m} size={22} />
                      <span>{m.name}</span>
                    </label>
                    <Link className="faint small" to={`/staff/members?member=${m.id}`}>
                      Edit
                    </Link>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {error && <div className="error-banner">{error}</div>}
    </section>
  );
}

const ROLES: { role: AgentRole; label: string }[] = [
  { role: 'planner', label: 'Planner' },
  { role: 'developer', label: 'Developers' },
  { role: 'qa', label: 'QA' },
  { role: 'reviewer', label: 'Reviewer' },
];

export function ProjectSettingsPage() {
  const { detail, reload } = useProject();
  const navigate = useNavigate();
  const p = detail.project;
  const [name, setName] = useState(p.name);
  const [brief, setBrief] = useState(p.brief);
  const [repo, setRepo] = useState(p.repo);
  const [baseBranch, setBaseBranch] = useState(p.baseBranch);
  const [s, setS] = useState<ProjectSettings>(p.settings);
  const [patterns, setPatterns] = useState(p.settings.mergeRules.buildConfigPatterns.join('\n'));
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const locked = p.status === 'active' || p.status === 'done';
  const staffedRoles = new Set(detail.agents.filter((a) => a.staffId).map((a) => a.role));

  const rule = <K extends keyof ProjectSettings['mergeRules']>(k: K, v: ProjectSettings['mergeRules'][K]) =>
    setS((x) => ({ ...x, mergeRules: { ...x.mergeRules, [k]: v } }));
  const num = (v: string) => Math.max(0, Number(v.replace(/[^0-9.]/g, '')) || 0);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatus(undefined);
    try {
      await api.patch(`/api/projects/${p.id}`, {
        name,
        brief,
        ...(locked ? {} : { repo, baseBranch }),
        settings: {
          ...s,
          maxConcurrency: Math.max(1, Math.round(s.maxConcurrency)),
          developerCount: Math.max(1, Math.round(s.developerCount)),
          mergeRules: {
            ...s.mergeRules,
            maxReviewRounds: Math.max(1, Math.round(s.mergeRules.maxReviewRounds)),
            buildConfigPatterns: patterns
              .split('\n')
              .map((x) => x.trim())
              .filter(Boolean),
          },
        },
      });
      await reload();
      setStatus({ ok: true, text: 'Saved' });
    } catch (err) {
      setStatus({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirm(`Delete ${p.name} from Control Room? GitHub issues, branches and PRs are kept.`)) return;
    await api.del(`/api/projects/${p.id}`);
    navigate('/projects');
  };

  return (
    <div className="page narrow">
      <div className="page-head">
        <div>
          <h1>Project settings</h1>
          <p className="page-sub">Brief, team, tests and merge rules for {p.name}.</p>
        </div>
      </div>
      <form className="stack-lg" onSubmit={save}>
        <section className="card stack" aria-labelledby="ps-project">
          <h2 id="ps-project" className="card-title">
            Project
          </h2>
          <label className="field">
            Name
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label className="field">
            Brief <span className="hint">The planner reads this. Agents see it as project context.</span>
            <textarea
              className="textarea"
              rows={8}
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
            />
          </label>
          <div className="grid-2">
            <label className="field">
              Repository <span className="hint">GitHub owner/name, or a local folder path</span>
              <input
                className="input"
                value={repo}
                placeholder="owner/name or /path/to/folder"
                onChange={(e) => setRepo(e.target.value)}
                disabled={locked}
                spellCheck={false}
              />
            </label>
            <label className="field">
              Base branch
              <input
                className="input"
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                disabled={locked}
              />
            </label>
          </div>
          {locked && (
            <span className="hint faint small">The repository is fixed once the plan is approved.</span>
          )}
        </section>

        <section className="card stack" aria-labelledby="ps-team">
          <h2 id="ps-team" className="card-title">
            Team and budget
          </h2>
          <div className="grid-3">
            <label className="field">
              Developers
              <input
                className="input"
                type="number"
                min={1}
                max={20}
                value={s.developerCount}
                onChange={(e) => setS({ ...s, developerCount: num(e.target.value) })}
              />
            </label>
            <label className="field">
              Coding at once
              <input
                className="input"
                type="number"
                min={1}
                max={20}
                value={s.maxConcurrency}
                onChange={(e) => setS({ ...s, maxConcurrency: num(e.target.value) })}
              />
            </label>
            <label className="field">
              Weekly budget (USD)
              <input
                className="input"
                inputMode="decimal"
                value={s.weeklyBudgetUsd}
                onChange={(e) => setS({ ...s, weeklyBudgetUsd: num(e.target.value) })}
              />
            </label>
          </div>
          {staffedRoles.has('developer') && (
            <p className="hint faint small" style={{ margin: 0 }}>
              Developers come from Staff, so the developer count applies only if you remove them.
            </p>
          )}
          <div className="grid-2 providers">
            {ROLES.map(({ role, label }) =>
              staffedRoles.has(role) ? (
                <div key={role} className="field">
                  <span>{label}</span>
                  <span className="muted small staffed-role">
                    From Staff:{' '}
                    {detail.agents
                      .filter((a) => a.role === role && a.staffId)
                      .map((a) => a.name)
                      .join(', ')}
                  </span>
                </div>
              ) : (
                <div key={role} className="field">
                  <span id={`prov-${role}`}>{label}</span>
                  <div className="provider-choice">
                    <select
                      className="select"
                      aria-labelledby={`prov-${role}`}
                      value={s.providers[role].provider}
                      onChange={(e) =>
                        setS({
                          ...s,
                          providers: {
                            ...s.providers,
                            [role]: { provider: e.target.value as ProviderId, model: '' },
                          },
                        })
                      }
                    >
                      <option value="claude">Claude</option>
                      <option value="codex">Codex</option>
                      <option value="gemini">Gemini</option>
                      <option value="mock">Mock</option>
                    </select>
                    <ModelSelect
                      key={s.providers[role].provider}
                      provider={s.providers[role].provider}
                      label={`${label} model`}
                      value={s.providers[role].model ?? ''}
                      effort={s.providers[role].effort}
                      onChange={(model, effort) =>
                        setS({
                          ...s,
                          providers: {
                            ...s.providers,
                            [role]: {
                              provider: s.providers[role].provider,
                              model,
                              ...(effort ? { effort } : {}),
                            },
                          },
                        })
                      }
                    />
                  </div>
                </div>
              ),
            )}
          </div>
          <p className="hint faint small">
            Model availability depends on your account. Choose Custom model for a model not listed.
          </p>
        </section>

        <TeamFromStaff />

        <section className="card stack" aria-labelledby="ps-qa">
          <h2 id="ps-qa" className="card-title">
            Tests
          </h2>
          <label className="field">
            Setup command <span className="hint">Runs in a fresh checkout before coding or testing.</span>
            <input
              className="input mono"
              value={s.setupCommand}
              onChange={(e) => setS({ ...s, setupCommand: e.target.value })}
              placeholder="npm ci"
            />
          </label>
          <label className="field">
            Test command <span className="hint">QA runs it on every PR. Leave empty for agent-only QA.</span>
            <input
              className="input mono"
              value={s.testCommand}
              onChange={(e) => setS({ ...s, testCommand: e.target.value })}
              placeholder="npm test"
            />
          </label>
        </section>

        <section className="card stack" aria-labelledby="ps-merge">
          <h2 id="ps-merge" className="card-title">
            Merge rules
          </h2>
          <label className="check">
            <input
              type="checkbox"
              checked={s.mergeRules.autoMerge}
              onChange={(e) => rule('autoMerge', e.target.checked)}
            />
            Auto-merge when tests pass and the reviewer approves
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={s.mergeRules.askBeforeEveryMerge}
              onChange={(e) => rule('askBeforeEveryMerge', e.target.checked)}
            />
            Ask me before every merge
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={s.mergeRules.holdOnNewDependency}
              onChange={(e) => rule('holdOnNewDependency', e.target.checked)}
            />
            Ask me before adding a dependency
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={s.mergeRules.holdOnInterfaceChange}
              onChange={(e) => rule('holdOnInterfaceChange', e.target.checked)}
            />
            Ask me when a module interface changes
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={s.mergeRules.holdOnBuildConfig}
              onChange={(e) => rule('holdOnBuildConfig', e.target.checked)}
            />
            Ask me when build or CI config changes
          </label>
          <div className="grid-2">
            <label className="field">
              Ask me after this many review rounds
              <input
                className="input"
                type="number"
                min={1}
                max={10}
                value={s.mergeRules.maxReviewRounds}
                onChange={(e) => rule('maxReviewRounds', num(e.target.value))}
              />
            </label>
          </div>
          <label className="field">
            Build and CI config files <span className="hint">One pattern per line, e.g. .github/**</span>
            <textarea
              className="textarea mono"
              rows={5}
              value={patterns}
              onChange={(e) => setPatterns(e.target.value)}
            />
          </label>
        </section>

        <div className="save-bar">
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save settings'}
          </button>
          {status && (
            <div className={status.ok ? 'ok-banner' : 'error-banner'} role="status">
              {status.text}
            </div>
          )}
        </div>
      </form>

      <section className="card stack danger-zone" aria-labelledby="ps-danger">
        <h2 id="ps-danger" className="card-title">
          Delete project
        </h2>
        <p className="muted" style={{ margin: 0 }}>
          Removes the project, its agents and history from Control Room. Nothing on GitHub is deleted.
        </p>
        <div className="actions">
          <button type="button" className="btn danger" onClick={remove}>
            Delete project
          </button>
        </div>
      </section>
    </div>
  );
}
