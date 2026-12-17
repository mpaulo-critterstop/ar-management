// READ-ONLY: active recurring subscriptions in an office whose service is PAST DUE — last completed service
// older than the plan's frequency (+ grace), with no completed visit since. Also counts cancellations, so
// "not serviced" can be told apart from "cancelled".
//   /api/debug/overdue-services?token=critterstop2026&office=CStat[&grace=14][&format=csv][&cancelledSince=2025-09-22]
import { NextRequest, NextResponse } from 'next/server';
import { FR_OFFICES } from '@/lib/helcimBridge';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const FR = 'https://critterstoppest.fieldroutes.com/api';
const idp = (a: any[]) => (a.length === 1 ? [a[0], a[0]] : a).join(',');
const j = (u: string) => fetch(u).then(r => r.json()).catch(() => null);
const r2 = (n: number) => Math.round(n * 100) / 100;
const day = (s: any) => { const v = String(s || ''); return v && !v.startsWith('0000') ? v.slice(0, 10) : null; };

async function getAll(kind: string, param: string, ids: any[], auth: string, key: string) {
  const out: any[] = []; const chunks: any[][] = [];
  for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
  for (let i = 0; i < chunks.length; i += 4) {
    const res = await Promise.all(chunks.slice(i, i + 4).map(c => j(`${FR}/${kind}/get?${param}=${idp(c)}&${auth}`)));
    res.forEach((g: any) => out.push(...(g?.[key] || [])));
  }
  return out;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const officeName = sp.get('office') || 'CStat';
  const grace = parseInt(sp.get('grace') || '14');
  const cancelledSince = sp.get('cancelledSince') || '2025-09-22';
  const cfg = (FR_OFFICES as any)[officeName];
  if (!cfg) return NextResponse.json({ error: 'unknown office' }, { status: 400 });
  const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
  const officeId = String(cfg.officeId);
  const today = new Date().toISOString().slice(0, 10);

  // Active plans only (the office holds ~17k subscriptions, mostly old inactive ones), plus a separate
  // date-filtered search for plans cancelled since the cutoff.
  const s: any = await j(`${FR}/subscription/search?officeIDs=${officeId}&active=1&${auth}`);
  const ids: any[] = s?.subscriptionIDs || [];
  if ((s?.ignoredParams || []).length || ids.length > 6000) return NextResponse.json({ error: 'FR did not narrow the active search', ignoredParams: s?.ignoredParams, count: ids.length });
  const cq = encodeURIComponent(JSON.stringify({ operator: '>=', value: cancelledSince + ' 00:00:00' }));
  const cs: any = await j(`${FR}/subscription/search?officeIDs=${officeId}&active=0&dateCancelled=${cq}&${auth}`);
  const cIds: any[] = !(cs?.ignoredParams || []).length && (cs?.subscriptionIDs || []).length <= 4000 ? (cs?.subscriptionIDs || []) : [];
  const cancelNote = (cs?.ignoredParams || []).length ? `cancellation search ignored ${cs.ignoredParams.join(', ')}` : (cs?.subscriptionIDs || []).length > 4000 ? `cancellation search returned ${(cs?.subscriptionIDs || []).length} (not narrowed); skipped` : null;
  const subs = (await getAll('subscription', 'subscriptionIDs', [...new Set([...ids, ...cIds].map(String))], auth, 'subscriptions')).filter(x => String(x.officeID) === officeId);

  const custIds = [...new Set(subs.map(x => String(x.customerID)))];
  const custs = await getAll('customer', 'customerIDs', custIds, auth, 'customers');
  const cm = new Map(custs.map((c: any) => [String(c.customerID), c]));

  const active = subs.filter(x => String(x.active) === '1');
  const recurring = active.filter(x => Number(x.frequency || 0) > 0);
  const rows = recurring.map(x => {
    const c: any = cm.get(String(x.customerID)) || {};
    const freq = Number(x.frequency);
    const last = day(x.lastCompleted) || day(x.initialServiceDate) || day(x.dateAdded);
    const dueBy = last ? new Date(Date.parse(last) + (freq + grace) * 86400000).toISOString().slice(0, 10) : null;
    const daysLate = dueBy ? Math.floor((Date.parse(today) - Date.parse(dueBy)) / 86400000) : null;
    const price = Number(x.recurringCharge || x.serviceCharge || 0);
    return {
      customer: c.companyName || `${c.fname || ''} ${c.lname || ''}`.trim() || x.customerID, customerID: x.customerID, subscriptionID: x.subscriptionID,
      customerActive: String(c.status ?? '') === '1', phone: c.phone1 || null, city: c.city || null,
      serviceType: x.serviceType || x.serviceTypeID || null, frequencyDays: freq, pricePerVisit: r2(price),
      lastCompleted: day(x.lastCompleted), dueBy, daysLate, nextScheduled: day(x.nextService),
      neverServiced: !day(x.lastCompleted),
    };
  });
  const overdue = rows.filter(r => r.daysLate != null && r.daysLate > 0 && r.customerActive).sort((a, b) => (b.daysLate! - a.daysLate!));
  const bucket = (lo: number, hi: number) => { const g = overdue.filter(r => r.daysLate! >= lo && r.daysLate! < hi); return { subscriptions: g.length, valuePerMissedVisit: r2(g.reduce((s, r) => s + r.pricePerVisit, 0)) }; };
  // Missed visits so far ≈ how many whole service cycles have passed since the due date (at least one).
  const missedValue = overdue.reduce((s, r) => s + r.pricePerVisit * (1 + Math.floor(r.daysLate! / r.frequencyDays)), 0);

  const cancelled = subs.filter(x => String(x.active) !== '1' && day(x.dateCancelled) && day(x.dateCancelled)! >= cancelledSince);
  const cancelByMonth: Record<string, number> = {};
  cancelled.forEach(x => { const m = day(x.dateCancelled)!.slice(0, 7); cancelByMonth[m] = (cancelByMonth[m] || 0) + 1; });

  if (sp.get('format') === 'csv') {
    const esc = (v: any) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const head = ['Customer', 'FR ID', 'Phone', 'City', 'Service type', 'Frequency (days)', 'Price per visit', 'Last completed', 'Due by', 'Days late', 'Next scheduled', 'Never serviced'];
    const body = overdue.map(r => [r.customer, r.customerID, r.phone, r.city, r.serviceType, r.frequencyDays, r.pricePerVisit, r.lastCompleted, r.dueBy, r.daysLate, r.nextScheduled, r.neverServiced ? 'Yes' : ''].map(esc).join(','));
    return new NextResponse([head.join(','), ...body].join('\n'), { headers: { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="${officeName}-overdue-services-${today}.csv"` } });
  }

  return NextResponse.json({
    office: officeName, asOf: today, graceDays: grace,
    subscriptions: { total: subs.length, active: active.length, activeRecurring: recurring.length },
    overdue: {
      subscriptions: overdue.length,
      valueOfOneVisitEach: r2(overdue.reduce((s, r) => s + r.pricePerVisit, 0)),
      estMissedVisitsValueToDate: r2(missedValue),
      withNextVisitScheduled: overdue.filter(r => r.nextScheduled && r.nextScheduled >= today).length,
      neverServiced: overdue.filter(r => r.neverServiced).length,
      byDaysLate: { '1-30': bucket(1, 31), '31-60': bucket(31, 61), '61-90': bucket(61, 91), '91-180': bucket(91, 181), '180+': bucket(181, 100000) },
      byFrequency: Object.fromEntries([...new Set(overdue.map(r => r.frequencyDays))].sort((a, b) => a - b).map(f => [`${f} days`, overdue.filter(r => r.frequencyDays === f).length])),
      byLastCompletedMonth: Object.fromEntries(Object.entries(overdue.reduce((m: any, r) => { const k = (r.lastCompleted || 'never').slice(0, 7); m[k] = (m[k] || 0) + 1; return m; }, {})).sort()),
    },
    cancelledSince: { since: cancelledSince, count: cancelled.length, recurringOnly: cancelled.filter(x => Number(x.frequency || 0) > 0).length, byMonth: Object.fromEntries(Object.entries(cancelByMonth).sort()), note: cancelNote },
    top50MostLate: overdue.slice(0, 50),
    csv: `/api/debug/overdue-services?token=critterstop2026&office=${officeName}&format=csv`,
    sampleSubscriptionFields: subs[0] ? Object.keys(subs[0]) : null,
  });
}
