// READ-ONLY: where are a customer's invoices going? For each FR customer ID, finds which office holds it and
// lists its tickets in a date range with bill-to account, office and amounts, totalled by month — plus tickets
// BILLED TO it from other customers (builder master accounts). Answers "did this account's revenue move?"
//   /api/debug/customer-tickets?token=critterstop2026&ids=39053,36048&start=2025-09-01&end=2026-12-31
import { NextRequest, NextResponse } from 'next/server';
import { FR_OFFICES } from '@/lib/helcimBridge';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;
const FR = 'https://critterstoppest.fieldroutes.com/api';
const idp = (a: any[]) => (a.length === 1 ? [a[0], a[0]] : a).join(',');
const j = (u: string) => fetch(u).then(r => r.json()).catch(() => null);

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const ids = (sp.get('ids') || '').split(',').filter(x => /^\d+$/.test(x)).slice(0, 10);
  const start = sp.get('start') || '2025-09-01', end = sp.get('end') || '2026-12-31';
  if (!ids.length) return NextResponse.json({ error: 'ids required' }, { status: 400 });

  const out: any[] = [];
  for (const id of ids) {
    let found: any = null;
    for (const office of Object.keys(FR_OFFICES)) {
      const cfg = (FR_OFFICES as any)[office]; const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
      const cg: any = await j(`${FR}/customer/get?customerIDs=${id},${id}&${auth}`);
      const c = (cg?.customers || []).find((x: any) => String(x.customerID) === id);
      if (!c) continue;
      const dateQ = `dateCreated=${encodeURIComponent(JSON.stringify({ operator: 'BETWEEN', value: [start + ' 00:00:00', end + ' 23:59:59'] }))}`;
      // tickets OF the customer, and tickets BILLED TO the customer
      const own: any = await j(`${FR}/ticket/search?customerIDs=${id}&${dateQ}&${auth}`);
      const billed: any = await j(`${FR}/ticket/search?billToAccountIDs=${id}&${dateQ}&${auth}`);
      // FR silently ignores filters it doesn't support: if billToAccountIDs (or the date filter) was ignored,
      // that search returns the WHOLE office's tickets. Use a list only if its filter was honored and it's small.
      const honored = (r: any, key: string) => r?.success !== false && !(r?.ignoredParams || []).some((p: any) => String(p).includes(key));
      const ownIds: any[] = honored(own, 'customerIDs') ? (own?.ticketIDs || []) : [];
      const billedIds: any[] = honored(billed, 'billToAccountIDs') && (billed?.ticketIDs || []).length <= 3000 ? (billed?.ticketIDs || []) : [];
      const tIds = [...new Set([...ownIds, ...billedIds].map(String))].map(Number).sort((a, b) => b - a).slice(0, 2000).map(String);
      const tickets: any[] = [];
      for (let i = 0; i < tIds.length; i += 200) { const g: any = await j(`${FR}/ticket/get?ticketIDs=${idp(tIds.slice(i, i + 200))}&${auth}`); tickets.push(...(g?.tickets || [])); }
      const inRange = tickets.filter(t => { const d = String(t.invoiceDate || t.dateCreated).slice(0, 10); return d >= start && d <= end; });
      const byMonth: Record<string, { tickets: number; total: number; ownTickets: number; billedFromOthers: number; officeIDs: string[] }> = {};
      for (const t of inRange) {
        const m = String(t.invoiceDate || t.dateCreated).slice(0, 7);
        const b = byMonth[m] = byMonth[m] || { tickets: 0, total: 0, ownTickets: 0, billedFromOthers: 0, officeIDs: [] };
        b.tickets++; b.total = Math.round((b.total + Number(t.total || 0)) * 100) / 100;
        if (String(t.customerID) === id) b.ownTickets++; else b.billedFromOthers++;
        if (!b.officeIDs.includes(String(t.officeID))) b.officeIDs.push(String(t.officeID));
      }
      found = {
        id, foundInOffice: office, name: `${c.fname || ''} ${c.lname || ''}`.trim() || c.companyName, companyName: c.companyName,
        officeID: c.officeID, billToAccountID: c.billToAccountID, masterAccount: c.masterAccount, status: c.status, dateAdded: c.dateAdded, dateCancelled: c.dateCancelled,
        searchIgnoredParams: { own: own?.ignoredParams ?? null, billedTo: billed?.ignoredParams ?? null },
        searchCounts: { own: (own?.ticketIDs || []).length, billedTo: (billed?.ticketIDs || []).length, used: tIds.length },
        ticketsInRange: inRange.length, totalInRange: Math.round(inRange.reduce((s, t) => s + Number(t.total || 0), 0) * 100) / 100,
        byMonth: Object.fromEntries(Object.entries(byMonth).sort()),
        sampleTickets: inRange.slice(0, 8).map(t => ({ ticketID: t.ticketID, customerID: t.customerID, billToAccountID: t.billToAccountID, officeID: t.officeID, invoiceDate: t.invoiceDate, total: t.total, balance: t.balance })),
      };
      break;
    }
    out.push(found || { id, error: 'not found in any office' });
  }
  return NextResponse.json({ range: `${start} → ${end}`, customers: out });
}
