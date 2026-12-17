import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { TopBar } from '../components/TopBar';
import { api } from '../lib/api';
import type { SettingsResponse } from '../lib/github';
import { useResource } from '../lib/live';

export function SettingsPage() {
  const { data, reload } = useResource<SettingsResponse>('/api/settings');
  const [token, setToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [appUrl, setAppUrl] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!data || loaded) return;
    setToken(data.telegramBotToken);
    setChatId(data.telegramChatId);
    setAppUrl(data.appUrl || window.location.origin);
    setLoaded(true);
  }, [data, loaded]);

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    setStatus(undefined);
    try {
      await api.put('/api/settings', { telegramBotToken: token, telegramChatId: chatId, appUrl });
      await reload();
      setStatus({ ok: true, text: 'Saved' });
      return true;
    } catch (err) {
      setStatus({ ok: false, text: (err as Error).message });
      return false;
    }
  };

  const test = async () => {
    if (!(await save())) return;
    try {
      await api.post('/api/settings/telegram/test');
      setStatus({ ok: true, text: 'Test message sent. Check Telegram.' });
    } catch (err) {
      setStatus({ ok: false, text: (err as Error).message });
    }
  };

  return (
    <>
      <TopBar crumbs={[{ label: 'Settings' }]} />
      <div className="page narrow">
        <div className="page-head">
          <div>
            <h1>Settings</h1>
            <p className="page-sub">Connections for every project on this machine.</p>
          </div>
        </div>

        <section className="card stack" aria-labelledby="gh">
          <h2 id="gh" className="card-title">
            GitHub
            {data && (
              <span
                className={`pill tone-${data.github.mode === 'fake' ? 'idle' : data.github.tokenConfigured ? 'done' : 'attention'}`}
              >
                {data.github.mode === 'fake'
                  ? 'Offline'
                  : data.github.tokenConfigured
                    ? 'Connected'
                    : 'No token'}
              </span>
            )}
          </h2>
          {data && (
            <p className="muted" style={{ margin: 0 }}>
              {data.github.mode === 'fake' ? (
                <>
                  Offline mode (<code>GITHUB_MODE=fake</code>): issues and PRs live in a local stand-in, with
                  a real git repository under the data folder.
                </>
              ) : data.github.tokenConfigured ? (
                <>
                  Connected with the personal access token from <code>.env</code> (<code>GITHUB_TOKEN</code>
                  ).
                </>
              ) : (
                <>
                  No token. Create a fine-grained token for your repositories with{' '}
                  <b>Contents, Issues and Pull requests: read and write</b> and{' '}
                  <b>Checks and Metadata: read</b>, set it as <code>GITHUB_TOKEN</code> in <code>.env</code>,
                  then restart.
                </>
              )}
            </p>
          )}
          <p className="faint small" style={{ margin: 0 }}>
            The token stays in <code>.env</code> on this machine. It is never shown here or sent to the
            browser.
          </p>
        </section>

        <section className="card stack" aria-labelledby="agents">
          <h2 id="agents" className="card-title">
            Agents
          </h2>
          <p className="muted" style={{ margin: 0 }}>
            Agents use your Claude, Codex or Gemini login: sign in once on this machine with{' '}
            <code>claude</code>, <code>codex login</code> or <code>agy</code> (Gemini). Pick the provider per
            role in each project’s settings. To run agents on API keys (OpenRouter, NVIDIA, OpenAI and more)
            with their own models and instructions, add them in <Link to="/staff/members">Staff</Link>.
            {data?.providerOverride && (
              <>
                {' '}
                All agents are currently forced to <b>{data.providerOverride}</b> (AGENT_PROVIDER_OVERRIDE).
              </>
            )}
          </p>
        </section>

        <form className="card stack" aria-labelledby="tg" onSubmit={save}>
          <h2 id="tg" className="card-title">
            Telegram{' '}
            <span className={`pill tone-${data?.telegram.enabled ? 'done' : 'idle'}`}>
              {data?.telegram.enabled ? 'On' : 'Off'}
            </span>
          </h2>
          <p className="muted" style={{ margin: 0 }}>
            Get each decision on your phone with a button per option. Create a bot with @BotFather, send it
            any message, then find your chat id at <code>api.telegram.org/bot&lt;token&gt;/getUpdates</code>.
          </p>
          <div className="grid-2">
            <label className="field">
              Bot token
              <input
                className="input"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="123456:ABC…"
              />
            </label>
            <label className="field">
              Chat id
              <input
                className="input"
                value={chatId}
                onChange={(e) => setChatId(e.target.value)}
                spellCheck={false}
                placeholder="e.g. 123456789"
              />
            </label>
          </div>
          <label className="field">
            App address <span className="hint">For “Open in Control Room” links in messages.</span>
            <input
              className="input"
              value={appUrl}
              onChange={(e) => setAppUrl(e.target.value)}
              spellCheck={false}
            />
          </label>
          {status && (
            <div className={status.ok ? 'ok-banner' : 'error-banner'} role="status">
              {status.text}
            </div>
          )}
          <div className="actions">
            <button type="submit" className="btn primary">
              Save
            </button>
            <button type="button" className="btn ghost" onClick={test} disabled={!token || !chatId}>
              Send a test message
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
