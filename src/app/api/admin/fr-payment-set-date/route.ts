// Admin: find a recorded Stax→FR payment (by its Stax txn id in the ledger) and try to set its FR payment
// DATE via payment/update, cycling through candidate parameter names until FR's stored date actually moves.
// Purpose: (1) fix a late-linked onsite payment that recorded the write date instead of the charge date,
// and (2) discover the correct FR date parameter name (FR silently ignores unknown params, and our
// payment/create `date` was ignored — the create param differs from the read field `date`).
//
//   PREVIEW (show current FR date): /api/admin/fr-payment-set-date?token=critterstop2026&staxTxn=<id>&date=2026-12-03
//   APPLY (try to correct it):      ...&apply=1
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { FR_OFFICES } from '@/lib/helcimBridge';

export const dynamic = 'force-dynamic';
const FR_BASE = 'https://critterstoppest.fieldroutes.com/api';

// Candidate FR create/update parameter names for the payment date, most-likely first. All are
// payment-date-semantic (no checkDate etc.), so an ignored one is harmless.
const DATE_PARAMS = ['paymentDate', 'date', 'dateApplied', 'appliedDate', 'paymentDateTime'];

async function frPaymentDate(cfg: any, paymentID: string): Promise<string | null> {
  const r = await fetch(`${FR_BASE}/payment/get?paymentIDs=${paymentID}&authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`);
  const j = await r.json().catch(() => null);
  const p = (j?.payments || [])[0];
  return p?.date ?? null;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const session = await getServerSession(authOptions);
  const tokenOk = sp.get('token') === 'critterstop2026';
  if (!session && !tokenOk) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const staxTxn = (sp.get('staxTxn') || '').trim();
  const invoice = (sp.get('invoice') || '').trim(); // alternative lookup: FR invoice the payment was linked to
  const date = (sp.get('date') || '').trim(); // YYYY-MM-DD target (charge date)
  const apply = sp.get('apply') === '1';
  const only = sp.get('param'); // optional: test a single param name
  if ((!staxTxn && !invoice) || !date) return NextResponse.json({ error: 'staxTxn (or invoice) and date (YYYY-MM-DD) are required' }, { status: 400 });

  const row = staxTxn
    ? await prisma.staxPayment.findUnique({ where: { staxTransactionId: staxTxn } })
    : await prisma.staxPayment.findFirst({ where: { frInvoiceNumber: invoice, frPaymentId: { not: null } }, orderBy: { id: 'desc' } });
  if (!row) return NextResponse.json({ error: `no written ledger row for ${staxTxn ? 'staxTxn ' + staxTxn : 'invoice ' + invoice}` }, { status: 404 });
  if (!row.frPaymentId || !row.office || !FR_OFFICES[row.office]) {
    return NextResponse.json({ error: 'ledger row has no frPaymentId/office — not written to FR yet', row: { status: row.status, office: row.office, frPaymentId: row.frPaymentId } }, { status: 409 });
  }
  const cfg = FR_OFFICES[row.office];
  const paymentID = String(row.frPaymentId);

  const currentDate = await frPaymentDate(cfg, paymentID);
  const base = { staxTxn, office: row.office, frPaymentId: paymentID, targetDate: date, currentFrDate: currentDate };

  if (!apply) {
    return NextResponse.json({ mode: 'PREVIEW — no changes. Add &apply=1 to try correcting the date.', ...base });
  }

  const params = only ? [only] : DATE_PARAMS;
  const attempts: any[] = [];
  let winner: string | null = null;
  let finalDate = currentDate;
  for (const param of params) {
    const url = `${FR_BASE}/payment/update?authenticationKey=${cfg.key}&authenticationToken=${cfg.token}&paymentID=${encodeURIComponent(paymentID)}&${param}=${encodeURIComponent(date)}`;
    let updResp: any = null;
    try { updResp = await (await fetch(url)).json(); } catch (e) { updResp = { error: String(e) }; }
    const after = await frPaymentDate(cfg, paymentID);
    const changed = !!after && after.slice(0, 10) === date;
    attempts.push({ param, frSuccess: updResp?.success, errorMessage: updResp?.errorMessage, dateAfter: after, changed });
    finalDate = after;
    if (changed) { winner = param; break; }
  }

  return NextResponse.json({
    mode: 'APPLIED',
    ...base,
    finalFrDate: finalDate,
    fixed: !!winner,
    workingParam: winner,
    note: winner
      ? `FR honored "${winner}" — payment date corrected to ${date}. Use this param name in payment/create.`
      : 'No candidate param changed the FR date. payment/update may not allow date edits (or needs a different param/format) — correct this one in the FR UI, and we will handle the create-side fix another way.',
    attempts,
  });
}
