import { useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import {
  repoName,
  type ProjectSettingsPatch,
  type ProjectSummary,
  type ProviderId,
  type ThinkingEffort,
} from '@control-room/shared';
import { AttachIcon, CloseIcon } from '../components/icons';
import { emptyRepoChoice, RepoPicker, repoChoiceError, type RepoChoice } from '../components/RepoPicker';
import { TopBar } from '../components/TopBar';
import { ModelSelect } from '../components/ModelSelect';
import { api } from '../lib/api';

const TEMPLATES: { label: string; brief: string }[] = [
  {
    label: 'Port a game to the web',
    brief:
      'Port my game to run in the browser. Describe the language, engine and libraries it uses today, how it handles graphics, input, audio and saves, and any size or performance limits. Gameplay must match the original.',
  },
  {
    label: 'New web app',
    brief:
      'Build a web app that … Describe who uses it, the main screens and actions, the data it stores, how people sign in, and the tech you prefer.',
  },
  {
    label: 'Fix bugs in an existing repo',
    brief:
      'Fix the open bugs in this repository. Start with the issues labelled bug, reproduce each one with a failing test first, then fix it. Don’t change public APIs.',
  },
];

const TEXT_TYPES = /\.(md|txt|markdown|json|ya?ml|csv|html?|xml|ts|js|py|c|cpp|h|rs|go)$/i;

export function NewProjectPage() {
  const navigate = useNavigate();
  const fileInput = useRef<HTMLInputElement>(null);
  const [brief, setBrief] = useState('');
  const [repo, setRepo] = useState<RepoChoice>(emptyRepoChoice);
  const [name, setName] = useState('');
  const [baseBranch, setBaseBranch] = useState('main');
  const [docs, setDocs] = useState<{ name: string; text: string }[]>([]);
  const [autoMerge, setAutoMerge] = useState(true);
  const [askDeps, setAskDeps] = useState(true);
  const [askEvery, setAskEvery] = useState(false);
  const [budget, setBudget] = useState('120');
  const [provider, setProvider] = useState<ProviderId>('claude');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<ThinkingEffort>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const attach = async (files: FileList | null) => {
    if (!files) return;
    const added: { name: string; text: string }[] = [];
    for (const f of Array.from(files)) {
      if (!TEXT_TYPES.test(f.name) || f.size > 500_000) {
        setError(`${f.name}: attach text documents up to 500 KB (Markdown, text, JSON, code).`);
        continue;
      }
      added.push({ name: f.name, text: await f.text() });
    }
    setDocs((d) => [...d, ...added]);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(undefined);
    if (!brief.trim()) return setError('Describe what the agents should build.');
    const repoError = repoChoiceError(repo);
    if (repoError) return setError(repoError);
    const local = repo.source === 'local';
    const fullBrief = [
      brief.trim(),
      ...docs.map((d) => `\n\n## Attached: ${d.name}\n\n${d.text.trim()}`),
    ].join('');
    const settings: ProjectSettingsPatch = {
      weeklyBudgetUsd: Math.max(0, Number(budget) || 0),
      mergeRules: {
        autoMerge,
        askBeforeEveryMerge: askEvery,
        holdOnNewDependency: askDeps,
        holdOnInterfaceChange: askDeps,
      },
      providers: {
        planner: { provider, model, ...(effort ? { effort } : {}) },
        developer: { provider, model, ...(effort ? { effort } : {}) },
        qa: { provider, model, ...(effort ? { effort } : {}) },
        reviewer: { provider, model, ...(effort ? { effort } : {}) },
      },
    };
    setBusy(true);
    try {
      const p = await api.post<ProjectSummary>('/api/projects', {
        name: name.trim() || repoName(repo.repo.trim()),
        brief: fullBrief,
        repo: repo.repo.trim(),
        // A local folder left on the default lets the server pick main, master or the checked-out branch.
        baseBranch: local && baseBranch.trim() === 'main' ? undefined : baseBranch.trim() || 'main',
        ...(local && repo.initGit ? { initGit: true } : {}),
        settings,
        generatePlan: true,
      });
      navigate(`/projects/${p.id}/canvas`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <>
      <TopBar crumbs={[{ label: 'Projects', to: '/projects' }, { label: 'New project' }]} />
      <div className="dots new-project">
        <form className="new-project-form" onSubmit={submit} aria-label="Describe your project">
          <h1>What should the agents build?</h1>
          <p className="muted center">
            Explain it like you would to a new team. The planner turns it into a canvas of agents and tasks
            for you to approve.
          </p>

          <div className="card brief-box">
            <label htmlFor="brief" className="sr-only">
              Project description
            </label>
            <textarea
              id="brief"
              rows={7}
              className="brief-input"
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              placeholder="Port Skyrunner, my 2014 C++ platformer for Windows, to the browser…"
            />
            {docs.length > 0 && (
              <ul className="attachments" aria-label="Attached documents">
                {docs.map((d, i) => (
                  <li key={i}>
                    {d.name}
                    <button
                      type="button"
                      aria-label={`Remove ${d.name}`}
                      onClick={() => setDocs((all) => all.filter((_, j) => j !== i))}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="brief-actions">
              <button type="button" className="btn ghost lg" onClick={() => fileInput.current?.click()}>
                <AttachIcon size={16} />
                Attach docs
              </button>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  void attach(e.target.files);
                  e.target.value = '';
                }}
              />
              <RepoPicker value={repo} onChange={setRepo} />
              <button type="submit" className="btn primary lg" disabled={busy}>
                {busy ? 'Creating…' : 'Generate plan'}
              </button>
            </div>
          </div>

          <details className="rules">
            <summary>
              Rules and budget · {autoMerge && !askEvery ? 'auto-merge low-risk work' : 'you merge every PR'}
              {askDeps ? ', ask me before new dependencies' : ''}, ${budget || 0} / week
            </summary>
            <div className="rules-body">
              <label className="check">
                <input type="checkbox" checked={autoMerge} onChange={(e) => setAutoMerge(e.target.checked)} />
                Auto-merge when tests pass and the reviewer approves
              </label>
              <label className="check">
                <input type="checkbox" checked={askDeps} onChange={(e) => setAskDeps(e.target.checked)} />
                Ask me before adding dependencies or changing interfaces
              </label>
              <label className="check">
                <input type="checkbox" checked={askEvery} onChange={(e) => setAskEvery(e.target.checked)} />
                Ask me before every merge
              </label>
              <div className="rules-grid">
                <label className="field">
                  Weekly budget (USD)
                  <input
                    className="input"
                    inputMode="decimal"
                    value={budget}
                    onChange={(e) => setBudget(e.target.value.replace(/[^0-9.]/g, ''))}
                  />
                </label>
                <div className="provider-choice">
                  <label className="field">
                    Agents run on
                    <select
                      className="select"
                      value={provider}
                      onChange={(e) => {
                        setProvider(e.target.value as ProviderId);
                        setModel('');
                        setEffort(undefined);
                      }}
                    >
                      <option value="claude">Claude (subscription login)</option>
                      <option value="codex">Codex (subscription login)</option>
                      <option value="gemini">Gemini (Google sign-in)</option>
                      <option value="mock">Mock agents (demo)</option>
                    </select>
                  </label>
                  <div className="field">
                    <span>Model</span>
                    <ModelSelect
                      key={provider}
                      provider={provider}
                      value={model}
                      effort={effort}
                      onChange={(nextModel, nextEffort) => {
                        setModel(nextModel);
                        setEffort(nextEffort);
                      }}
                      label="Model"
                    />
                  </div>
                </div>
                <label className="field">
                  Project name
                  <input
                    className="input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={repoName(repo.repo.trim()) || 'From the repo name'}
                  />
                </label>
                <label className="field">
                  Base branch
                  <input
                    className="input"
                    value={baseBranch}
                    onChange={(e) => setBaseBranch(e.target.value)}
                  />
                </label>
              </div>
              <span className="faint" style={{ fontSize: 12 }}>
                Model availability depends on your account. Set different models per role, team size, tests
                and merge rules in project settings.
              </span>
            </div>
          </details>

          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}

          <div className="templates">
            <span className="faint">Start from:</span>
            {TEMPLATES.map((t) => (
              <button key={t.label} type="button" className="btn ghost sm" onClick={() => setBrief(t.brief)}>
                {t.label}
              </button>
            ))}
          </div>
        </form>
      </div>
    </>
  );
}
