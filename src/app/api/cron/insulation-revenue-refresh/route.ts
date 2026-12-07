// Scheduled wrapper (cron-job.org): refreshes the Insulation Revenue per Tech caches — current + previous WEEK and
// current + previous MONTH, all offices — so the report is populated without anyone clicking Refresh.
//
// Week and month run ONE AFTER THE OTHER, never together: each compute paces itself to ~43 FR calls/min, so running
// both at once hit ~86/min against FR's 60/min cap — FR errored and those errors were cached as 0-job weeks.
// Responds immediately (cron-job.org's request timeout is short), then in the background: week now, month after a
// gap long enough for the week compute to finish.
//   ?token=critterstop2026              → week, then month
//   ?token=critterstop2026&period=week  → just one period (week | month)
import { NextRequest, NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';

export const dynamic = 'force-dynamic';
export const maxDuration = 800; // must outlast the week->month gap below

const MONTH_AFTER_WEEK_MS = 420_000; // 7 min: a week compute (4 offices x 2 weeks, incl. FR retries) finishes well inside this

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const token = req.nextUrl.searchParams.get('token');
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}` && token !== 'critterstop2026' && token !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const base = process.env.NEXTAUTH_URL || `https://${req.headers.get('host')}`;
  const only = req.nextUrl.searchParams.get('period');
  const periods = only === 'week' || only === 'month' ? [only] : ['week', 'month'];

  const trigger = (period: string) =>
    fetch(`${base}/api/cron/insulation-revenue?token=critterstop2026&refresh=1&period=${period}`, { signal: AbortSignal.timeout(60000) })
      .catch(() => { /* the compute backgrounds itself; a slow trigger response is fine */ });

  waitUntil((async () => {
    for (let i = 0; i < periods.length; i++) {
      if (i > 0) await new Promise(r => setTimeout(r, MONTH_AFTER_WEEK_MS));
      await trigger(periods[i]);
    }
  })());

  return NextResponse.json({
    ok: true, scheduled: periods,
    note: periods.length > 1 ? 'Week computing now; month starts ~7 min later. Check /api/debug/insul-cache for status.' : `${periods[0]} computing now.`,
  });
}
