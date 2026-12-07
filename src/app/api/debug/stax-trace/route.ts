// READ-ONLY trace of one payment through the Stax -> Hub -> FR bridge. Answers "Stax shows it paid, why isn't it
// in Payment Records / FR?" by pulling every piece in one place:
//   1. Payment-link record(s) for the FR invoice     2. the Stax invoice behind the link
//   3. the Stax charge transaction(s) — found via the invoice and/or a scan of recent Stax transactions
//   4. what invoice number the bridge would read from each charge (frInvoiceFromStax logic)
//   5. EVERY ledger row (any status, incl. hidden claimed/skipped/onsite/flagged) for the txn / invoice / customer
//   6. whether the stax-reconcile safety-net poll has been running (latest poll-sourced ledger activity)
//
//   /api/debug/stax-trace?token=critterstop2026&invoice=287017[&customer=53588][&pages=10]
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { STAX_BASE, staxHeaders } from '@/lib/staxBridge';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Mirror of the bridge's frInvoiceFromStax (not exported there) — what the bridge would see.
const bridgeInvoice = (t: any) =>
  t?.meta?.fr_invoice || t?.meta?.invoice_number || t?.invoice?.meta?.fr_invoice || t?.payment_method?.meta?.fr_invoice || null;

const pickTxn = (t: any) => ({
  id: t?.id, type: t?.type, success: t?.success, total: t?.total, created_at: t?.created_at,
  invoice_id: t?.invoice_id ?? t?.invoice?.id ?? null, customer_id: t?.customer_id ?? null,
  method: t?.method ?? t?.payment_method?.method ?? null, is_refunded: t?.is_refunded, is_voided: t?.is_voided,
  meta: t?.meta ?? null, payment_method_meta: t?.payment_method?.meta ?? null,
  bridgeWouldReadInvoice: bridgeInvoice(t),
});

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const invoice = (sp.get('invoice') || '').trim();
  const customer = (sp.get('customer') || '').trim();
  const pages = Math.min(parseInt(sp.get('pages') || '10', 10) || 10, 20);
  if (!invoice && !customer) return NextResponse.json({ error: 'invoice and/or customer required' }, { status: 400 });
  const headers = staxHeaders();
  const sx = async (path: string) => { const r = await fetch(`${STAX_BASE}${path}`, { headers }); return { ok: r.ok, status: r.status, json: await r.json().catch(() => null) }; };

  // 1) Payment-link records
  const links = await prisma.paymentLinkRequest.findMany({
    where: { OR: [...(invoice ? [{ frInvoiceNumber: invoice }] : []), ...(customer ? [{ frCustomerId: customer }] : [])] },
    orderBy: { createdAt: 'desc' }, take: 10,
  }).catch(() => [] as any[]);

  // 2) Stax invoice(s) behind the links (+ any transactions embedded in them)
  const staxInvoices: any[] = [];
  const txnIds = new Set<string>();
  const invoiceIds = new Set<string>();
  for (const l of links as any[]) {
    if (!l.staxInvoiceId) continue;
    invoiceIds.add(String(l.staxInvoiceId));
    const inv = await sx(`/invoice/${l.staxInvoiceId}`);
    const j = inv.json || {};
    const embedded = [...(j.child_transactions || []), ...(j.transactions || [])];
    for (const t of embedded) if (t?.id) txnIds.add(String(t.id));
    staxInvoices.push({
      staxInvoiceId: l.staxInvoiceId, httpOk: inv.ok, status: j.status, total: j.total, total_paid: j.total_paid,
      paid_at: j.paid_at, deleted_at: j.deleted_at, customer_id: j.customer_id, meta: j.meta,
      embeddedTransactions: embedded.map(pickTxn),
    });
  }

  // 3) Scan recent Stax transactions for anything tied to this invoice/customer (also tells us the PAGE it sits on,
  //    i.e. whether the reconcile poll's default 5-page window would even reach it).
  const scanned: any[] = [];
  let scannedCount = 0;
  for (let page = 1; page <= pages; page++) {
    const r = await sx(`/transaction?page=${page}&per_page=50`);
    const data = r.json?.data || [];
    if (!Array.isArray(data) || !data.length) break;
    for (const t of data) {
      scannedCount++;
      const inv = String(t?.invoice_id ?? t?.invoice?.id ?? '');
      const hit = (inv && invoiceIds.has(inv)) || (invoice && String(bridgeInvoice(t) || '') === invoice) || txnIds.has(String(t?.id));
      if (hit) { txnIds.add(String(t.id)); scanned.push({ page, ...pickTxn(t) }); }
    }
  }
  // Full detail for each matched txn (the list endpoint can omit fields)
  const transactions: any[] = [];
  for (const id of txnIds) {
    const d = await sx(`/transaction/${id}`);
    transactions.push({ id, httpOk: d.ok, foundOnScanPage: scanned.find(s => String(s.id) === id)?.page ?? null, ...(d.json ? pickTxn(d.json) : {}) });
  }

  // 4) EVERY ledger row (any status) for those txns, the invoice, or the customer
  const ledger = await prisma.staxPayment.findMany({
    where: { OR: [
      ...(txnIds.size ? [{ staxTransactionId: { in: [...txnIds, ...[...txnIds].map(t => `refund:${t}`)] } }] : []),
      ...(invoice ? [{ frInvoiceNumber: invoice }] : []),
      ...(customer ? [{ frCustomerId: customer }] : []),
    ] },
    orderBy: { createdAt: 'desc' }, take: 20,
  }).catch(() => [] as any[]);

  // 5) Is the reconcile poll alive? Latest ledger activity from source='poll', and any stuck claims.
  const lastPoll = await prisma.staxPayment.findFirst({ where: { source: 'poll' }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true, staxTransactionId: true, status: true } }).catch(() => null);
  const stuckClaims = await prisma.staxPayment.count({ where: { status: 'claimed' } }).catch(() => -1);

  return NextResponse.json({
    query: { invoice: invoice || null, customer: customer || null, scannedTransactions: scannedCount, pagesScanned: pages },
    paymentLinks: (links as any[]).map(l => ({ id: l.id, processor: l.processor, status: l.status, paidAt: l.paidAt, amount: l.amount, frInvoiceNumber: l.frInvoiceNumber, frCustomerId: l.frCustomerId, staxInvoiceId: l.staxInvoiceId, createdAt: l.createdAt })),
    staxInvoices,
    transactions,
    ledgerRows: (ledger as any[]).map(r => ({ staxTransactionId: r.staxTransactionId, status: r.status, failReason: r.failReason, amount: r.amount, frInvoiceNumber: r.frInvoiceNumber, frCustomerId: r.frCustomerId, frPaymentId: r.frPaymentId, office: r.office, source: r.source, createdAt: r.createdAt, updatedAt: r.updatedAt })),
    reconcilePoll: { lastPollActivity: lastPoll, stuckClaimsNow: stuckClaims },
  });
}
