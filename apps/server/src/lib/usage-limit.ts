import { ApiError } from './openai-compat';

/** Thrown by a provider when the account behind it has run out, rather than the run having failed. */
export class UsageLimitError extends Error {
  constructor(
    message: string,
    readonly resetsAt?: Date,
    /** Only the model in use ran out; the account's other models still work. */
    readonly modelOnly = false,
  ) {
    super(message);
  }
}

/** How Claude Code, Codex, Antigravity and API providers word a used-up plan, quota or balance. */
const LIMIT_TEXT = new RegExp(
  [
    String.raw`(?:hit|reached) your .{0,40}(?:limit|spend cap)`,
    'hit your spend cap',
    'usage limit',
    'rate.?limit(?:ed| exceeded| reached)',
    'too many requests',
    String.raw`(?:status|code|error)\W{0,3}429\b`,
    'quota (?:exceeded|exhausted|reached|will reset)',
    'exceeded .{0,40}quota',
    'exhausted your .{0,40}(?:quota|capacity)',
    'resource_exhausted',
    'out of (?:extra |usage )*credits',
    'insufficient.(?:credits|balance|quota)',
    'credit balance is too low',
    'key limit exceeded',
  ].join('|'),
  'i',
);

/** The usage limit behind a failed run, or null when it failed for another reason. */
export function usageLimitFrom(e: unknown, now = new Date()): UsageLimitError | null {
  if (!(e instanceof Error)) return null;
  if (e instanceof UsageLimitError)
    return e.resetsAt ? e : new UsageLimitError(e.message, resetTime(e.message, now), e.modelOnly);
  const api = e instanceof ApiError ? e : e.cause instanceof ApiError ? e.cause : null;
  // An API says it with the status; its text may mention limits of another kind (context, tokens).
  const limited = api
    ? api.status === 429 || api.status === 402 || /key limit exceeded/i.test(api.message)
    : LIMIT_TEXT.test(e.message);
  return limited ? new UsageLimitError(e.message, api?.retryAt ?? resetTime(e.message, now)) : null;
}

const UNIT_MS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
const DURATION = String.raw`\d+(?:\.\d+)?\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[dhms])(?![a-z])`;
const RELATIVE = new RegExp(String.raw`\b(?:in|after)\s+((?:${DURATION}[\s,]*(?:and\s+)?)+)`, 'i');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const CLOCK = new RegExp(
  String.raw`\b(?:at|on|resets?)\s+(?:(${MONTHS.join('|')})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})?,?\s*(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])m\b`,
  'i',
);

/**
 * When a limit message says it resets: "in 2 days 3 hours", "after 1h2m3s", "resets 11:30pm",
 * "try again at Dec 29th, 2026 3:05 PM" or an ISO time. Clock times are this machine's, as the
 * CLIs print them.
 */
export function resetTime(text: string, now = new Date()): Date | undefined {
  const iso = /\b\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})/.exec(text);
  if (iso) {
    const at = new Date(iso[0]);
    if (!Number.isNaN(at.getTime())) return at;
  }

  const relative = RELATIVE.exec(text);
  if (relative) {
    let ms = 0;
    for (const [, n, unit] of relative[1]!.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi))
      ms += Number(n) * UNIT_MS[unit!.toLowerCase()]!;
    return new Date(now.getTime() + ms);
  }

  const clock = CLOCK.exec(text);
  if (!clock) return undefined;
  const [, month, day, year, hour, minute, half] = clock;
  const at = new Date(now);
  at.setHours((Number(hour) % 12) + (half!.toLowerCase() === 'p' ? 12 : 0), Number(minute ?? 0), 0, 0);
  if (month) {
    at.setFullYear(Number(year ?? now.getFullYear()), MONTHS.indexOf(month.toLowerCase()), Number(day));
    if (!year && at.getTime() < now.getTime() - UNIT_MS.d!) at.setFullYear(at.getFullYear() + 1);
  } else if (at.getTime() < now.getTime() - 5 * UNIT_MS.m!) {
    // Already past today, so it means tomorrow; a few minutes ago means it is resetting now.
    at.setDate(at.getDate() + 1);
  }
  return at;
}
