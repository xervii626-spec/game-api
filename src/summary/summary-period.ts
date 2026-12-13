import {
  assertDateKey,
  yangonDateKey,
  yangonParts,
} from '../leaderboard/leaderboard-period';

export type SummaryPeriod = 'day' | 'week' | 'month';

export type PeriodBucket = {
  periodKey: string;
  label: string;
  startKey: string;
  endKey: string;
};

function parseKey(key: string) {
  const [y, m, d] = key.split('-').map(Number);
  return { y, m, d, utc: Date.UTC(y, m - 1, d, 12, 0, 0) };
}

function fromUtc(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(key: string, days: number): string {
  return fromUtc(parseKey(key).utc + days * 86_400_000);
}

/** Monday of the Yangon week containing dateKey. */
export function mondayOf(dateKey: string): string {
  const { utc } = parseKey(assertDateKey(dateKey));
  const day = new Date(utc).getUTCDay() || 7; // Mon=1 … Sun=7
  return fromUtc(utc - (day - 1) * 86_400_000);
}

/** First day of month for dateKey. */
export function monthStartOf(dateKey: string): string {
  const { y, m } = parseKey(assertDateKey(dateKey));
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

/** Last calendar day of that month. */
export function monthEndOf(dateKey: string): string {
  const { y, m } = parseKey(assertDateKey(dateKey));
  const last = new Date(Date.UTC(y, m, 0, 12, 0, 0));
  return fromUtc(last.getTime());
}

/** Inclusive end capped at today (Yangon) for incomplete periods. */
export function cappedEnd(endKey: string, today = yangonDateKey()): string {
  return endKey > today ? today : endKey;
}

export function resolveBucket(
  period: SummaryPeriod,
  anchor: string,
  today = yangonDateKey(),
): PeriodBucket {
  const key = assertDateKey(anchor);
  if (period === 'day') {
    return {
      periodKey: key,
      label: key,
      startKey: key,
      endKey: key,
    };
  }
  if (period === 'week') {
    const start = mondayOf(key);
    const end = cappedEnd(addDays(start, 6), today);
    return {
      periodKey: start,
      label: `${start} → ${end}`,
      startKey: start,
      endKey: end,
    };
  }
  const start = monthStartOf(key);
  const end = cappedEnd(monthEndOf(key), today);
  const { year, month } = yangonParts(new Date(`${start}T12:00:00+06:30`));
  return {
    periodKey: start.slice(0, 7),
    label: `${year}-${String(month).padStart(2, '0')} (${start} → ${end})`,
    startKey: start,
    endKey: end,
  };
}

/** Build period buckets newest-first from earliest available day to today. */
export function listBuckets(
  period: SummaryPeriod,
  earliestKey: string | null,
  today = yangonDateKey(),
): PeriodBucket[] {
  if (!earliestKey) {
    return [resolveBucket(period, today, today)];
  }
  const startFrom = assertDateKey(earliestKey);
  const out: PeriodBucket[] = [];
  if (period === 'day') {
    let cur = today;
    while (cur >= startFrom) {
      out.push(resolveBucket('day', cur, today));
      cur = addDays(cur, -1);
    }
    return out;
  }
  if (period === 'week') {
    let cur = mondayOf(today);
    const first = mondayOf(startFrom);
    while (cur >= first) {
      out.push(resolveBucket('week', cur, today));
      cur = addDays(cur, -7);
    }
    return out;
  }
  let cur = monthStartOf(today);
  const first = monthStartOf(startFrom);
  while (cur >= first) {
    out.push(resolveBucket('month', cur, today));
    const { y, m } = parseKey(cur);
    cur = m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, '0')}-01`;
  }
  return out;
}
