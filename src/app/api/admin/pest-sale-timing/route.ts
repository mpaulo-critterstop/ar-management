// Admin (read-only): per-sale timing for a PM's pest sales in a commission month — shows FR completion
// date (initialCompletedAt) NEXT TO when the Hub actually recorded/updated the row (createdAt/updatedAt).
// Purpose: explain finalize gaps — a sale FR completed before finalize but the Hub synced as done AFTER
// finalize gets frozen out of the stored commission (compute skips finalized months).
//
//   /api/admin/pest-sale-timing?token=critterstop2026&pm=Ryan Fitzsimmons&month=2026-11
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const session = await getServerSession(authOptions);
  const tokenOk = sp.get('token') === 'critterstop2026';
  if (!session && !tokenOk) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session && (session.user as any)?.role !== 'Admin' && !tokenOk) return NextResponse.json({ error: 'Admin only' }, { status: 403 });

  const pm = (sp.get('pm') || '').trim();
  const month = (sp.get('month') || '').trim(); // commissionMonth 'YYYY-MM'
  if (!pm || !month) return NextResponse.json({ error: 'pm and month (YYYY-MM) are required' }, { status: 400 });

  const sales = await prisma.pestSale.findMany({
    where: { sellerType: 'pm', pmName: pm, commissionMonth: month },
    select: {
      customerName: true, category: true, contractValue: true, serviceName: true,
      initialDone: true, initialCompletedAt: true, createdAt: true, updatedAt: true, source: true,
    },
    orderBy: [{ createdAt: 'asc' }],
  });

  const finalizeRec = await prisma.commissionMonth.findUnique({
    where: { pmName_month: { pmName: pm, month: new Date(`${month}-01T00:00:00.000Z`) } },
    select: { finalized: true, finalizedAt: true, pestControlComm: true },
  }).catch(() => null);

  const rows = sales.map(s => ({
    customer: s.customerName,
    category: s.category,
    cv: s.contractValue,
    service: s.serviceName,
    done: s.initialDone,
    frCompleted: s.initialCompletedAt,     // FR lastCompleted (service date)
    hubCreated: s.createdAt,               // when the Hub first recorded this sale
    hubUpdated: s.updatedAt,               // when the Hub last changed it (e.g. flagged done)
    source: s.source,
  }));

  // Flag rows the Hub recorded/updated AFTER the (first) finalize — those are the freeze-out suspects.
  const finAt = finalizeRec?.finalizedAt ? new Date(finalizeRec.finalizedAt) : null;
  const landedAfterFinalize = finAt
    ? rows.filter(r => (r.hubCreated && new Date(r.hubCreated) > finAt) || (r.hubUpdated && new Date(r.hubUpdated) > finAt))
        .map(r => ({ customer: r.customer, cv: r.cv, frCompleted: r.frCompleted, hubCreated: r.hubCreated, hubUpdated: r.hubUpdated }))
    : [];

  return NextResponse.json({
    pm, month,
    finalize: finalizeRec,
    note: 'frCompleted = FR service completion date. hubCreated/hubUpdated = when THIS Hub recorded/changed the row. If hubCreated/hubUpdated is after finalizedAt, that sale was frozen out of the stored commission.',
    saleCount: rows.length,
    landedAfterFinalize,
    sales: rows,
  });
}
