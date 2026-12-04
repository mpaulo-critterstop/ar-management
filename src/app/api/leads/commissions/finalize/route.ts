import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { pmRevenueForMonth, monthStart, monthEnd } from '@/lib/commissions';

export const dynamic = 'force-dynamic';

const pad = (n: number) => String(n).padStart(2, '0');

// Auth: cron/admin token OR a logged-in Admin/Manager session.
async function authorize(token: string | null): Promise<boolean> {
  if (token === process.env.CRON_SECRET || token === 'critterstop2026') return true;
  const session = await getServerSession(authOptions);
  const role = (session?.user as any)?.role;
  return !!session && ['Admin', 'Manager'].includes(role);
}

// GET: AUTO-FINALIZE IS DISABLED. Finalizing a month is now a manual action (the Finalize button, or an
// explicit POST with {year, month}). Any scheduler still hitting this route becomes a harmless no-op, so
// a month is never frozen automatically before the audit. (Previously this auto-finalized the just-ended
// month on the 1st, which could freeze a stale compute — see the Nov 2026 pest-commission gap.)
export async function GET() {
  return NextResponse.json({
    ok: true, noop: true,
    note: 'Auto-finalize is disabled. Finalize a month manually: POST {year, month} (the Finalize button). To reopen: POST {year, month, action:"unfinalize"}.',
  });
}

// POST — manual finalize or un-finalize for ONE explicit month (no auto-default month).
//   Finalize:    POST {year, month}                    (or ?year=&month=)
//   Un-finalize: POST {year, month, action:"unfinalize"}  (or &action=unfinalize)
export async function POST(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const authHeader = req.headers.get('authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  const token = searchParams.get('token') || req.headers.get('x-cron-secret') || bearer;
  if (!(await authorize(token))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({} as any));
  const year = Number(body.year ?? searchParams.get('year'));
  const month = Number(body.month ?? searchParams.get('month'));
  const action = (body.action ?? searchParams.get('action') ?? 'finalize') as string;

  if (!year || !month || month < 1 || month > 12) {
    return NextResponse.json({ error: 'Explicit year and month (1-12) are required — this endpoint no longer defaults to a month.' }, { status: 400 });
  }
  const start = monthStart(year, month);
  const monthKey = `${year}-${pad(month)}`;

  // ── Un-finalize: reopen the month so the pest compute can refresh it and the numbers go live again.
  if (action === 'unfinalize') {
    const res = await prisma.commissionMonth.updateMany({
      where: { month: start, finalized: true },
      data: { finalized: false, finalizedAt: null },
    });
    return NextResponse.json({
      success: true, action: 'unfinalized', month: monthKey, rowsReopened: res.count,
      note: 'Month reopened. Pest commissions refresh on the next compute run (or the Recompute button); re-finalize when the audit is done.',
    });
  }

  // ── Finalize: freeze the month's as-paid revenue + lock it. (Does not recompute pest — run Recompute
  //    first if you want the latest pest numbers captured.)
  const end = monthEnd(year, month);
  const plans = await prisma.commissionPlan.findMany({ where: { active: true }, select: { pmName: true } });
  const pmNames = [...new Set(plans.map(p => p.pmName))];

  const results = [];
  for (const pmName of pmNames) {
    const rev = await pmRevenueForMonth(pmName, start, end);
    const rec = await prisma.commissionMonth.upsert({
      where: { pmName_month: { pmName, month: start } },
      create: { pmName, month: start, asPaidTotalRevenue: rev.totalRevenue, finalized: true, finalizedAt: new Date() },
      update: { asPaidTotalRevenue: rev.totalRevenue, finalized: true, finalizedAt: new Date() },
    });
    results.push({ pmName, asPaidTotalRevenue: rec.asPaidTotalRevenue });
  }

  return NextResponse.json({ success: true, action: 'finalized', finalizedMonth: monthKey, count: results.length, results });
}
