import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import {
  botLogin,
  GITHUB_APP_NAME_MAX,
  githubAppPermissions,
  type AgentRole,
  type DefaultAgent,
  type GitHubApp,
  type GitHubAppTest,
  type StaffMember,
} from '@control-room/shared';
import { CloseIcon, ExternalIcon, GithubGlyph, PlusIcon } from '../components/icons';
import { TopBar } from '../components/TopBar';
import { api } from '../lib/api';
import type { SettingsResponse } from '../lib/github';
import { useResource } from '../lib/live';
import { ROLE_OPTIONS } from '../lib/staff';
import { STAFF_TABS } from './Staff';
import './Staff.css';

type Target = { staffId: string } | { role: AgentRole; name: string };

/** GitHub takes the manifest as a form post, so the browser has to leave the app to send it. */
function postToGitHub(action: string, manifest: object) {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = action;
  const input = document.createElement('input');
  input.type = 'hidden';
  input.name = 'manifest';
  input.value = JSON.stringify(manifest);
  form.append(input);
  document.body.append(form);
  form.submit();
}

export function GitHubAppsPage() {
  const apps = useResource<GitHubApp[]>('/api/github-apps');
  const staff = useResource<StaffMember[]>('/api/staff');
  const defaults = useResource<DefaultAgent[]>('/api/staff/defaults');
  const settings = useResource<SettingsResponse>('/api/settings');
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(!!params.get('add'));
  const [tests, setTests] = useState<Record<string, GitHubAppTest | 'running'>>({});
  const [status, setStatus] = useState<string>();

  const agents = [...(defaults.data ?? []), ...(staff.data ?? [])];
  const staffId = params.get('staff');
  const role = ROLE_OPTIONS.find((r) => r.role === params.get('role'))?.role;
  const name = params.get('name');
  const assignTo: Target | undefined = staffId ? { staffId } : role && name ? { role, name } : undefined;
  const assignName = staffId ? staff.data?.find((m) => m.id === staffId)?.name : (name ?? undefined);
  const error = status ?? params.get('error') ?? apps.error?.message;

  const close = () => {
    setAdding(false);
    setParams({}, { replace: true });
  };

  const test = async (a: GitHubApp) => {
    setTests((t) => ({ ...t, [a.id]: 'running' }));
    const r = await api
      .post<GitHubAppTest>(`/api/github-apps/${a.id}/test`)
      .catch((e: Error) => ({ ok: false as const, error: e.message }));
    setTests((t) => ({ ...t, [a.id]: r }));
  };

  const remove = async (a: GitHubApp) => {
    if (!confirm(`Remove ${a.name} from Control Room? The App itself stays on GitHub.`)) return;
    setStatus(undefined);
    try {
      await api.del(`/api/github-apps/${a.id}`);
      await apps.reload();
    } catch (e) {
      setStatus((e as Error).message);
    }
  };

  return (
    <>
      <TopBar crumbs={[{ label: 'Staff' }]} tabs={STAFF_TABS} />
      <div className="page narrow">
        <div className="page-head">
          <div>
            <h1>GitHub Apps</h1>
            <p className="page-sub">
              Give agents their own bot accounts on GitHub. One App can serve several agents. Private keys are
              encrypted on this machine and never shown again.
            </p>
          </div>
          <button type="button" className="btn primary" onClick={() => setAdding(true)}>
            <PlusIcon size={16} /> Add GitHub App
          </button>
        </div>
        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}
        {params.get('installed') && !error && (
          <div className="ok-banner" role="status">
            App installed. Press Test to check it can reach your projects.
          </div>
        )}
        {settings.data?.github.mode === 'fake' && (
          <div className="callout">
            <span>
              Control Room is in offline mode (<code>GITHUB_MODE=fake</code>), so agents don’t use these Apps
              until you switch to live.
            </span>
          </div>
        )}
        {apps.data?.length === 0 && (
          <div className="card empty empty-state">
            <GithubGlyph size={24} />
            <b>No GitHub Apps yet</b>
            <span>Every agent uses the shared account until you connect one.</span>
          </div>
        )}
        <ul className="plain stack">
          {apps.data?.map((a) => {
            const users = agents.filter((m) => m.githubAppId === a.id);
            const t = tests[a.id];
            return (
              <li key={a.id} className="card connection-card">
                <div className="connection-main">
                  <div className="connection-title">
                    <b>{a.name}</b>
                    <span className="pill tone-idle">{botLogin(a)}</span>
                  </div>
                  <span className="small muted">
                    {a.owner && `Owned by ${a.owner} · `}
                    {users.length ? `Used by ${users.map((u) => u.name).join(', ')}` : 'Not used yet'}
                  </span>
                  {t && t !== 'running' && <TestResult result={t} />}
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={t === 'running'}
                    onClick={() => void test(a)}
                  >
                    {t === 'running' ? 'Testing…' : 'Test'}
                  </button>
                  <a
                    className="btn ghost sm"
                    href={`${a.url}/installations/new`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Install <ExternalIcon size={12} />
                  </a>
                  <button type="button" className="btn ghost sm" onClick={() => void remove(a)}>
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {adding && (
        <AddDialog
          role={role}
          assignTo={assignTo}
          assignName={assignName}
          onClose={close}
          onSaved={async () => {
            await Promise.all([apps.reload(), staff.reload(), defaults.reload()]);
            close();
          }}
        />
      )}
    </>
  );
}

function TestResult({ result }: { result: GitHubAppTest }) {
  const problem = !result.ok
    ? result.error
    : !result.accounts.length
      ? 'The key works, but the App isn’t installed anywhere yet. Press Install.'
      : [
          result.missingRepos.length && `Not installed on ${result.missingRepos.join(', ')}.`,
          result.missingPermissions.length &&
            `Its agents also need ${result.missingPermissions.join(', ')}. Change this in the App’s settings on GitHub, then accept it on the installation.`,
        ]
          .filter(Boolean)
          .join(' ');
  return (
    <span className={`small ${problem ? 'error-text' : 'ok-text'}`} role="status">
      {problem || `Connected · installed on ${result.ok ? result.accounts.join(', ') : ''}`}
    </span>
  );
}

function AddDialog({
  role,
  assignTo,
  assignName,
  onClose,
  onSaved,
}: {
  role?: AgentRole;
  assignTo?: Target;
  assignName?: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [manual, setManual] = useState(false);
  const [name, setName] = useState('');
  const [organization, setOrganization] = useState('');
  const [roles, setRoles] = useState<AgentRole[]>(role ? [role] : ['developer']);
  const [appId, setAppId] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      if (manual) {
        await api.post('/api/github-apps', { appId, privateKey, assignTo });
        await onSaved();
      } else {
        const { action, manifest } = await api.post<{ action: string; manifest: object }>(
          '/api/github-apps/manifest',
          { name, organization, roles, origin: window.location.origin, assignTo },
        );
        postToGitHub(action, manifest);
      }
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
        aria-labelledby="gha-title"
        onSubmit={submit}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="modal-head">
          <h2 id="gha-title">{assignName ? `GitHub App for ${assignName}` : 'Add a GitHub App'}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="chips" role="group" aria-label="How to add it">
          <button type="button" className="chip" aria-pressed={!manual} onClick={() => setManual(false)}>
            Create a new App
          </button>
          <button type="button" className="chip" aria-pressed={manual} onClick={() => setManual(true)}>
            Use an existing App
          </button>
        </div>
        {manual ? (
          <>
            <label className="field">
              App ID <span className="hint">On the App’s settings page on GitHub</span>
              <input
                className="input mono"
                value={appId}
                onChange={(e) => setAppId(e.target.value)}
                inputMode="numeric"
                autoComplete="off"
                required
              />
            </label>
            <label className="field">
              Private key <span className="hint">The contents of the .pem file GitHub gave you</span>
              <textarea
                className="textarea mono"
                rows={6}
                value={privateKey}
                onChange={(e) => setPrivateKey(e.target.value)}
                placeholder="-----BEGIN RSA PRIVATE KEY-----"
                autoComplete="off"
                spellCheck={false}
                required
              />
            </label>
            <p className="faint small" style={{ margin: 0 }}>
              Adding an App that is already here replaces its key.
            </p>
          </>
        ) : (
          <>
            <label className="field">
              App name <span className="hint">Must be unique on GitHub</span>
              <input
                className="input"
                value={name}
                maxLength={GITHUB_APP_NAME_MAX}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. acme-reviewer"
                required
              />
            </label>
            <label className="field">
              Organization <span className="hint">Empty = your personal account</span>
              <input
                className="input"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                placeholder="e.g. acme"
                spellCheck={false}
              />
            </label>
            <fieldset className="field role-picker">
              <legend>Used by</legend>
              <div className="actions">
                {ROLE_OPTIONS.map((r) => (
                  <label key={r.role} className="check">
                    <input
                      type="checkbox"
                      checked={roles.includes(r.role)}
                      onChange={(e) =>
                        setRoles((all) =>
                          e.target.checked ? [...all, r.role] : all.filter((x) => x !== r.role),
                        )
                      }
                    />
                    {r.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="faint small" style={{ margin: 0 }}>
              Permissions:{' '}
              {Object.entries(githubAppPermissions(roles))
                .map(([k, v]) => `${k.replace('_', ' ')} (${v})`)
                .join(', ')}
              . GitHub asks you to confirm, then to choose the repositories.
            </p>
          </>
        )}
        {roles.includes('reviewer') && roles.includes('developer') && !manual && (
          <p className="small muted" style={{ margin: 0 }}>
            GitHub doesn’t let an App approve its own pull requests. Give the reviewer a separate App if you
            want formal approvals.
          </p>
        )}
        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}
        <div className="actions end">
          <button type="submit" className="btn primary" disabled={busy || (!manual && !roles.length)}>
            {busy ? 'Working…' : manual ? 'Add App' : 'Continue on GitHub'}
          </button>
        </div>
      </form>
    </div>
  );
}
