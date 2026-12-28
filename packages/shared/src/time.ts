/** Monday 00:00 UTC of the week containing `d`. "This week" counts use it. */
export function startOfWeek(d: Date = new Date()): Date {
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
}

/** "4 min", "2 h", "3 d" */
export function shortAge(fromIso: string, now: Date = new Date()): string {
  const s = Math.max(0, (now.getTime() - new Date(fromIso).getTime()) / 1000);
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

/** "1 h 10 min" */
export function duration(fromIso: string, toIso: string): string {
  const m = Math.max(0, Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** "11:30 PM", or "Dec 30, 3:05 PM" on another day */
export function clockTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const day = d.toDateString() === now.toDateString() ? {} : ({ month: 'short', day: 'numeric' } as const);
  return d.toLocaleString('en-US', { ...day, hour: 'numeric', minute: '2-digit' }).replace(/\u202f/g, ' ');
}

/** "Claude usage limit reached, resets 11:30 PM" */
export function describeLimit(
  limit: { label: string; resetsAt: string | null; until: string },
  now: Date = new Date(),
): string {
  return `${limit.label} usage limit reached, ${limit.resetsAt ? 'resets' : 'next try'} ${clockTime(limit.until, now)}`;
}

/** "just now" or "4 min ago" */
export function ago(fromIso: string, now: Date = new Date()): string {
  const a = shortAge(fromIso, now);
  return a === 'now' ? 'just now' : `${a} ago`;
}
