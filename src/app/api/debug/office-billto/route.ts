// READ-ONLY: every FR ticket of one office in a date range, grouped by the account it is BILLED TO.
// The Hub skips tickets whose bill-to account differs from the customer (builder/house sub-accounts billed to a
// master), so builder revenue such as Stylecraft's is invisible there. This totals ALL of the office's tickets,
// shows how much is billed to another account and to which accounts, by month.
//   /api/debug/office-billto?token=critterstop2026&office=CStat&start=2026-10-01&end=2026-11-30
import { NextRequest, NextResponse } from 'next/server';
import { FR_OFFICES } from '@/lib/helcimBridge';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const FR = 'https://critterstoppest.fieldroutes.com/api';
const idp = (a: any[]) => (a.length === 1 ? [a[0], a[0]] : a).join(',');
const j = (u: string) => fetch(u).then(r => r.json()).catch(() => null);
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const officeName = sp.get('office') || 'CStat';
  const start = sp.get('start') || '2026-10-01', end = sp.get('end') || '2026-11-30';
  const cfg = (FR_OFFICES as any)[officeName];
  if (!cfg) return NextResponse.json({ error: 'unknown office' }, { status: 400 });
  const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
  const officeId = String(cfg.officeId);

  const dateQ = `dateCreated=${encodeURIComponent(JSON.stringify({ operator: 'BETWEEN', value: [start + ' 00:00:00', end + ' 23:59:59'] }))}`;
  const s: any = await j(`${FR}/ticket/search?${dateQ}${officeId ? `&officeIDs=${officeId}` : ''}&${auth}`);
  const ids: any[] = s?.ticketIDs || [];
  const ignored = s?.ignoredParams || [];
  if (ignored.length || ids.length > 8000) {
    return NextResponse.json({ error: 'FR did not narrow the search enough — not fetching', ignoredParams: ignored, count: ids.length, officeIdUsed: officeId || null });
  }
  // fetch in parallel batches
  const tickets: any[] = [];
  const chunks: any[][] = []; for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
  for (let i = 0; i < chunks.length; i += 4) {
    const res = await Promise.all(chunks.slice(i, i + 4).map(c => j(`${FR}/ticket/get?ticketIDs=${idp(c)}&${auth}`)));
    res.forEach((g: any) => tickets.push(...(g?.tickets || [])));
  }
  const live = tickets.filter(t => String(t.active ?? '1') === '1');
  const inOffice = officeId ? live.filter(t => String(t.officeID) === officeId) : live;

  const byMonth: Record<string, any> = {};
  const byBillTo: Record<string, { tickets: number; total: number; customers: Set<string>; months: Record<string, number> }> = {};
  for (const t of inOffice) {
    const m = String(t.invoiceDate || t.dateCreated).slice(0, 7);
    const amt = Number(t.total || 0);
    const other = String(t.billToAccountID || t.customerID) !== String(t.customerID);
    const b = byMonth[m] = byMonth[m] || { tickets: 0, total: 0, ownBilled: 0, billedToOtherAccount: 0, zeroTickets: 0 };
    b.tickets++; b.total += amt; if (other) b.billedToOtherAccount += amt; else b.ownBilled += amt; if (amt === 0) b.zeroTickets++;
    if (other) {
      const k = String(t.billToAccountID);
      const x = byBillTo[k] = byBillTo[k] || { tickets: 0, total: 0, customers: new Set(), months: {} };
      x.tickets++; x.total += amt; x.customers.add(String(t.customerID)); x.months[m] = (x.months[m] || 0) + amt;
    }
  }
  // names of the top bill-to accounts
  const top = Object.entries(byBillTo).sort((a, b) => b[1].total - a[1].total).slice(0, 25);
  const nameIds = top.map(([k]) => k);
  const cg: any = nameIds.length ? await j(`${FR}/customer/get?customerIDs=${idp(nameIds)}&${auth}`) : null;
  const names = new Map<string, string>((cg?.customers || []).map((c: any) => [String(c.customerID), c.companyName || `${c.fname || ''} ${c.lname || ''}`.trim()]));

  return NextResponse.json({
    office: officeName, officeId, range: `${start} → ${end}`, ticketsFound: ids.length, ticketsInOffice: inOffice.length,
    byMonth: Object.fromEntries(Object.entries(byMonth).sort().map(([m, v]: any) => [m, { ...v, total: r2(v.total), ownBilled: r2(v.ownBilled), billedToOtherAccount: r2(v.billedToOtherAccount) }])),
    billedToOtherAccounts: top.map(([k, v]) => ({ billToAccountID: k, name: names.get(k) || null, tickets: v.tickets, houses: v.customers.size, total: r2(v.total),
      months: Object.fromEntries(Object.entries(v.months).sort().map(([m, x]) => [m, r2(x as number)])) })),
  });
}
