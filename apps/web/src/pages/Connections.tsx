import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import {
  CONNECTION_PRESETS,
  connectionPreset,
  type Connection,
  type ConnectionKind,
  type StaffMember,
} from '@control-room/shared';
import { CloseIcon, ExternalIcon, KeyIcon, PlusIcon } from '../components/icons';
import { TopBar } from '../components/TopBar';
import { api } from '../lib/api';
import { useResource } from '../lib/live';
import { providerLabel } from '../lib/staff';
import { STAFF_TABS } from './Staff';
import './Staff.css';

type TestResult = { ok: true; models: number } | { ok: false; error: string };

export function ConnectionsPage() {
  const { data, error, reload } = useResource<Connection[]>('/api/connections');
  const staff = useResource<StaffMember[]>('/api/staff');
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<Connection | 'new' | null>(params.get('add') ? 'new' : null);
  const [tests, setTests] = useState<Record<string, TestResult | 'running'>>({});
  const [status, setStatus] = useState<string>();

  const close = () => {
    setEditing(null);
    if (params.get('add')) setParams({}, { replace: true });
  };

  const test = async (c: Connection) => {
    setTests((t) => ({ ...t, [c.id]: 'running' }));
    const r = await api
      .post<TestResult>('/api/connections/test', { id: c.id, kind: c.kind, baseUrl: c.baseUrl })
      .catch((e: Error) => ({ ok: false as const, error: e.message }));
    setTests((t) => ({ ...t, [c.id]: r }));
  };

  const remove = async (c: Connection) => {
    if (!confirm(`Remove ${c.name}? Its saved API key is deleted.`)) return;
    setStatus(undefined);
    try {
      await api.del(`/api/connections/${c.id}`);
      await reload();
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
            <h1>Connections</h1>
            <p className="page-sub">
              Provider accounts your staff run on. Keys are encrypted on this machine and never shown again.
            </p>
          </div>
          <button type="button" className="btn primary" onClick={() => setEditing('new')}>
            <PlusIcon size={16} /> Add connection
          </button>
        </div>
        {(error || status) && <div className="error-banner">{status ?? error?.message}</div>}
        {data && data.length === 0 && (
          <div className="card empty empty-state">
            <KeyIcon size={24} />
            <b>No connections yet</b>
            <span>
              Add an API key from OpenRouter, NVIDIA Build, OpenAI, Anthropic, Google, Groq, Together,
              DeepSeek, Mistral, xAI, Fireworks, or a local Ollama or LM Studio server.
            </span>
            <button type="button" className="btn primary" onClick={() => setEditing('new')}>
              <PlusIcon size={16} /> Add connection
            </button>
          </div>
        )}
        <ul className="plain stack">
          {data?.map((c) => {
            const users = (staff.data ?? []).filter((m) => m.connectionId === c.id);
            const t = tests[c.id];
            return (
              <li key={c.id} className="card connection-card">
                <div className="connection-main">
                  <div className="connection-title">
                    <b>{c.name}</b>
                    <span className="pill tone-idle">{providerLabel(c)}</span>
                  </div>
                  <span className="mono small faint">{c.baseUrl}</span>
                  <span className="small muted">
                    {c.hasKey ? `Key ••••${c.keyHint}` : 'No key'}
                    {' · '}
                    {users.length ? `Used by ${users.map((u) => u.name).join(', ')}` : 'Not used yet'}
                  </span>
                  {t && t !== 'running' && (
                    <span className={`small ${t.ok ? 'ok-text' : 'error-text'}`} role="status">
                      {t.ok ? `Connected · ${t.models} models available` : t.error}
                    </span>
                  )}
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={t === 'running'}
                    onClick={() => void test(c)}
                  >
                    {t === 'running' ? 'Testing…' : 'Test'}
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => setEditing(c)}>
                    Edit
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => void remove(c)}>
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {editing && (
        <ConnectionDialog
          connection={editing === 'new' ? undefined : editing}
          onClose={close}
          onSaved={async () => {
            await reload();
            close();
          }}
        />
      )}
    </>
  );
}

function ConnectionDialog({
  connection,
  onClose,
  onSaved,
}: {
  connection?: Connection;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [kind, setKind] = useState<ConnectionKind>(connection?.kind ?? 'openrouter');
  const preset = connectionPreset(kind);
  const [name, setName] = useState(connection?.name ?? preset.label);
  const [nameTouched, setNameTouched] = useState(!!connection);
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? preset.baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [error, setError] = useState<string>();
  const [test, setTest] = useState<TestResult | 'running'>();
  const [busy, setBusy] = useState(false);

  const pickKind = (k: ConnectionKind) => {
    const next = connectionPreset(k);
    setKind(k);
    if (!nameTouched) setName(next.label);
    setBaseUrl(next.baseUrl);
    setTest(undefined);
  };

  // The server sends a saved key only to the provider and URL it was saved for.
  const trimUrl = (u: string) => u.trim().replace(/\/+$/, '');
  const moved =
    !!connection?.hasKey && (kind !== connection.kind || trimUrl(baseUrl) !== trimUrl(connection.baseUrl));
  const keyField = (): { apiKey?: string } =>
    apiKey ? { apiKey } : clearKey ? { apiKey: '' } : connection ? {} : { apiKey: '' };

  const runTest = async () => {
    setTest('running');
    const r = await api
      .post<TestResult>('/api/connections/test', { id: connection?.id, kind, baseUrl, ...keyField() })
      .catch((e: Error) => ({ ok: false as const, error: e.message }));
    setTest(r);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      if (connection)
        await api.patch(`/api/connections/${connection.id}`, { name, kind, baseUrl, ...keyField() });
      else await api.post('/api/connections', { name, kind, baseUrl, ...keyField() });
      await onSaved();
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
        aria-labelledby="conn-title"
        onSubmit={submit}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="modal-head">
          <h2 id="conn-title">{connection ? `Edit ${connection.name}` : 'Add a connection'}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </div>
        <label className="field">
          Provider
          <select
            className="select"
            value={kind}
            onChange={(e) => pickKind(e.target.value as ConnectionKind)}
          >
            {CONNECTION_PRESETS.map((p) => (
              <option key={p.kind} value={p.kind}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Name <span className="hint">Shown when you pick a connection</span>
          <input
            className="input"
            value={name}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
            required
          />
        </label>
        <label className="field">
          API base URL <span className="hint">OpenAI-compatible, usually ending in /v1</span>
          <input
            className="input mono"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://…/v1"
            spellCheck={false}
            required
          />
        </label>
        <label className="field">
          API key{' '}
          {preset.keyUrl && (
            <a className="hint" href={preset.keyUrl} target="_blank" rel="noreferrer">
              Get a key <ExternalIcon size={12} />
            </a>
          )}
          <input
            className="input mono"
            type="password"
            value={apiKey}
            onChange={(e) => {
              setApiKey(e.target.value);
              setClearKey(false);
            }}
            autoComplete="off"
            spellCheck={false}
            placeholder={
              moved
                ? 'Enter the key again for the new provider or URL'
                : connection?.hasKey
                  ? `••••${connection.keyHint} saved; type to replace`
                  : preset.keyOptional
                    ? 'Optional for local servers'
                    : 'Paste your key'
            }
            required={(!connection && !preset.keyOptional) || (moved && !clearKey)}
          />
        </label>
        {connection?.hasKey && !apiKey && (
          <label className="check">
            <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} />
            Remove the saved key
          </label>
        )}
        <p className="hint faint small" style={{ margin: 0 }}>
          The key is encrypted and kept on this machine. The built-in agent keeps it out of the commands it
          runs, but Claude Code and Gemini get it as an environment variable, so their shell commands can read
          it. Only point those at repos you trust.
        </p>
        {test && test !== 'running' && (
          <div className={test.ok ? 'ok-banner' : 'error-banner'} role="status">
            {test.ok ? `Connected · ${test.models} models available` : test.error}
          </div>
        )}
        {error && <div className="error-banner">{error}</div>}
        <div className="actions end">
          <button
            type="button"
            className="btn ghost"
            onClick={() => void runTest()}
            disabled={test === 'running'}
          >
            {test === 'running' ? 'Testing…' : 'Test connection'}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {connection ? 'Save' : 'Add connection'}
          </button>
        </div>
      </form>
    </div>
  );
}
