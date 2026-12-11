// Reconcile enrolled-but-already-paid customers.
// The inline paid/partial webhooks in sync/auto only fire on a NEW payment (newPaid > prevPaid) during a
// sync run. Payments that landed while automation was off (or in a run that didn't send) never triggered the
// "stop the drip" signal — so paid customers stay enrolled (arFollowupSent=true) and keep getting dunned.
//
// This endpoint sweeps all enrolled invoices and, for any that are now fully paid (or partially paid),
// fires the AR_PAID (or AR_PARTIAL) webhook to pull them out of / update the PestAI sequence, and clears
// arFollowupSent so they leave the Hub's sequence too.
//
//   Dry run (see who WOULD be affected, fire nothing):
//     /api/cron/ar-reconcile-paid?dry=1&token=critterstop2026
//   Live (fire paid webhooks, un-enroll):
//     /api/cron/ar-reconcile-paid?token=critterstop2026&limit=500
//   Only fully-paid (skip partials):
//     ...&mode=paid
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const maxDuration = 800;

const AR_PARTIAL_WEBHOOK = 'https://services.leadconnectorhq.com/hooks/nvZiDkSBMzQZKMaAY2a4/webhook-trigger/AM0p0PhEMlKoBozA9FnB';
const AR_PAID_WEBHOOK     = 'https://services.leadconnectorhq.com/hooks/nvZiDkSBMzQZKMaAY2a4/webhook-trigger/rlu6JwusY1H2fUXOrMli';
// Flow routing must mirror sync/auto: wildlife AR uses the single AR_PAID_WEBHOOK (+ AR_PARTIAL for partials);
// the non-wildlife flow uses its OFFICE's paid webhook and is PAID-only (no partial sequence).
const AR_WILDLIFE_SERVICE_IDS = new Set([553, 716, 720, 501, 674, 479, 541, 542, 624, 510]);
const NONWILDLIFE_PAID_WEBHOOKS: Record<string, string> = {
  ATX: 'https://services.leadconnectorhq.com/hooks/nvZiDkSBMzQZKMaAY2a4/webhook-trigger/U7XqrO6Z72QSQdx0NBDk',
  OKC: 'https://services.leadconnectorhq.com/hooks/nvZiDkSBMzQZKMaAY2a4/webhook-trigger/Fu5oU8bpXzyhcGeHz1yu',
  DFW: 'https://services.leadconnectorhq.com/hooks/nvZiDkSBMzQZKMaAY2a4/webhook-trigger/TY1ZIaLzXHpzEuv67mpm',
  CStat: 'https://services.leadconnectorhq.com/hooks/nvZiDkSBMzQZKMaAY2a4/webhook-trigger/jeo4cVmhgfPgWoJO1ERw',
};

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const dry = sp.get('dry') === '1';
  const mode = sp.get('mode') || 'all'; // 'all' = paid + partial, 'paid' = fully paid only
  const limit = Math.min(Number(sp.get('limit')) || 500, 2000);

  // Enrolled invoices that owe nothing or have been partially paid. We must catch TWO cases:
  //   (a) actual payment made (paid > 0), and
  //   (b) CSR zeroed out / credited the invoice so amount dropped to $0 with NO payment (paid stays 0).
  // The old query (paid > 0) missed case (b), leaving zeroed-out invoices enrolled and still being dunned
  // (e.g. invoice 275122: amount $107.17 -> $0 by CSR, paid $0 -> never un-enrolled). Pull all enrolled
  // invoices and decide fully-paid/partial/owing in code via amountDue = amount - paid.
  const invoices = await prisma.invoice.findMany({
    where: {
      arFollowupSent: true,
      OR: [
        { paid: { gt: 0 } },        // actual payment (full or partial)
        { amount: { lte: 0 } },     // zeroed-out / credited to $0 by a CSR with no payment
      ],
    },
    include: { customer: { select: { name: true, phone: true, email: true, serviceAddr: true, externalId: true } } },
    take: limit,
  });
  const partialSkippedNonWildlife = { count: 0 };

  const results: any[] = [];
  let paidFired = 0, partialFired = 0, skipped = 0, failed = 0;

  for (const inv of invoices) {
    const amount = Number(inv.amount || 0);
    const paid = Number(inv.paid || 0);
    const amountDue = Math.max(0, amount - paid);
    const isFullyPaid = amountDue <= 0;
    const isPartial = !isFullyPaid && paid > 0;

    // mode=paid -> only act on fully-paid; skip partials
    if (mode === 'paid' && !isFullyPaid) { skipped++; continue; }
    // must be at least partially paid OR zeroed-out-to-fully-paid
    if (!isFullyPaid && !isPartial) { skipped++; continue; }

    // Flow routing (mirror sync/auto): wildlife AR vs non-wildlife per-office. The non-wildlife flow is
    // PAID-only — it has no partial sequence — so a non-wildlife PARTIAL has no webhook to fire; skip it.
    const isWildlifeAr = AR_WILDLIFE_SERVICE_IDS.has(Number(inv.serviceId));
    if (!isFullyPaid && !isWildlifeAr) { partialSkippedNonWildlife.count++; skipped++; continue; }
    // PARTIAL only when a payment arrived AFTER enrollment (or after the last partial we notified) — same rule as
    // sync/auto. Before this, the sweep fired 'partial_payment' for EVERY enrolled invoice with paid > 0, so an
    // invoice that was already partially paid when it went overdue got "we received your payment" the next day
    // even though nothing new was paid. No baseline recorded -> can't tell -> don't fire (sync/auto still catches
    // genuinely new payments).
    const baseline = (inv as any).arEnrolledPaid;
    if (!isFullyPaid && (baseline == null || paid <= Number(baseline) + 0.005)) { skipped++; continue; }

    const nameParts = (inv.customer?.name || '').trim().split(' ');
    const payload = {
      fname: nameParts[0] || '', lname: nameParts.slice(1).join(' ') || '',
      phone1: (inv.customer?.phone || '').replace(/\D/g, ''), email: inv.customer?.email || '',
      address: inv.customer?.serviceAddr || '',
      invoiceNumber: inv.externalId || inv.id,
      invoiceAmount: amount.toFixed(2), amountDue: amountDue.toFixed(2),
      dueDate: inv.due ? new Date(inv.due).toISOString().split('T')[0] : '',
      officeName: inv.office || '', customerID: inv.customer?.externalId || inv.customerId,
      event: isFullyPaid ? 'paid_in_full' : 'partial_payment',
    };

    if (dry) {
      const target = isFullyPaid ? (isWildlifeAr ? 'wildlife_paid' : `nonwildlife_paid_${inv.office}`) : 'wildlife_partial';
      results.push({ invoiceId: inv.externalId || inv.id, customer: inv.customer?.name, flow: isWildlifeAr ? 'wildlife' : 'non-wildlife', office: inv.office, amount: amount.toFixed(2), paid: paid.toFixed(2), amountDue: amountDue.toFixed(2), wouldFire: payload.event, target });
      isFullyPaid ? paidFired++ : partialFired++;
      continue;
    }

    try {
      // Route by flow: wildlife fully-paid -> AR_PAID_WEBHOOK; wildlife partial -> AR_PARTIAL_WEBHOOK;
      // non-wildlife fully-paid -> that office's paid webhook (non-wildlife partials already skipped above).
      const webhook = isFullyPaid
        ? (isWildlifeAr ? AR_PAID_WEBHOOK : NONWILDLIFE_PAID_WEBHOOKS[String(inv.office)])
        : AR_PARTIAL_WEBHOOK;
      if (!webhook) { skipped++; results.push({ invoiceId: inv.externalId || inv.id, customer: inv.customer?.name, status: 'skipped_no_webhook', office: inv.office }); continue; }
      const res = await fetch(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (res.ok) {
        // Fully paid -> leave the sequence (clear the flag). Partial -> keep enrolled (drip continues at new
        // balance), just re-synced the balance to PestAI.
        if (isFullyPaid) {
          await prisma.invoice.update({ where: { id: inv.id }, data: { arFollowupSent: false } });
          paidFired++;
        } else {
          // Move the baseline up so this same payment is never announced again.
          await prisma.invoice.update({ where: { id: inv.id }, data: { arEnrolledPaid: paid } }).catch(() => {});
          partialFired++;
        }
        results.push({ invoiceId: inv.externalId || inv.id, customer: inv.customer?.name, fired: payload.event, httpStatus: res.status });
      } else {
        failed++;
        results.push({ invoiceId: inv.externalId || inv.id, customer: inv.customer?.name, status: 'failed', httpStatus: res.status });
      }
    } catch (e: any) {
      failed++;
      results.push({ invoiceId: inv.externalId || inv.id, customer: inv.customer?.name, status: 'error', error: e.message });
    }
    await new Promise(r => setTimeout(r, 1000)); // 1/s throttle, same as ar-followup
  }

  return NextResponse.json({
    ok: true, dry, mode,
    scanned: invoices.length,
    fullyPaid_fired: paidFired, partial_fired: partialFired, skipped, failed,
    results: results.slice(0, 200), // cap output
  });
}
