// Admin: set (create or overwrite) one frozen KPI-history row for a PM scope + period + month/week.
// Derived metrics (closing %, avg sale, booked/lead) are computed server-side from booked/leads/closed so
// they always stay internally consistent. Used e.g. to split a transfer month across two office tables.
//
//   PREVIEW: /api/admin/set-kpi-month?token=critterstop2026&scope=Jordan Price&periodKey=2025-12&booked=30989.37&cash=27140.37&leads=23&closed=9&pestCV=0
//   APPLY:   ...&apply=1
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const session = await getServerSession(authOptions);
  const tokenOk = sp.get('token') === 'critterstop2026';
  if (!session && !tokenOk) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session && (session.user as any)?.role !== 'Admin' && !tokenOk) return NextResponse.json({ error: 'Admin only' }, { status: 403 });

  const scope = (sp.get('scope') || '').trim();
  const period = (sp.get('period') || 'monthly').trim();
  const periodKey = (sp.get('periodKey') || '').trim();
  const apply = sp.get('apply') === '1';

  if (!scope || !periodKey) return NextResponse.json({ error: 'scope and periodKey are required' }, { status: 400 });

  const num = (k: string): number | null => { const v = sp.get(k); if (v === null || v === '') return null; const n = Number(v); return isNaN(n) ? null : n; };
  const booked = num('booked');
  const cash = num('cash');            // cashCollected
  const pestCV = num('pestCV');        // bookedPestCV
  const leads = num('leads');
  const closed = num('closed');

  if (booked === null || leads === null || closed === null) {
    return NextResponse.json({ error: 'booked, leads, and closed are required numbers' }, { status: 400 });
  }

  const closingPct = leads > 0 ? r2((closed / leads) * 100) : 0;
  const avgSale = closed > 0 ? r2(booked / closed) : 0;
  const bookedPerLead = leads > 0 ? r2(booked / leads) : 0;

  const proposed = {
    period, periodKey, scope,
    booked: r2(booked),
    cashCollected: cash === null ? null : r2(cash),
    bookedPestCV: pestCV === null ? null : r2(pestCV),
    leads, closed, closingPct, avgSale, bookedPerLead,
  };

  const existing = await prisma.kpiHistory.findUnique({
    where: { period_periodKey_scope: { period, periodKey, scope } },
  });

  if (!apply) {
    return NextResponse.json({
      mode: 'PREVIEW — no changes made. Add &apply=1 to write.',
      action: existing ? 'OVERWRITE existing row' : 'CREATE new row',
      existing: existing ? { booked: existing.booked, cashCollected: existing.cashCollected, bookedPestCV: existing.bookedPestCV, leads: existing.leads, closed: existing.closed, closingPct: existing.closingPct, avgSale: existing.avgSale, bookedPerLead: existing.bookedPerLead } : null,
      proposed,
    });
  }

  const data = {
    booked: proposed.booked,
    cashCollected: proposed.cashCollected,
    bookedPestCV: proposed.bookedPestCV,
    leads: proposed.leads,
    closed: proposed.closed,
    closingPct: proposed.closingPct,
    avgSale: proposed.avgSale,
    bookedPerLead: proposed.bookedPerLead,
  };
  await prisma.kpiHistory.upsert({
    where: { period_periodKey_scope: { period, periodKey, scope } },
    create: { period, periodKey, scope, ...data },
    update: data,
  });

  return NextResponse.json({ mode: 'APPLIED', action: existing ? 'overwrote' : 'created', proposed });
}
