import { useState } from 'react';
import { describeLimit, type Agent, type UsageLimit } from '@control-room/shared';
import { api } from '../lib/api';
import './UsageLimits.css';

const names = new Intl.ListFormat('en', { type: 'conjunction' });

/** Tells you which agents are waiting out a usage limit, and lets you send them back early. */
export function UsageLimits({
  projectId,
  limits = [],
  agents,
  onRetry,
}: {
  projectId: string;
  limits?: UsageLimit[];
  agents: Agent[];
  onRetry(): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!limits.length) return null;

  const retry = async (limitId: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await api.post(`/api/projects/${projectId}/usage-limits/retry`, { limitId });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      await onRetry();
      setBusy(false);
    }
  };

  return (
    <div className="usage-limits" role="status">
      {limits.map((limit) => {
        const paused = agents.filter((a) => limit.agentIds.includes(a.id)).map((a) => a.name);
        return (
          <div className="error-banner usage-limit" key={limit.id}>
            <div>
              <strong>{describeLimit(limit)}</strong>
              <p>
                {names.format(paused)} {paused.length === 1 ? 'is' : 'are'} paused and will continue
                automatically.
              </p>
              <p className="usage-limit-detail">{limit.message}</p>
            </div>
            <button
              type="button"
              className="btn ghost sm"
              disabled={busy}
              aria-label={`Try ${limit.label} again now`}
              onClick={() => void retry(limit.id)}
            >
              Try now
            </button>
          </div>
        );
      })}
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
