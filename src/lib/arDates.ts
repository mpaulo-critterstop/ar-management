// Due-date / overdue helpers in CENTRAL time (America/Chicago).
//
// Due dates are mostly stored as a bare calendar date ("2026-12-14") which becomes 2026-12-14T00:00Z — that is
// 6 PM Central the evening BEFORE. Comparing it to `new Date()` made an invoice OVERDUE the evening before its
// due date, so Pest AI enrolled wildlife customers ON the due date. Everything here compares calendar dates
// in Central instead.
import { prisma } from '@/lib/prisma';

const TZ = 'America/Chicago';

/** 'YYYY-MM-DD' for a moment, in Central time. */
export function centralDateStr(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** The calendar due date. Bare dates (stored at 00:00Z) keep their own date; real timestamps (e.g. a close-out
 *  time) use their Central calendar day. */
export function dueCalendarDate(due: Date): string {
  const iso = due.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : centralDateStr(due);
}

/** Overdue = the due date has fully ended in Central (due 12/14 -> overdue from 12/15 00:00 Central). */
export function isPastDue(due: Date | null | undefined, now: Date = new Date()): boolean {
  if (!due) return false;
  return dueCalendarDate(due) < centralDateStr(now);
}

/** 'YYYY-MM-DD' that is `n` days before today (Central). */
export function centralDateMinus(n: number, now: Date = new Date()): string {
  const [y, m, d] = centralDateStr(now).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - n);
  return t.toISOString().slice(0, 10);
}

/** SQL expression for an invoice's calendar due date in Central (same rule as dueCalendarDate). Column is
 *  timestamp without time zone, holding UTC. */
export const SQL_DUE_DATE_CT = `(CASE WHEN i.due::time = '00:00:00' THEN i.due::date
  ELSE ((i.due AT TIME ZONE 'UTC') AT TIME ZONE '${TZ}')::date END)`;

/** Days after the due date before Pest AI enrollment. Due 12/14 + 2 -> enrolled 12/16.
 *  Override with app_settings 'ar_enroll_grace_days'. */
export const DEFAULT_ENROLL_GRACE_DAYS = 2;
export async function enrollGraceDays(): Promise<number> {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: 'ar_enroll_grace_days' } });
    const n = row ? parseInt(row.value, 10) : NaN;
    if (Number.isFinite(n) && n >= 1 && n <= 30) return n;
  } catch { /* default */ }
  return DEFAULT_ENROLL_GRACE_DAYS;
}
