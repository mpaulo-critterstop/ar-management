// READ-ONLY, runs in the background: an office's subscription cancellations since a date, and new subscriptions
// added since that date — so churn and growth sit side by side. FR ignores date filters on subscription search,
// so this pulls every subscription of the office (active and inactive) and filters here.
//   START:  /api/debug/cancellations?token=critterstop2026&office=CStat&since=2025-09-22
//   RESULT: /api/debug/cancellations?token=critterstop2026&office=CStat&status=1
import { NextRequest, NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { prisma } from '@/lib/prisma';
import { FR_OFFICES } from '@/lib/helcimBridge';

export const dynamic = 'force-dynamic';
export const maxDuration = 800;
const FR = 'https://critterstoppest.fieldroutes.com/api';
const idp = (a: any[]) => (a.length === 1 ? [a[0], a[0]] : a).join(',');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const j = async (u: string) => {
  for (let i = 0; i < 3; i++) {
    const r: any = await fetch(u).then(x => x.json()).catch(() => null);
    if (r && r.success !== false) return r;
    await sleep(4000 * (i + 1));
  }
  return null;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const day = (s: any) => { const v = String(s || ''); return v && !v.startsWith('0000') ? v.slice(0, 10) : null; };
const key = (o: string) => `debug_cancellations_${o}`;
const save = async (o: string, v: any) => { const s = JSON.stringify(v); await prisma.appSetting.upsert({ where: { key: key(o) }, create: { key: key(o), value: s }, update: { value: s } }).catch(() => {}); };

async function run(officeName: string, since: string) {
  const cfg = (FR_OFFICES as any)[officeName];
  const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
  const officeId = String(cfg.officeId);
  const state: any = { office: officeName, since, running: true, startedAt: new Date().toISOString(), progress: 'searching' };
  await save(officeName, state);
  try {
    const s: any = await j(`${FR}/subscription/search?officeIDs=${officeId}&${auth}`);
    const ids: any[] = s?.subscriptionIDs || [];
    const subs: any[] = [];
    for (let i = 0; i < ids.length; i += 1000) {
      const block = ids.slice(i, i + 1000);
      const chunks: any[][] = []; for (let k = 0; k < block.length; k += 200) chunks.push(block.slice(k, k + 200));
      const res = await Promise.all(chunks.map(c => j(`${FR}/subscription/get?subscriptionIDs=${idp(c)}&${auth}`)));
      res.forEach((g: any) => subs.push(...(g?.subscriptions || [])));
      state.progress = `fetched ${Math.min(i + 1000, ids.length)} of ${ids.length}`; await save(officeName, state);
      await sleep(1500);
    }
    const mine = subs.filter(x => String(x.officeID) === officeId);
    const annual = (x: any) => Number(x.annualRecurringValue || 0) || (Number(x.recurringCharge || 0) * (Number(x.frequency) > 0 ? 360 / Number(x.frequency) : 0));
    const recurring = (x: any) => Number(x.frequency || 0) > 0;
    const cancelled = mine.filter(x => day(x.dateCancelled) && day(x.dateCancelled)! >= since);
    const added = mine.filter(x => day(x.dateAdded) && day(x.dateAdded)! >= since);

    const monthly = (xs: any[], dateKey: string) => {
      const m: Record<string, { count: number; recurring: number; annualValue: number }> = {};
      xs.forEach(x => { const k = day(x[dateKey])!.slice(0, 7); const b = m[k] = m[k] || { count: 0, recurring: 0, annualValue: 0 }; b.count++; if (recurring(x)) { b.recurring++; b.annualValue += annual(x); } });
      return Object.fromEntries(Object.entries(m).sort().map(([k, v]) => [k, { ...v, annualValue: r2(v.annualValue) }]));
    };
    const tally = (xs: any[], f: (x: any) => string) => {
      const m: Record<string, { count: number; annualValue: number }> = {};
      xs.forEach(x => { const k = f(x) || '(blank)'; const b = m[k] = m[k] || { count: 0, annualValue: 0 }; b.count++; b.annualValue += recurring(x) ? annual(x) : 0; });
      return Object.entries(m).map(([k, v]) => ({ key: k, count: v.count, annualValue: r2(v.annualValue) })).sort((a, b) => b.annualValue - a.annualValue || b.count - a.count);
    };

    // customer names for the biggest recurring cancellations
    const topC = cancelled.filter(recurring).sort((a, b) => annual(b) - annual(a)).slice(0, 40);
    const cIds = [...new Set(topC.map(x => String(x.customerID)))];
    const cg: any = cIds.length ? await j(`${FR}/customer/get?customerIDs=${idp(cIds)}&${auth}`) : null;
    const names = new Map((cg?.customers || []).map((c: any) => [String(c.customerID), c.companyName || `${c.fname || ''} ${c.lname || ''}`.trim()]));
    // Cancelled-and-re-added on the same customer (plan swaps, not real churn)
    const addedByCust = new Set(added.filter(x => String(x.active) === '1').map(x => String(x.customerID)));

    const recC = cancelled.filter(recurring), recA = added.filter(recurring);
    Object.assign(state, {
      running: false, finishedAt: new Date().toISOString(), progress: 'done',
      subscriptionsInOffice: mine.length,
      summary: {
        cancelled: { all: cancelled.length, recurring: recC.length, annualValue: r2(recC.reduce((s, x) => s + annual(x), 0)) },
        cancelledButCustomerHasNewActivePlan: { recurring: recC.filter(x => addedByCust.has(String(x.customerID))).length, annualValue: r2(recC.filter(x => addedByCust.has(String(x.customerID))).reduce((s, x) => s + annual(x), 0)) },
        added: { all: added.length, recurring: recA.length, annualValue: r2(recA.reduce((s, x) => s + annual(x), 0)), stillActive: recA.filter(x => String(x.active) === '1').length },
        netRecurringAnnualValue: r2(recA.filter(x => String(x.active) === '1').reduce((s, x) => s + annual(x), 0) - recC.reduce((s, x) => s + annual(x), 0)),
      },
      cancellationsByMonth: monthly(cancelled, 'dateCancelled'),
      additionsByMonth: monthly(added, 'dateAdded'),
      cancelledByServiceType: tally(recC, x => String(x.serviceType || '')).slice(0, 20),
      cancelledByReason: tally(recC, x => String(x.cxlNotes || '').trim().slice(0, 80)).slice(0, 30),
      cancelledBy: tally(recC, x => String(x.cancelledBy || '')).slice(0, 15),
      biggestRecurringCancellations: topC.map(x => ({ customer: names.get(String(x.customerID)) || x.customerID, customerID: x.customerID, serviceType: x.serviceType, frequency: x.frequency, recurringCharge: x.recurringCharge, annualValue: r2(annual(x)), dateAdded: day(x.dateAdded), dateCancelled: day(x.dateCancelled), reason: x.cxlNotes || null, swappedToNewPlan: addedByCust.has(String(x.customerID)) })),
    });
  } catch (e: any) {
    Object.assign(state, { running: false, error: String(e?.message || e).slice(0, 300) });
  }
  await save(officeName, state);
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const officeName = sp.get('office') || 'CStat';
  if (!(FR_OFFICES as any)[officeName]) return NextResponse.json({ error: 'unknown office' }, { status: 400 });
  if (sp.get('status') === '1') {
    const r = await prisma.appSetting.findUnique({ where: { key: key(officeName) } }).catch(() => null);
    return NextResponse.json(r ? JSON.parse(r.value) : { none: true });
  }
  const since = sp.get('since') || '2025-09-22';
  waitUntil(run(officeName, since));
  return NextResponse.json({ started: true, office: officeName, since, status: `/api/debug/cancellations?token=critterstop2026&office=${officeName}&status=1` });
}
