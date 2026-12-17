// READ-ONLY: why is an office's revenue down? Compares two periods from the Hub's invoice table (FR tickets,
// by invoice date): by service type and by customer, with lost / new / shrinking customers, and month-by-month
// totals by service type so you can tie it to the P&L.
//   /api/debug/office-yoy?token=critterstop2026&office=CStat&a=2025-10-01,2025-11-30&b=2026-10-01,2026-11-30
//   optional: &exclude=Bell  (customer-name filter, comma list)  &monthsFrom=2025-09-01
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const office = sp.get('office') || 'CStat';
  const [aS, aE] = (sp.get('a') || '2025-10-01,2025-11-30').split(',');
  const [bS, bE] = (sp.get('b') || '2026-10-01,2026-11-30').split(',');
  const excl = (sp.get('exclude') || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const monthsFrom = sp.get('monthsFrom') || '2025-09-01';
  const d = (s: string, end = false) => new Date(s + (end ? 'T23:59:59.999Z' : 'T00:00:00.000Z'));

  const rows = await prisma.invoice.findMany({
    where: { office: { equals: office, mode: 'insensitive' }, date: { gte: d(monthsFrom) } },
    select: { id: true, date: true, amount: true, serviceType: true, serviceId: true, customerId: true,
      customer: { select: { name: true, externalId: true, commercialAccount: true, status: true } } },
  });
  const isExcl = (n: string) => excl.some(x => n.toLowerCase().includes(x));
  const inv = rows.map(r => ({ ...r, amt: Number(r.amount), name: r.customer?.name || r.customerId, svc: r.serviceType || `service ${r.serviceId ?? '?'}` }));
  const excluded = inv.filter(r => isExcl(r.name));
  const keep = inv.filter(r => !isExcl(r.name));

  // Monthly totals by service type
  const months: Record<string, Record<string, number>> = {};
  for (const r of keep) {
    const m = r.date.toISOString().slice(0, 7);
    months[m] = months[m] || {}; months[m][r.svc] = (months[m][r.svc] || 0) + r.amt;
    months[m]['TOTAL'] = (months[m]['TOTAL'] || 0) + r.amt;
  }
  const exclMonthly: Record<string, number> = {};
  for (const r of excluded) { const m = r.date.toISOString().slice(0, 7); exclMonthly[m] = (exclMonthly[m] || 0) + r.amt; }

  const inP = (r: any, s: string, e: string) => r.date >= d(s) && r.date <= d(e, true);
  const A = keep.filter(r => inP(r, aS, aE)), B = keep.filter(r => inP(r, bS, bE));
  const sum = (xs: any[]) => xs.reduce((s, r) => s + r.amt, 0);

  // By service type
  const svcs = new Set([...A, ...B].map(r => r.svc));
  const bySvc = [...svcs].map(s => {
    const a = A.filter(r => r.svc === s), b = B.filter(r => r.svc === s);
    return { serviceType: s, a: r2(sum(a)), b: r2(sum(b)), change: r2(sum(b) - sum(a)), invoicesA: a.length, invoicesB: b.length, customersA: new Set(a.map(r => r.customerId)).size, customersB: new Set(b.map(r => r.customerId)).size };
  }).sort((x, y) => x.change - y.change);

  // By customer
  const custs = new Set([...A, ...B].map(r => r.customerId));
  const byCust = [...custs].map(c => {
    const a = A.filter(r => r.customerId === c), b = B.filter(r => r.customerId === c);
    const any = (a[0] || b[0]);
    return { customer: any.name, frId: any.customer?.externalId, commercial: any.customer?.commercialAccount, status: any.customer?.status,
      a: r2(sum(a)), b: r2(sum(b)), change: r2(sum(b) - sum(a)), servicesA: [...new Set(a.map(r => r.svc))], servicesB: [...new Set(b.map(r => r.svc))] };
  });
  const lost = byCust.filter(c => c.a > 0 && c.b <= 0).sort((x, y) => y.a - x.a);
  const gained = byCust.filter(c => c.a <= 0 && c.b > 0).sort((x, y) => y.b - x.b);
  const shrank = byCust.filter(c => c.a > 0 && c.b > 0 && c.change < 0).sort((x, y) => x.change - y.change);
  const grew = byCust.filter(c => c.a > 0 && c.b > 0 && c.change > 0).sort((x, y) => y.change - x.change);

  // Revenue concentration
  const topA = [...byCust].sort((x, y) => y.a - x.a).slice(0, 15).map(c => ({ customer: c.customer, a: c.a, b: c.b }));

  return NextResponse.json({
    office, periodA: `${aS} → ${aE}`, periodB: `${bS} → ${bE}`, excluded: excl,
    totals: { a: r2(sum(A)), b: r2(sum(B)), change: r2(sum(B) - sum(A)), pct: sum(A) ? `${(((sum(B) - sum(A)) / sum(A)) * 100).toFixed(1)}%` : null,
      invoicesA: A.length, invoicesB: B.length, customersA: new Set(A.map(r => r.customerId)).size, customersB: new Set(B.map(r => r.customerId)).size },
    bridge: {
      lostCustomers: { count: lost.length, revenue: r2(lost.reduce((s, c) => s - c.a, 0)) },
      newCustomers: { count: gained.length, revenue: r2(gained.reduce((s, c) => s + c.b, 0)) },
      shrinkingCustomers: { count: shrank.length, revenue: r2(shrank.reduce((s, c) => s + c.change, 0)) },
      growingCustomers: { count: grew.length, revenue: r2(grew.reduce((s, c) => s + c.change, 0)) },
    },
    byServiceType: bySvc,
    topLost: lost.slice(0, 25), topShrank: shrank.slice(0, 15), topNew: gained.slice(0, 15),
    topCustomersPeriodA: topA,
    monthlyByServiceType: Object.fromEntries(Object.entries(months).sort().map(([m, v]) => [m, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, r2(x)]).sort((p, q) => (q[1] as number) - (p[1] as number)))])),
    excludedCustomersMonthly: Object.fromEntries(Object.entries(exclMonthly).sort().map(([m, v]) => [m, r2(v)])),
    note: 'Hub invoices = FR tickets the sync keeps: $0 tickets and tickets billed to a different account (bill-to ≠ customer, e.g. builder master accounts) are NOT in the Hub, so totals can sit below the P&L.',
  });
}
