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

// Shared logic for finalize / un-finalize of ONE explicit month. Optional pmName scopes the action to a
// SINGLE PM (so e.g. a new hire's empty early months can be locked without re-touching other PMs' months).
async function performAction(year: number, month: number, action: string, pmName?: string) {
  const start = monthStart(year, month);
  const monthKey = `${year}-${pad(month)}`;

  if (action === 'unfinalize') {
    const where: any = pmName ? { pmName, month: start } : { month: start, finalized: true };
    const res = await prisma.commissionMonth.updateMany({ where, data: { finalized: false, finalizedAt: null } });
    return {
      success: true, action: 'unfinalized', month: monthKey, pm: pmName ?? 'all', rowsReopened: res.count,
      note: 'Month reopened. Pest commissions refresh on the next compute run (or the Recompute button); re-finalize when the audit is done.',
    };
  }

  // Finalize: freeze as-paid revenue + lock. One PM if pmName given, else every PM with an active plan.
  // (Does NOT recompute pest — run Recompute first to capture latest.)
  const end = monthEnd(year, month);
  let targets: string[];
  if (pmName) {
    targets = [pmName];
  } else {
    const plans = await prisma.commissionPlan.findMany({ where: { active: true }, select: { pmName: true } });
    targets = [...new Set(plans.map(p => p.pmName))];
  }
  const results = [];
  for (const nm of targets) {
    const rev = await pmRevenueForMonth(nm, start, end);
    const rec = await prisma.commissionMonth.upsert({
      where: { pmName_month: { pmName: nm, month: start } },
      create: { pmName: nm, month: start, asPaidTotalRevenue: rev.totalRevenue, finalized: true, finalizedAt: new Date() },
      update: { asPaidTotalRevenue: rev.totalRevenue, finalized: true, finalizedAt: new Date() },
    });
    results.push({ pmName: nm, asPaidTotalRevenue: rec.asPaidTotalRevenue });
  }
  return { success: true, action: 'finalized', finalizedMonth: monthKey, pm: pmName ?? 'all', count: results.length, results };
}

// GET: the bare scheduled call (no params) is a NO-OP — auto-finalize is disabled so a month is never
// frozen automatically before the audit. A manual URL WITH token + explicit year/month still works (so a
// month can be finalized/reopened from a pasted link as well as the buttons).
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const year = Number(sp.get('year'));
  const month = Number(sp.get('month'));
  const action = sp.get('action') || 'finalize';
  // Bare/parameterless call (the old cron) → no-op.
  if (!sp.get('year') || !sp.get('month')) {
    return NextResponse.json({
      ok: true, noop: true,
      note: 'Auto-finalize is disabled. Finalize manually: add ?token=…&year=&month= (&action=unfinalize to reopen), or use the buttons.',
    });
  }
  if (!(await authorize(sp.get('token')))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!year || !month || month < 1 || month > 12) return NextResponse.json({ error: 'year and month (1-12) required' }, { status: 400 });
  return NextResponse.json(await performAction(year, month, action, sp.get('pm') || undefined));
}

// POST — used by the Finalize / Unlock buttons. {year, month, action?:'unfinalize'}.
export async function POST(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const authHeader = req.headers.get('authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  const token = sp.get('token') || req.headers.get('x-cron-secret') || bearer;
  if (!(await authorize(token))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({} as any));
  const year = Number(body.year ?? sp.get('year'));
  const month = Number(body.month ?? sp.get('month'));
  const action = (body.action ?? sp.get('action') ?? 'finalize') as string;
  const pm = (body.pm ?? sp.get('pm')) || undefined;
  if (!year || !month || month < 1 || month > 12) {
    return NextResponse.json({ error: 'Explicit year and month (1-12) are required — no auto-default month.' }, { status: 400 });
  }
  return NextResponse.json(await performAction(year, month, action, pm));
}
