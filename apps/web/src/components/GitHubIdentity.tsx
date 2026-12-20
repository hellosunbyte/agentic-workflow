import { Link } from 'react-router';
import { botLogin, type AgentRole, type GitHubApp } from '@control-room/shared';
import { ExternalIcon } from './icons';

/** Which GitHub account an agent acts as: its own App's bot, or the shared token. */
export function GitHubIdentity({
  apps,
  value,
  onChange,
  role,
  createParams,
  saveFirst,
  disabled,
}: {
  apps: GitHubApp[];
  value: string | null;
  onChange: (id: string | null) => void;
  role: AgentRole;
  /** Tells the GitHub page which agent to connect once the App exists. */
  createParams: Record<string, string>;
  /** Creating an App leaves this page: why that has to wait, so unsaved work isn't lost. */
  saveFirst?: string;
  disabled?: boolean;
}) {
  const app = apps.find((a) => a.id === value);
  return (
    <section className="card stack" aria-labelledby="m-github">
      <h2 id="m-github" className="card-title">
        GitHub identity <span className="hint">Optional</span>
      </h2>
      <p className="muted small" style={{ margin: 0 }}>
        Connect a GitHub App to have this agent appear on GitHub as its own bot. Without one it uses the
        shared account from <code>GITHUB_TOKEN</code>.
        {role === 'reviewer' && ' A connected reviewer leaves formal reviews instead of comments.'}
      </p>
      <label className="field">
        Acts as{' '}
        <Link className="hint" to="/staff/github">
          Manage
        </Link>
        <select
          className="select"
          value={value ?? ''}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">Shared account</option>
          {value && !app && <option value={value}>Connected App (details unavailable)</option>}
          {apps.map((a) => (
            <option key={a.id} value={a.id}>
              {botLogin(a)}
            </option>
          ))}
        </select>
      </label>
      <div className="actions">
        {saveFirst ? (
          <>
            <button type="button" className="btn sm" disabled>
              Create GitHub App
            </button>
            <span className="faint small">{saveFirst}</span>
          </>
        ) : (
          <Link className="btn sm" to={`/staff/github?${new URLSearchParams({ add: '1', ...createParams })}`}>
            Create GitHub App
          </Link>
        )}
        {app && (
          <a className="btn ghost sm" href={app.url} target="_blank" rel="noreferrer">
            View on GitHub <ExternalIcon size={12} />
          </a>
        )}
      </div>
    </section>
  );
}
