/** Asia/Yangon calendar helpers for leaderboard period keys. */

export type LeaderboardPeriod = 'day' | 'week' | 'all';

export function yangonParts(d = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Yangon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(d).map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
  };
}

export function yangonDateKey(d = new Date()): string {
  const { year, month, day } = yangonParts(d);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** ISO-like week key in Yangon local calendar date (Mon-based). */
export function yangonWeekKey(d = new Date()): string {
  const { year, month, day } = yangonParts(d);
  // Construct UTC noon for that Yangon calendar day to avoid DST issues
  const utc = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  // Monday-based ISO week
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function currentPeriodKeys(d = new Date()): Array<{
  period: LeaderboardPeriod;
  periodKey: string;
}> {
  return [
    { period: 'day', periodKey: yangonDateKey(d) },
    { period: 'week', periodKey: yangonWeekKey(d) },
    { period: 'all', periodKey: 'all' },
  ];
}

export function resolvePeriodKey(
  period: LeaderboardPeriod,
  d = new Date(),
): string {
  if (period === 'day') return yangonDateKey(d);
  if (period === 'week') return yangonWeekKey(d);
  return 'all';
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Validate YYYY-MM-DD (Yangon calendar key). */
export function assertDateKey(value: string, label = 'date'): string {
  const v = (value || '').trim();
  if (!DATE_KEY_RE.test(v)) {
    throw new Error(`Invalid ${label}; use YYYY-MM-DD`);
  }
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new Error(`Invalid ${label}; use YYYY-MM-DD`);
  }
  return v;
}

/** Inclusive day count between two YYYY-MM-DD keys (UTC date math). */
export function inclusiveDaySpan(startKey: string, endKey: string): number {
  const [ys, ms, ds] = startKey.split('-').map(Number);
  const [ye, me, de] = endKey.split('-').map(Number);
  const a = Date.UTC(ys, ms - 1, ds);
  const b = Date.UTC(ye, me - 1, de);
  return Math.floor((b - a) / 86_400_000) + 1;
}
