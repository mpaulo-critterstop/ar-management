// Admin, one-off: bring arEnrolledPaid up to the current paid amount for every ENROLLED invoice where paid is
// already above it. Those payments were already announced (repeatedly) by the old partial-webhook bug, so without
// this the fixed code would fire 'partial_payment' ONE more time for each of them and re-enroll customers that
// were manually removed from the Partially Paid sequence in Pest AI. Fires nothing.
//   DRY:   /api/admin/ar-baseline-catchup?token=critterstop2026
//   APPLY: /api/admin/ar-baseline-catchup?token=critterstop2026&confirm=1
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const confirm = sp.get('confirm') === '1';
  const rows = await prisma.invoice.findMany({
    where: { arFollowupSent: true, paid: { gt: 0 } },
    select: { id: true, externalId: true, office: true, amount: true, paid: true, arEnrolledPaid: true, serviceId: true, customer: { select: { name: true, externalId: true } } },
  });
  const behind = rows.filter(r => Number(r.amount) - Number(r.paid) > 0.005 && (r.arEnrolledPaid == null || Number(r.paid) > Number(r.arEnrolledPaid) + 0.005));
  const list = behind.map(r => ({ invoice: r.externalId, customer: r.customer?.name, frId: r.customer?.externalId, office: r.office, amount: r.amount, paid: r.paid, baselineBefore: r.arEnrolledPaid, balance: Math.round((Number(r.amount) - Number(r.paid)) * 100) / 100 }));
  if (!confirm) return NextResponse.json({ mode: 'dry-run', enrolledWithPayment: rows.length, baselinesBehind: list.length, rows: list, apply: '/api/admin/ar-baseline-catchup?token=critterstop2026&confirm=1' });
  for (const r of behind) await prisma.invoice.update({ where: { id: r.id }, data: { arEnrolledPaid: Number(r.paid) } });
  return NextResponse.json({ mode: 'APPLIED', updated: list.length, rows: list });
}
