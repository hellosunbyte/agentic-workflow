import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  connectionPreset,
  engineAccepts,
  ENGINE_LABEL,
  ROLE_LABEL,
  STAFF_ENGINES,
  STAFF_LIMITS,
  type AgentRole,
  type Connection,
  type ProjectSummary,
  type RemoteModel,
  type StaffEngine,
  type StaffMember,
  type StaffMemberInput,
  type ThinkingEffort,
} from '@control-room/shared';
import { KeyIcon, PlusIcon } from '../components/icons';
import { Markdown } from '../components/Markdown';
import { ModelSelect } from '../components/ModelSelect';
import { revealDetail } from '../components/split';
import { TopBar } from '../components/TopBar';
import { api } from '../lib/api';
import { useResource } from '../lib/live';
import {
  avatarHue,
  engineLine,
  ENGINE_HELP,
  initials,
  INSTRUCTION_TEMPLATES,
  providerLabel,
  ROLE_OPTIONS,
} from '../lib/staff';
import './Staff.css';

export const STAFF_TABS = [
  { label: 'Members', to: '/staff/members' },
  { label: 'Connections', to: '/staff/connections' },
];

export function Avatar({ member, size = 32 }: { member: Pick<StaffMember, 'id' | 'name'>; size?: number }) {
  return (
    <span
      className="avatar"
      aria-hidden="true"
      style={
        {
          width: size,
          height: size,
          fontSize: size * 0.4,
          '--hue': avatarHue(member.id),
        } as React.CSSProperties
      }
    >
      {initials(member.name)}
    </span>
  );
}

export function StaffPage() {
  const staff = useResource<StaffMember[]>('/api/staff');
  const connections = useResource<Connection[]>('/api/connections');
  const projects = useResource<ProjectSummary[]>('/api/projects');
  const [params, setParams] = useSearchParams();
  const detailRef = useRef<HTMLElement>(null);
  const members = staff.data ?? [];
  const selectedId = params.get('member');
  const creating = selectedId === 'new';
  const selected = creating ? undefined : (members.find((m) => m.id === selectedId) ?? members[0]);

  const select = (id: string | null) => {
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (id) next.set('member', id);
        else next.delete('member');
        return next;
      },
      { replace: true },
    );
    revealDetail(detailRef.current);
  };

  const reloadAll = async () => {
    await Promise.all([staff.reload(), projects.reload()]);
  };

  return (
    <>
      <TopBar crumbs={[{ label: 'Staff' }]} tabs={STAFF_TABS} />
      <div className="split">
        <section className="list" aria-label="Staff members">
          <div className="list-head">
            <span className="list-title">
              {members.length ? `${members.length} ${members.length === 1 ? 'member' : 'members'}` : 'Staff'}
            </span>
            <button type="button" className="btn primary sm" onClick={() => select('new')}>
              <PlusIcon size={14} /> New member
            </button>
          </div>
          {staff.error && <div className="error-banner list-banner">{staff.error.message}</div>}
          {staff.data && members.length === 0 && !creating && (
            <div className="empty">
              No staff yet. Create agents with their own role, model, API key and instructions, then put them
              on projects.
            </div>
          )}
          {ROLE_OPTIONS.map(({ role, label }) => {
            const group = members.filter((m) => m.role === role);
            if (!group.length) return null;
            return (
              <div key={role}>
                <h2 className="group-title">{label}s</h2>
                <ul className="plain">
                  {group.map((m) => (
                    <li key={m.id}>
                      <button
                        type="button"
                        className="row"
                        aria-current={!creating && m.id === selected?.id}
                        onClick={() => select(m.id)}
                      >
                        <Avatar member={m} />
                        <span className="row-main">
                          <span className="row-title">
                            {m.name}
                            {m.title && <span className="faint"> · {m.title}</span>}
                          </span>
                          <span className="row-sub">{engineLine(m, connections.data ?? [])}</span>
                        </span>
                        <span className="faint row-age">
                          {m.projectIds.length ? `${m.projectIds.length} proj.` : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </section>
        <section className="detail" aria-label="Member detail" ref={detailRef}>
          {staff.data && connections.data && projects.data && (creating || selected) ? (
            <div className="detail-inner">
              <MemberEditor
                key={selected?.id ?? 'new'}
                member={creating ? undefined : selected}
                staff={members}
                connections={connections.data}
                projects={projects.data}
                onSaved={async (id) => {
                  await reloadAll();
                  select(id);
                }}
                onDeleted={async () => {
                  await reloadAll();
                  select(null);
                }}
                onCancel={() => select(null)}
                reload={reloadAll}
              />
            </div>
          ) : (
            <div className="empty empty-state">
              <b>Build your team</b>
              <span>
                Each member is an agent with a role, a model from any provider, and their own instructions.
              </span>
              <button type="button" className="btn primary" onClick={() => select('new')}>
                <PlusIcon size={16} /> New member
              </button>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

const EMPTY: StaffMemberInput = {
  name: '',
  role: 'developer',
  title: '',
  engine: 'api',
  connectionId: null,
  model: '',
  instructions: '',
  pricing: { inPerMTok: 0, outPerMTok: 0 },
};

function toInput(m: StaffMember | undefined): StaffMemberInput {
  if (!m) return EMPTY;
  const { id: _id, projectIds: _p, createdAt: _c, updatedAt: _u, ...input } = m;
  return input;
}

function MemberEditor({
  member,
  staff,
  connections,
  projects,
  onSaved,
  onDeleted,
  onCancel,
  reload,
}: {
  member?: StaffMember;
  staff: StaffMember[];
  connections: Connection[];
  projects: ProjectSummary[];
  onSaved: (id: string) => Promise<void>;
  onDeleted: () => Promise<void>;
  onCancel: () => void;
  reload: () => Promise<void>;
}) {
  const [form, setForm] = useState<StaffMemberInput>(() => {
    const initial = toInput(member);
    if (!member && !initial.connectionId) {
      const first = connections[0];
      return first ? { ...initial, connectionId: first.id } : { ...initial, engine: 'claude' };
    }
    return initial;
  });
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof StaffMemberInput>(k: K, v: StaffMemberInput[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  const usable = connections.filter((c) => engineAccepts(form.engine, c.kind));
  const connection = connections.find((c) => c.id === form.connectionId);

  const setEngine = (engine: StaffEngine) =>
    setForm((f) => {
      const keep =
        f.connectionId && connections.some((c) => c.id === f.connectionId && engineAccepts(engine, c.kind));
      const fallback = engine === 'api' ? (connections[0]?.id ?? null) : null;
      const { effort: _e, ...rest } = f;
      return { ...rest, engine, model: '', connectionId: keep ? f.connectionId : fallback };
    });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatus(undefined);
    try {
      const saved = member
        ? await api.put<StaffMember>(`/api/staff/${member.id}`, form)
        : await api.post<StaffMember>('/api/staff', form);
      setStatus({ ok: true, text: 'Saved' });
      await onSaved(saved.id);
    } catch (err) {
      setStatus({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!member) return;
    const where = member.projectIds.length ? ` They leave ${member.projectIds.length} project(s).` : '';
    if (!confirm(`Remove ${member.name} from Staff?${where}`)) return;
    try {
      await api.del(`/api/staff/${member.id}`);
      await onDeleted();
    } catch (err) {
      setStatus({ ok: false, text: (err as Error).message });
    }
  };

  return (
    <form
      className="stack-lg"
      onSubmit={save}
      aria-label={member ? `Edit ${member.name}` : 'New staff member'}
    >
      <div className="member-head">
        <Avatar member={{ id: member?.id ?? 'new', name: form.name || '?' }} size={48} />
        <div>
          <h1>{member ? member.name : 'New member'}</h1>
          <p className="muted small" style={{ margin: 0 }}>
            {ROLE_LABEL[form.role]} · {ENGINE_LABEL[form.engine]}
          </p>
        </div>
      </div>

      <section className="card stack" aria-labelledby="m-profile">
        <h2 id="m-profile" className="card-title">
          Profile
        </h2>
        <div className="grid-2">
          <label className="field">
            Name
            <input
              className="input"
              value={form.name}
              maxLength={STAFF_LIMITS.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="e.g. Ada"
              required
            />
          </label>
          <label className="field">
            Title <span className="hint">Optional</span>
            <input
              className="input"
              value={form.title}
              maxLength={STAFF_LIMITS.title}
              onChange={(e) => set('title', e.target.value)}
              placeholder="e.g. Frontend specialist"
            />
          </label>
        </div>
        <fieldset className="field role-picker">
          <legend>Role</legend>
          <div className="role-grid">
            {ROLE_OPTIONS.map((r) => (
              <label key={r.role} className={`role-option${form.role === r.role ? ' selected' : ''}`}>
                <input
                  type="radio"
                  name="role"
                  value={r.role}
                  checked={form.role === r.role}
                  onChange={() => set('role', r.role as AgentRole)}
                />
                <b>{r.label}</b>
                <span className="faint small">{r.blurb}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </section>

      <section className="card stack" aria-labelledby="m-model">
        <h2 id="m-model" className="card-title">
          Model
        </h2>
        <div className="grid-2">
          <label className="field">
            Runs on
            <select
              className="select"
              value={form.engine}
              onChange={(e) => setEngine(e.target.value as StaffEngine)}
            >
              {STAFF_ENGINES.map((e) => (
                <option key={e} value={e}>
                  {ENGINE_LABEL[e]}
                </option>
              ))}
            </select>
          </label>
          {form.engine !== 'mock' && (
            <label className="field">
              Connection{' '}
              <Link className="hint" to="/staff/connections">
                Manage
              </Link>
              <select
                className="select"
                value={form.connectionId ?? ''}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    connectionId: e.target.value || null,
                    ...(f.engine === 'api' ? { model: '' } : {}),
                  }))
                }
                required={form.engine === 'api'}
              >
                {form.engine === 'api' ? (
                  <option value="" disabled>
                    {usable.length ? 'Pick a connection' : 'Add a connection first'}
                  </option>
                ) : (
                  <option value="">This machine’s sign-in</option>
                )}
                {usable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({providerLabel(c)})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <p className="hint faint small" style={{ margin: 0 }}>
          {ENGINE_HELP[form.engine]}
        </p>
        {form.engine === 'api' && !connections.length && (
          <div className="callout">
            <KeyIcon size={16} />
            <span>
              Add an OpenRouter, NVIDIA, OpenAI or other connection with your API key to pick from its models.
            </span>
            <Link className="btn sm" to="/staff/connections?add=1">
              Add connection
            </Link>
          </div>
        )}
        {form.engine === 'api' && connection && (
          <ApiModelField
            connection={connection}
            model={form.model}
            effort={form.effort}
            onChange={(model) => set('model', model)}
            onEffort={(effort) =>
              setForm((f) => {
                const { effort: _e, ...rest } = f;
                return effort ? { ...rest, effort } : rest;
              })
            }
          />
        )}
        {(form.engine === 'claude' || form.engine === 'codex' || form.engine === 'gemini') && (
          <div className="field">
            <span id="m-cli-model">Model</span>
            <ModelSelect
              key={form.engine}
              provider={form.engine}
              label="Model"
              value={form.model}
              effort={form.effort}
              onChange={(model, effort) =>
                setForm((f) => {
                  const { effort: _e, ...rest } = f;
                  return { ...rest, model, ...(effort ? { effort } : {}) };
                })
              }
            />
          </div>
        )}
        {form.engine !== 'mock' && form.engine !== 'claude' && (
          <details className="pricing">
            <summary>Cost estimate</summary>
            <p className="hint faint small">
              USD per million tokens, used for budgets when the provider doesn’t report cost. OpenRouter
              reports it, so you can leave these at 0 there.
            </p>
            <div className="grid-2">
              <label className="field">
                Input $ / M tokens
                <input
                  className="input"
                  inputMode="decimal"
                  value={form.pricing.inPerMTok}
                  onChange={(e) =>
                    set('pricing', { ...form.pricing, inPerMTok: Math.max(0, Number(e.target.value) || 0) })
                  }
                />
              </label>
              <label className="field">
                Output $ / M tokens
                <input
                  className="input"
                  inputMode="decimal"
                  value={form.pricing.outPerMTok}
                  onChange={(e) =>
                    set('pricing', { ...form.pricing, outPerMTok: Math.max(0, Number(e.target.value) || 0) })
                  }
                />
              </label>
            </div>
          </details>
        )}
      </section>

      <InstructionsField
        role={form.role}
        name={form.name}
        value={form.instructions}
        onChange={(v) => set('instructions', v)}
      />

      {member && <ProjectsField member={member} staff={staff} projects={projects} reload={reload} />}

      <div className="save-bar">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? 'Saving…' : member ? 'Save member' : 'Create member'}
        </button>
        {!member && (
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        {member && (
          <button type="button" className="btn danger" onClick={remove}>
            Remove
          </button>
        )}
        {status && (
          <div className={status.ok ? 'ok-banner' : 'error-banner'} role="status">
            {status.text}
          </div>
        )}
      </div>
    </form>
  );
}

const API_EFFORTS: ThinkingEffort[] = ['low', 'medium', 'high'];

function ApiModelField({
  connection,
  model,
  effort,
  onChange,
  onEffort,
}: {
  connection: Connection;
  model: string;
  effort?: ThinkingEffort;
  onChange: (model: string) => void;
  onEffort: (effort: ThinkingEffort | undefined) => void;
}) {
  const [models, setModels] = useState<RemoteModel[]>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const preset = connectionPreset(connection.kind);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(undefined);
    api
      .get<RemoteModel[]>(`/api/connections/${connection.id}/models${refresh ? '?refresh=1' : ''}`)
      .then((m) => live && setModels(m))
      .catch((e: Error) => live && setError(e.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [connection.id, refresh]);

  const info = models?.find((m) => m.id === model);
  const listId = `models-${connection.id}`;

  return (
    <div className="stack">
      <label className="field">
        Model{' '}
        <span className="hint">
          {loading
            ? 'Loading models…'
            : models
              ? `${models.length} available from ${connection.name}; type to search`
              : 'Type the model ID'}
        </span>
        <div className="row-inline">
          <input
            className="input mono"
            list={listId}
            value={model}
            onChange={(e) => onChange(e.target.value.trim())}
            placeholder={
              connection.kind === 'nvidia' ? 'e.g. meta/llama-3.3-70b-instruct' : 'e.g. vendor/model-name'
            }
            maxLength={200}
            spellCheck={false}
            required
          />
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setRefresh((n) => n + 1)}
            disabled={loading}
          >
            Refresh
          </button>
        </div>
        <datalist id={listId}>
          {models?.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name && m.name !== m.id ? m.name : undefined}
            </option>
          ))}
        </datalist>
      </label>
      {error && <div className="error-banner">{error}</div>}
      {info && (
        <p className="model-info small">
          {info.name && <b>{info.name}</b>}
          {info.contextLength ? <span>{Math.round(info.contextLength / 1000)}k context</span> : null}
          {info.pricing ? (
            <span>
              ${info.pricing.inPerMTok} in / ${info.pricing.outPerMTok} out per M tokens
            </span>
          ) : null}
          {info.tools === false && (
            <span className="warn">This model doesn’t list tool calling; it can’t read or edit code.</span>
          )}
          {info.tools === true && <span className="ok">Supports tool calling</span>}
        </p>
      )}
      {preset.effortParam && (
        <label className="field narrow-field">
          Thinking effort <span className="hint">For reasoning models</span>
          <select
            className="select"
            value={effort ?? ''}
            onChange={(e) => onEffort((e.target.value || undefined) as ThinkingEffort | undefined)}
          >
            <option value="">Model default</option>
            {API_EFFORTS.map((e) => (
              <option key={e} value={e}>
                {e[0]!.toUpperCase() + e.slice(1)}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

function InstructionsField({
  role,
  name,
  value,
  onChange,
}: {
  role: AgentRole;
  name: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<string>();
  const file = useRef<HTMLInputElement>(null);

  const load = async (f: File | undefined) => {
    setError(undefined);
    if (!f) return;
    if (f.size > STAFF_LIMITS.instructions * 2) {
      setError(
        `${f.name} is too large; keep instructions under ${STAFF_LIMITS.instructions / 1000}k characters.`,
      );
      return;
    }
    const text = await f.text();
    onChange(text.slice(0, STAFF_LIMITS.instructions));
    setPreview(false);
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([value], { type: 'text/markdown' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(name || 'member').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-instructions.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="card stack" aria-labelledby="m-instructions">
      <div className="card-head">
        <div>
          <h2 id="m-instructions" className="card-title">
            Instructions
          </h2>
          <p className="muted small">
            Markdown added to the {ROLE_LABEL[role].toLowerCase()} role’s built-in instructions on every run:
            conventions, stack, tone, things to avoid.
          </p>
        </div>
        <div className="chips" role="group" aria-label="Instructions view" style={{ flex: 'none' }}>
          <button type="button" className="chip" aria-pressed={!preview} onClick={() => setPreview(false)}>
            Write
          </button>
          <button type="button" className="chip" aria-pressed={preview} onClick={() => setPreview(true)}>
            Preview
          </button>
        </div>
      </div>
      {preview ? (
        <div className="markdown-preview">
          <Markdown source={value} />
        </div>
      ) : (
        <textarea
          className="textarea mono"
          rows={16}
          value={value}
          maxLength={STAFF_LIMITS.instructions}
          onChange={(e) => onChange(e.target.value)}
          placeholder="# How I work&#10;&#10;- Prefer small, focused changes…"
          aria-label="Instructions (Markdown)"
          spellCheck={false}
        />
      )}
      {error && <div className="error-banner">{error}</div>}
      <div className="actions">
        <button type="button" className="btn ghost sm" onClick={() => file.current?.click()}>
          Load .md file
        </button>
        <input
          ref={file}
          type="file"
          accept=".md,.markdown,.txt,text/markdown,text/plain"
          hidden
          onChange={(e) => {
            void load(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <button type="button" className="btn ghost sm" onClick={download} disabled={!value.trim()}>
          Download .md
        </button>
        {!value.trim() && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => onChange(INSTRUCTION_TEMPLATES[role])}
          >
            Start from a template
          </button>
        )}
        <span className="faint small" style={{ marginLeft: 'auto' }}>
          {value.length.toLocaleString()} / {STAFF_LIMITS.instructions.toLocaleString()}
        </span>
      </div>
    </section>
  );
}

function ProjectsField({
  member,
  staff,
  projects,
  reload,
}: {
  member: StaffMember;
  staff: StaffMember[];
  projects: ProjectSummary[];
  reload: () => Promise<void>;
}) {
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<string | null>(null);

  const toggle = async (projectId: string, on: boolean) => {
    setError(undefined);
    setPending(projectId);
    const current = staff.filter((m) => m.projectIds.includes(projectId)).map((m) => m.id);
    const next = on ? [...new Set([...current, member.id])] : current.filter((id) => id !== member.id);
    try {
      await api.put(`/api/projects/${projectId}/staff`, { staffIds: next });
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(null);
    }
  };

  return (
    <section className="card stack" aria-labelledby="m-projects">
      <h2 id="m-projects" className="card-title">
        Projects
      </h2>
      <p className="muted small" style={{ margin: 0 }}>
        On a project, {member.name} replaces the default {ROLE_LABEL[member.role].toLowerCase()} team. Changes
        apply right away.
      </p>
      {projects.length === 0 ? (
        <p className="faint small">No projects yet.</p>
      ) : (
        <ul className="plain stack">
          {projects.map((p) => {
            const on = member.projectIds.includes(p.id);
            return (
              <li key={p.id}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={pending !== null}
                    onChange={(e) => void toggle(p.id, e.target.checked)}
                  />
                  <span>
                    {p.name} <span className="faint small">· {p.repo}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {error && <div className="error-banner">{error}</div>}
    </section>
  );
}
