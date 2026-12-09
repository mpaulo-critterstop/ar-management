// Admin: move a FLAGGED Stax payment to REFUNDED when it was refunded directly in the Stax dashboard and was
// never recorded to FieldRoutes (e.g. an onsite charge with no FR ID in Reference, refunded before any invoice
// existed). Nothing is written to FR — there is no FR payment to reverse.
//
// What it does (same shape the Hub's own refund uses, so the Payment Report lists it under Refunded):
//   • the original row: status flagged -> written, failReason notes the manual refund
//   • a refund:<txnId> marker row (negative amount, staxType 'refund')
// Safety: checks Stax that the transaction really was refunded (total_refunded > 0 or is_voided) unless &force=1,
// and refuses rows that already have an FR payment.
//
//   PREVIEW: /api/admin/stax-mark-refunded?token=critterstop2026&name=Gerke        (flagged rows matching name)
//            /api/admin/stax-mark-refunded?token=critterstop2026&amount=287        (or by amount)
//            /api/admin/stax-mark-refunded?token=critterstop2026&txn=<staxTransactionId>
//   APPLY:   /api/admin/stax-mark-refunded?token=critterstop2026&txn=<staxTransactionId>&confirm=1
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { STAX_BASE } from '@/lib/staxBridge';

export const dynamic = 'force-dynamic';

async function staxTxn(id: string) {
  const key = process.env.STAX_API_KEY;
  if (!key) return { error: 'STAX_API_KEY not set' };
  try {
    const r = await fetch(`${STAX_BASE}/transaction/${id}`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
    const j: any = await r.json().catch(() => null);
    if (!r.ok) return { error: `Stax HTTP ${r.status}` };
    return {
      total: Number(j?.total || 0), totalRefunded: Number(j?.total_refunded || 0), isVoided: !!j?.is_voided,
      isRefundable: j?.is_refundable, success: j?.success, type: j?.type, createdAt: j?.created_at,
      childRefunds: (j?.child_transactions || []).filter((c: any) => /refund|void/i.test(String(c?.type))).map((c: any) => ({ id: c.id, type: c.type, total: c.total, success: c.success, createdAt: c.created_at })),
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
  const force = sp.get('force') === '1';

  // PREVIEW / SEARCH
  if (!txn) {
    if (!name && amount == null) return NextResponse.json({ error: 'name, amount or txn required' }, { status: 400 });
    const where: any = { status: 'flagged', NOT: { staxTransactionId: { startsWith: 'refund:' } } };
    if (name) where.cardHolderName = { contains: name, mode: 'insensitive' };
    if (amount != null) where.amount = { gte: amount - 0.01, lte: amount + 0.01 };
    const rows = await prisma.staxPayment.findMany({ where, orderBy: { createdAt: 'desc' }, take: 20 });
    const out = [];
    for (const r of rows) out.push({
      staxTransactionId: r.staxTransactionId, amount: r.amount, cardHolderName: r.cardHolderName, cardLast4: r.cardLast4,
      frCustomerId: r.frCustomerId, frInvoiceNumber: r.frInvoiceNumber, frPaymentId: r.frPaymentId, failReason: r.failReason,
      createdAt: r.createdAt, stax: await staxTxn(r.staxTransactionId),
      apply: `/api/admin/stax-mark-refunded?token=critterstop2026&txn=${r.staxTransactionId}&confirm=1`,
    });
    return NextResponse.json({ mode: 'preview', matches: out.length, rows: out });
  }

  const row = await prisma.staxPayment.findUnique({ where: { staxTransactionId: txn } });
  if (!row) return NextResponse.json({ error: 'No Stax ledger row with that txn id' }, { status: 404 });
  if (row.frPaymentId) return NextResponse.json({ error: `This payment WAS recorded to FR (payment ${row.frPaymentId}). Use the Hub's Refund button instead so FR is reversed too.` }, { status: 409 });
  if (row.status !== 'flagged' && !force) return NextResponse.json({ error: `Row status is '${row.status}', not flagged. Add &force=1 to override.` }, { status: 409 });
  const stax = await staxTxn(txn);
  const refundedInStax = !('error' in stax) && (stax.totalRefunded > 0 || stax.isVoided || (stax.childRefunds || []).some((c: any) => c.success !== false));
  if (!refundedInStax && !force) return NextResponse.json({ error: 'Stax does not show this transaction as refunded/voided. Add &force=1 if you are sure.', stax }, { status: 409 });

  const refundAmount = !('error' in stax) && stax.totalRefunded > 0 ? stax.totalRefunded : row.amount;
  const plan = {
    original: { staxTransactionId: txn, from: row.status, to: 'written', amount: row.amount, cardHolderName: row.cardHolderName },
    marker: { staxTransactionId: `refund:${txn}`, amount: -refundAmount },
    fr: 'nothing written — this payment never reached FieldRoutes',
    stax,
  };
  if (!confirm) return NextResponse.json({ mode: 'dry-run', plan, apply: `/api/admin/stax-mark-refunded?token=critterstop2026&txn=${txn}&confirm=1` });

  const note = `Refunded manually in Stax dashboard (never recorded to FR — no FR ID/invoice). Moved flagged -> refunded by admin ${new Date().toISOString().slice(0, 10)}. Prior reason: ${row.failReason || '—'}`;
  await prisma.$transaction([
    prisma.staxPayment.update({ where: { staxTransactionId: txn }, data: { status: 'written', failReason: note.slice(0, 1000), processedAt: new Date() } }),
    prisma.staxPayment.upsert({
      where: { staxTransactionId: `refund:${txn}` },
      create: { staxTransactionId: `refund:${txn}`, amount: -refundAmount, staxType: 'refund', status: 'written', office: row.office, frCustomerId: row.frCustomerId, cardHolderName: row.cardHolderName, source: 'admin', processedAt: new Date() },
      update: { status: 'written', processedAt: new Date() },
    }),
  ]);
  return NextResponse.json({ mode: 'APPLIED', plan });
}
