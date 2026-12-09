// Admin: repair an ACH-returned Stax payment that the hourly reconcile flipped back to 'written' (Recorded).
// Shows the ledger row + EVERY FR payment for the customer (so repeated reversals are visible), then on confirm
// sets the row back to 'ach_returned' and writes a void:<voidTxnId> marker so it can never be reversed again.
// Nothing is written to FR. If FR shows extra reversals, those must be removed in the FR UI.
//
//   PREVIEW: /api/admin/stax-ach-repair?token=critterstop2026&name=Szymanski     (or &amount=110.42, or &txn=<id>)
//   APPLY:   /api/admin/stax-ach-repair?token=critterstop2026&txn=<staxTransactionId>&confirm=1
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { STAX_BASE, staxHeaders } from '@/lib/staxBridge';
import { FR_OFFICES } from '@/lib/helcimBridge';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;
const FR_BASE = 'https://critterstoppest.fieldroutes.com/api';

async function frPayments(office: string | null, customerId: string | null) {
  const cfg = office ? (FR_OFFICES as any)[office] : null;
  if (!cfg || !customerId) return { error: `no office/customer (office=${office}, customer=${customerId})` };
  const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
  const s = await fetch(`${FR_BASE}/payment/search?customerIDs=${customerId}&includeData=0&${auth}`).then(r => r.json()).catch(() => null);
  const ids: any[] = (s?.paymentIDs || []).map(Number).sort((a: number, b: number) => b - a).slice(0, 40);
  if (!ids.length) return { payments: [] };
  const idParam = ids.length === 1 ? `${ids[0]},${ids[0]}` : ids.join(',');
  const g = await fetch(`${FR_BASE}/payment/get?paymentIDs=${idParam}&${auth}`).then(r => r.json()).catch(() => null);
  return { payments: (g?.payments || []).map((p: any) => ({
    paymentID: p.paymentID, date: p.date, amount: p.amount, status: p.status, paymentMethod: p.paymentMethod,
    notes: p.notes, originalPaymentID: p.originalPaymentID ?? p.refundedPaymentID ?? null, appliedAmount: p.appliedAmount,
    appliedTo: p.appliedTickets ?? p.ticketID ?? null,
  })) };
}

async function staxVoids(txnId: string) {
  try {
    const r = await fetch(`${STAX_BASE}/transaction/${txnId}`, { headers: staxHeaders() });
    const j: any = await r.json().catch(() => null);
    return {
      total: j?.total, isVoided: j?.is_voided, totalRefunded: j?.total_refunded, method: j?.method, createdAt: j?.created_at,
      children: (j?.child_transactions || []).map((c: any) => ({ id: c.id, type: c.type, total: c.total, success: c.success, createdAt: c.created_at })),
    };
  } catch (e: any) { return { error: String(e).slice(0, 200) }; }
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const txn = (sp.get('txn') || '').trim();
  const name = (sp.get('name') || '').trim();
  const amount = sp.get('amount') ? parseFloat(sp.get('amount')!) : null;
  const confirm = sp.get('confirm') === '1';

  let rows: any[] = [];
  if (txn) {
    const r = await prisma.staxPayment.findUnique({ where: { staxTransactionId: txn } });
    if (r) rows = [r];
  } else {
    if (!name && amount == null) return NextResponse.json({ error: 'name, amount or txn required' }, { status: 400 });
    const where: any = { NOT: { staxTransactionId: { startsWith: 'refund:' } } };
    if (amount != null) where.amount = { gte: amount - 0.01, lte: amount + 0.01 };
    if (name) {
      const custs = await prisma.customer.findMany({ where: { name: { contains: name, mode: 'insensitive' } }, select: { externalId: true }, take: 20 });
      where.OR = [{ cardHolderName: { contains: name, mode: 'insensitive' } }, { frCustomerId: { in: custs.map(c => c.externalId).filter(Boolean) as string[] } }];
    }
    rows = await prisma.staxPayment.findMany({ where, orderBy: { createdAt: 'desc' }, take: 10 });
  }
  if (!rows.length) return NextResponse.json({ error: 'no matching ledger rows' }, { status: 404 });

  const out: any[] = [];
  for (const r of rows) {
    const stax = await staxVoids(r.staxTransactionId);
    const voids = ((stax as any).children || []).filter((c: any) => /void|refund|return/i.test(String(c.type)) && c.success !== false);
    const markers = await prisma.staxPayment.findMany({ where: { staxTransactionId: { in: [`refund:${r.staxTransactionId}`, ...voids.map((v: any) => `void:${v.id}`)] } }, select: { staxTransactionId: true, status: true, amount: true } });
    out.push({
      staxTransactionId: r.staxTransactionId, status: r.status, amount: r.amount, cardHolderName: r.cardHolderName, office: r.office,
      frCustomerId: r.frCustomerId, frInvoiceNumber: r.frInvoiceNumber, frPaymentId: r.frPaymentId, failReason: r.failReason,
      processedAt: r.processedAt, stax, existingMarkers: markers,
      frPayments: await frPayments(r.office, r.frCustomerId),
      apply: `/api/admin/stax-ach-repair?token=critterstop2026&txn=${r.staxTransactionId}&confirm=1`,
    });
  }
  if (!confirm || !txn) return NextResponse.json({ mode: 'preview', note: 'Check frPayments: the original payment should have exactly ONE reversal. More than one = extra reversals to delete in FR.', rows: out });

  const row = rows[0];
  const voidsForRow = ((out[0].stax as any).children || []).filter((c: any) => /void|refund|return/i.test(String(c.type)) && c.success !== false);
  if (!voidsForRow.length && !(out[0].stax as any).isVoided) return NextResponse.json({ error: 'Stax does not show this charge as voided/returned — not applying.', row: out[0] }, { status: 409 });
  await prisma.staxPayment.update({ where: { staxTransactionId: row.staxTransactionId }, data: {
    status: 'ach_returned',
    failReason: `Stax voided/returned — FR payment ${row.frPaymentId || '?'} reversed (restored to ach_returned by admin ${new Date().toISOString().slice(0, 10)} after reconcile re-flip)`,
    processedAt: new Date(),
  } });
  for (const v of voidsForRow) {
    await prisma.staxPayment.upsert({
      where: { staxTransactionId: `void:${v.id}` },
      create: { staxTransactionId: `void:${v.id}`, amount: -(row.amount || 0), staxType: 'void', status: 'skipped', office: row.office, frCustomerId: row.frCustomerId, failReason: `ACH void of ${row.staxTransactionId} (marker written by repair)`, source: 'admin', processedAt: new Date() },
      update: {},
    });
  }
  return NextResponse.json({ mode: 'APPLIED', restoredTo: 'ach_returned', voidMarkers: voidsForRow.map((v: any) => `void:${v.id}`), row: { ...out[0], status: 'ach_returned' } });
}
