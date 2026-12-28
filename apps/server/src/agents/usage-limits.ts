import { describeLimit, type UsageLimit } from '@control-room/shared';
import type { Store } from '../db/store';
import type { UsageLimitError } from '../lib/usage-limit';

/** Who pays for a run: a Staff connection, or a provider's sign-in on this machine. */
export interface Account {
  id: string;
  label: string;
  model: string;
}

export type AccountLimit = Omit<UsageLimit, 'agentIds'>;

/** An agent could not run, or had to stop, because its account is out of usage. */
export class UsagePausedError extends Error {
  constructor(readonly limit: AccountLimit) {
    super(describeLimit(limit));
  }
}

type Saved = Omit<AccountLimit, 'id'> & { attempts: number };

const KEY = 'usageLimits';
const MINUTE = 60_000;
/** Without a reset time, try again after 2 minutes, then 4, 8, 16 and every 30. */
const recheckDelay = (attempts: number) => Math.min(2 ** attempts, 30) * MINUTE;
/** A limit this long after the last one ended is a new one, not a failed recheck. */
const NEW_LIMIT_AFTER = 10 * MINUTE;

/**
 * Accounts that ran out of usage, shared by every project that uses them. Kept in the database, so
 * a restart doesn't send every agent back to an account that is still out.
 */
export class UsageLimits {
  constructor(private store: Store) {}

  private all(): Record<string, Saved> {
    return this.store.getState<Record<string, Saved>>(KEY) ?? {};
  }

  /** The limit an account is waiting out, if any. */
  active(account: Account, now = Date.now()): AccountLimit | null {
    const all = this.all();
    for (const id of [account.id, modelKey(account)]) {
      const saved = all[id];
      if (saved && Date.parse(saved.until) > now) return toLimit(id, saved);
    }
    return null;
  }

  /** Records that a run was refused. `isNew` is false for agents that hit a limit already known. */
  hit(account: Account, error: UsageLimitError, now = Date.now()): { limit: AccountLimit; isNew: boolean } {
    const all = this.all();
    const id = error.modelOnly ? modelKey(account) : account.id;
    const before = all[id];
    const ended = before ? now - Date.parse(before.until) : Infinity;
    // A reset time that has passed while the account still refuses says nothing about when to retry.
    const resetsAt = error.resetsAt && error.resetsAt.getTime() > now ? error.resetsAt : null;
    if (before && ended < 0 && (before.resetsAt || !resetsAt))
      return { limit: toLimit(id, before), isNew: false };

    const isNew = ended > NEW_LIMIT_AFTER;
    const attempts = isNew ? 1 : before!.attempts + (ended < 0 ? 0 : 1);
    const wait = resetsAt ? resetsAt.getTime() - now : recheckDelay(attempts);
    const saved: Saved = {
      label: error.modelOnly && account.model ? `${account.label} (${account.model})` : account.label,
      message: error.message.slice(0, 500),
      resetsAt: resetsAt?.toISOString() ?? null,
      until: new Date(now + Math.max(wait, MINUTE)).toISOString(),
      attempts,
    };
    this.store.putState(KEY, { ...all, [id]: saved });
    return { limit: toLimit(id, saved), isNew };
  }

  /** The account answered again after its limit ended, so the next refusal is a new limit. */
  recovered(account: Account, now = Date.now()) {
    const all = this.all();
    const ended = [account.id, modelKey(account)].filter((id) => all[id] && Date.parse(all[id].until) <= now);
    if (ended.length) this.forget(ended);
  }

  /** Lets an account's agents try again now, e.g. after adding credits or changing the key. */
  retry(id: string) {
    this.forget(Object.keys(this.all()).filter((k) => k === id || k.startsWith(`${id}|`)));
  }

  private forget(ids: string[]) {
    this.store.putState(
      KEY,
      Object.fromEntries(Object.entries(this.all()).filter(([id]) => !ids.includes(id))),
    );
  }
}

const modelKey = (a: Account) => `${a.id}|${a.model}`;

const toLimit = (id: string, { label, message, resetsAt, until }: Saved): AccountLimit => ({
  id,
  label,
  message,
  resetsAt,
  until,
});
