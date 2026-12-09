// READ-ONLY: what does FieldRoutes expose about a customer's sales tax?
// Finds the customer's office, then returns every tax-related field on the customer record, its subscriptions,
// and its most recent invoices (subTotal / taxAmount / taxRate), plus the effective rate implied by each invoice.
//   /api/debug/fr-tax-probe?token=critterstop2026&customer=53956[&office=DFW]
import { NextRequest, NextResponse } from 'next/server';
import { FR_OFFICES } from '@/lib/helcimBridge';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const FR = 'https://critterstoppest.fieldroutes.com/api';
const taxy = (o: any) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => /tax|exempt/i.test(k)));

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = (sp.get('customer') || '').trim();
  if (!/^\d+$/.test(id)) return NextResponse.json({ error: 'customer (FR ID) required' }, { status: 400 });
  const offices = sp.get('office') ? [sp.get('office')!] : Object.keys(FR_OFFICES);

  for (const office of offices) {
    const cfg = (FR_OFFICES as any)[office]; if (!cfg) continue;
    const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
    const cj: any = await fetch(`${FR}/customer/get?customerIDs=${id},${id}&${auth}`).then(r => r.json()).catch(() => null);
    const c = (cj?.customers || []).find((x: any) => String(x.customerID) === id);
    if (!c) continue;

    // Subscriptions
    const subIds: any[] = c.subscriptionIDs ? String(c.subscriptionIDs).split(',').filter(Boolean) : [];
    let subs: any[] = [];
    if (subIds.length) {
      const sj: any = await fetch(`${FR}/subscription/get?subscriptionIDs=${(subIds.length === 1 ? [subIds[0], subIds[0]] : subIds).join(',')}&${auth}`).then(r => r.json()).catch(() => null);
      subs = (sj?.subscriptions || []).map((s: any) => ({ subscriptionID: s.subscriptionID, serviceType: s.serviceType, active: s.active, ...taxy(s) }));
    }

    // Recent invoices
    const tsj: any = await fetch(`${FR}/ticket/search?customerIDs=${id}&${auth}`).then(r => r.json()).catch(() => null);
    const tIds: any[] = (tsj?.ticketIDs || []).map(Number).sort((a: number, b: number) => b - a).slice(0, 10);
    let tickets: any[] = [];
    if (tIds.length) {
      const tj: any = await fetch(`${FR}/ticket/get?ticketIDs=${(tIds.length === 1 ? [tIds[0], tIds[0]] : tIds).join(',')}&${auth}`).then(r => r.json()).catch(() => null);
      tickets = (tj?.tickets || []).map((t: any) => {
        const sub = Number(t.subTotal || 0), tax = Number(t.taxAmount || 0);
        return { ticketID: t.ticketID, date: t.invoiceDate || t.dateCreated, subTotal: t.subTotal, taxAmount: t.taxAmount, total: t.total, impliedRate: sub > 0 ? `${((tax / sub) * 100).toFixed(4)}%` : null, ...taxy(t), items: (t.items || []).map((i: any) => ({ description: i.description, amount: i.amount, ...taxy(i) })) };
      });
    }

    return NextResponse.json({
      office, customerID: id, name: `${c.fname || ''} ${c.lname || ''}`.trim() || c.companyName,
      address: { address: c.address, city: c.city, state: c.state, zip: c.zip, county: c.county ?? null },
      customerTaxFields: taxy(c),
      allCustomerFieldNames: Object.keys(c),
      subscriptions: subs,
      recentInvoices: tickets,
    });
  }
  return NextResponse.json({ error: `customer ${id} not found in ${offices.join(', ')}` }, { status: 404 });
}
