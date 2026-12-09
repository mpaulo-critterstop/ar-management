// Admin: fix a customer's FR tax rate that was entered as a PERCENT (8.25) instead of a DECIMAL (0.0825) —
// FR treats 8.25 as 825%. Sets customer.taxRate via customer/update, then RE-READS to verify (FR silently
// ignores params it won't accept, so success:true alone proves nothing).
// Optional &tickets=1 also tries the same on the customer's UNPAID invoices whose taxRate > 1 (re-read verified).
//
//   PREVIEW: /api/admin/fr-set-tax-rate?token=critterstop2026&customer=53956&rate=0.0825
//   APPLY:   /api/admin/fr-set-tax-rate?token=critterstop2026&customer=53956&rate=0.0825&confirm=1[&tickets=1]
import { NextRequest, NextResponse } from 'next/server';
import { FR_OFFICES } from '@/lib/helcimBridge';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const FR = 'https://critterstoppest.fieldroutes.com/api';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = (sp.get('customer') || '').trim();
  const rate = parseFloat(sp.get('rate') || '');
  const confirm = sp.get('confirm') === '1';
  const doTickets = sp.get('tickets') === '1';
  if (!/^\d+$/.test(id)) return NextResponse.json({ error: 'customer (FR ID) required' }, { status: 400 });
  if (!(rate >= 0 && rate < 0.2)) return NextResponse.json({ error: 'rate must be a DECIMAL between 0 and 0.2 (e.g. 0.0825 for 8.25%)' }, { status: 400 });

  for (const office of Object.keys(FR_OFFICES)) {
    const cfg = (FR_OFFICES as any)[office];
    const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
    const getCust = async () => {
      const j: any = await fetch(`${FR}/customer/get?customerIDs=${id},${id}&${auth}`).then(r => r.json()).catch(() => null);
      return (j?.customers || []).find((x: any) => String(x.customerID) === id) || null;
    };
    const c = await getCust();
    if (!c) continue;

    // Unpaid invoices carrying the bad rate
    // ticket/search (not customer.ticketIDs — that list can omit new/future-dated invoices, e.g. 289299)
    const ts: any = await fetch(`${FR}/ticket/search?customerIDs=${id}&${auth}`).then(r => r.json()).catch(() => null);
    const tIds: string[] = (ts?.ticketIDs || []).map(String).sort((a: string, b: string) => Number(a) - Number(b));
    const getTickets = async () => {
      if (!tIds.length) return [] as any[];
      const ids = tIds.length === 1 ? [tIds[0], tIds[0]] : tIds.slice(-50);
      const j: any = await fetch(`${FR}/ticket/get?ticketIDs=${ids.join(',')}&${auth}`).then(r => r.json()).catch(() => null);
      return (j?.tickets || []).map((t: any) => ({ ticketID: String(t.ticketID), date: t.invoiceDate, subTotal: t.subTotal, taxAmount: t.taxAmount, total: t.total, balance: t.balance, taxRate: t.taxRate, serviceTaxable: t.serviceTaxable }));
    };
    const ticketsBefore = await getTickets();
    const badTickets = ticketsBefore.filter((t: any) => Number(t.taxRate) > 1 && (Number(t.balance) > 0 || Number(t.total) === 0));

    const before = { taxRate: c.taxRate, zipTaxID: c.zipTaxID };
    if (!confirm) return NextResponse.json({
      mode: 'preview', office, customerID: id, name: `${c.fname || ''} ${c.lname || ''}`.trim(),
      customerTaxRate: { current: c.taxRate, currentMeans: `${(Number(c.taxRate) * 100).toFixed(2)}%`, planned: rate, plannedMeans: `${(rate * 100).toFixed(2)}%` },
      unpaidInvoicesWithBadRate: badTickets,
      apply: `/api/admin/fr-set-tax-rate?token=critterstop2026&customer=${id}&rate=${rate}&confirm=1${badTickets.length ? '&tickets=1' : ''}`,
    });

    // 1) Customer
    const uj: any = await fetch(`${FR}/customer/update?${auth}&customerID=${id}&taxRate=${rate}`, { method: 'POST' }).then(r => r.json()).catch((e) => ({ error: String(e) }));
    const after = await getCust();
    const custOk = after && Math.abs(Number(after.taxRate) - rate) < 1e-6;

    // 2) Tickets (optional)
    const ticketResults: any[] = [];
    if (doTickets) {
      for (const t of badTickets) {
        const tj: any = await fetch(`${FR}/ticket/update?${auth}&ticketID=${t.ticketID}&taxRate=${rate}`, { method: 'POST' }).then(r => r.json()).catch((e) => ({ error: String(e) }));
        ticketResults.push({ ticketID: t.ticketID, before: t.taxRate, frResponse: { success: tj?.success, errorMessage: tj?.errorMessage ?? tj?.error ?? null } });
      }
      const ticketsAfter = await getTickets();
      for (const r of ticketResults) {
        const a = ticketsAfter.find((x: any) => x.ticketID === r.ticketID);
        r.after = a?.taxRate; r.verified = a ? Math.abs(Number(a.taxRate) - rate) < 1e-6 : false;
        r.taxAmountAfter = a?.taxAmount; r.totalAfter = a?.total;
      }
    }

    return NextResponse.json({
      mode: 'APPLIED', office, customerID: id,
      customer: { before, after: after ? { taxRate: after.taxRate, zipTaxID: after.zipTaxID } : null, verified: !!custOk, frResponse: { success: uj?.success, errorMessage: uj?.errorMessage ?? uj?.error ?? null } },
      tickets: doTickets ? ticketResults : `not attempted (${badTickets.length} unpaid invoice(s) carry the bad rate; add &tickets=1)`,
      note: custOk ? 'Customer rate changed and verified by re-read.' : 'FR did NOT change the customer rate (API ignored or rejected it) — fix in the FR UI.',
    });
  }
  return NextResponse.json({ error: `customer ${id} not found` }, { status: 404 });
}
