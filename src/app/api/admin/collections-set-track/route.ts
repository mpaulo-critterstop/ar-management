// Admin: move a customer's open Collections-tracker rows between tables (SCC <-> COLLECTIONS).
// The tracker assigns the track by amount only when an invoice ENTERS (collections-sync never re-sorts existing
// rows), so a manual flip sticks. Rows keep their stage and countdown; a note records the change.
// Refuses rows already acted on (SENT = SCC filed / sent to ARM) unless &force=1, since flipping those would
// misstate what was actually done.
//
//   PREVIEW: /api/admin/collections-set-track?token=critterstop2026&customer=16759&to=COLLECTIONS
//            (or &invoice=<FR invoice #> for a single invoice)
//   APPLY:   ...&confirm=1
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

const CLOSED = ['PAID', 'REMOVED', 'BAD_DEBT_APPROVED'];

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const customer = (sp.get('customer') || '').trim();  // FR customer ID
  const invoice = (sp.get('invoice') || '').trim();    // FR invoice number
  const to = (sp.get('to') || '').trim().toUpperCase();
  const confirm = sp.get('confirm') === '1';
  const force = sp.get('force') === '1';
  if (!customer && !invoice) return NextResponse.json({ error: 'customer (FR id) or invoice (FR #) required' }, { status: 400 });
  if (to !== 'COLLECTIONS' && to !== 'SCC') return NextResponse.json({ error: 'to must be COLLECTIONS or SCC' }, { status: 400 });

  // Resolve tracker rows: by FR invoice #, or via the customer's invoices (FR customer id = Customer.externalId).
  let invoiceIds: string[] = [];
  if (customer) {
    const invs = await prisma.invoice.findMany({ where: { customer: { externalId: customer } }, select: { id: true } });
    invoiceIds = invs.map(i => i.id);
  }
  const rows = await prisma.collectionsTracker.findMany({
    where: { OR: [
      ...(invoice ? [{ invoiceNumber: invoice }] : []),
      ...(invoiceIds.length ? [{ invoiceId: { in: invoiceIds } }] : []),
      ...(customer ? [{ customerId: customer }] : []),
    ] },
    orderBy: { enteredAt: 'asc' },
  });

  const shape = (r: any) => ({ id: r.id, invoiceNumber: r.invoiceNumber, customerName: r.customerName, office: r.office, amount: r.amount, track: r.track, stage: r.stage, enteredAt: r.enteredAt, countdownEnd: r.countdownEnd, sentAt: r.sentAt });
  const toMove = rows.filter(r => r.track !== to && !CLOSED.includes(r.stage) && (force || r.stage !== 'SENT'));
  const blocked = rows.filter(r => r.track !== to && r.stage === 'SENT' && !force);
  const unchanged = rows.filter(r => !toMove.includes(r) && !blocked.includes(r));

  if (!confirm) {
    return NextResponse.json({
      mode: 'PREVIEW — no changes. Add &confirm=1 to move.',
      to, willMove: toMove.map(shape),
      blockedAlreadyActedOn: blocked.map(shape),
      unchanged: unchanged.map(shape),
      note: blocked.length ? 'Blocked rows are already SCC-filed / sent to ARM — add &force=1 only if that is wrong.' : undefined,
    });
  }

  const stamp = new Date().toISOString().slice(0, 10);
  for (const r of toMove) {
    await prisma.collectionsTracker.update({
      where: { id: r.id },
      data: { track: to, notes: `${r.notes ? r.notes + '\n' : ''}[${stamp}] Track changed ${r.track} -> ${to} (admin)` },
    });
  }
  return NextResponse.json({ mode: 'APPLIED', to, moved: toMove.map(r => ({ ...shape(r), track: to })), blockedAlreadyActedOn: blocked.map(shape) });
}
