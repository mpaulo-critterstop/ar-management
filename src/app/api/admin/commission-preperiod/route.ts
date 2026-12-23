// Manual Pre-Period Delta adjustment for a PM's commission month (e.g. remove a refunded job from booked revenue).
//   GET ?token=critterstop2026&pm=<name or first name>&month=YYYY-MM                 -> show PM match + current adjustments + commission
//   GET ...&amount=-12647.05&note=...&apply=1                                        -> add the adjustment
//   GET ...&remove=<index>&apply=1                                                   -> remove one
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { computeCommission } from '@/lib/commissions';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const KEY = 'commission_preperiod_adj';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const month = sp.get('month') || '';
  if (!/^\d{4}-\d{2}$/.test(month)) return NextResponse.json({ error: 'month=YYYY-MM required' }, { status: 400 });
  const q = (sp.get('pm') || '').trim().toLowerCase();
  const names = [...new Set((await prisma.commissionPlan.findMany({ select: { pmName: true } })).map(p => p.pmName))];
  const hits = names.filter(n => n.toLowerCase() === q || n.toLowerCase().startsWith(q + ' ') || n.toLowerCase().includes(q));
  if (hits.length !== 1) return NextResponse.json({ error: hits.length ? 'More than one PM matches' : 'No PM matches', matches: hits, allPms: names });
  const pmName = hits[0];
  const row = await prisma.appSetting.findUnique({ where: { key: KEY } });
  const all: Record<string, { amount: number; note?: string; at?: string }[]> = row ? JSON.parse(row.value) : {};
  const k = `${pmName}|${month}`;
  const list = all[k] || [];
  const [y, m] = month.split('-').map(Number);
  const before = await computeCommission(pmName, y, m);

  if (sp.get('apply') !== '1') {
    return NextResponse.json({ mode: 'preview', pmName, month, adjustments: list,
      now: { totalRevenue: before.totalRevenue, prePeriodDelta: before.prePeriodDelta, adjustedRevenue: before.adjustedRevenue, wildlifeCommission: before.wildlifeCommission, totalCommission: before.totalCommission, finalized: before.finalized } });
  }
  if (sp.get('remove') != null) list.splice(Number(sp.get('remove')), 1);
  else {
    const amount = Number(sp.get('amount'));
    if (!isFinite(amount) || !amount) return NextResponse.json({ error: 'amount required' }, { status: 400 });
    list.push({ amount, note: sp.get('note') || '', at: new Date().toISOString() });
  }
  all[k] = list; if (!list.length) delete all[k];
  await prisma.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: JSON.stringify(all) }, update: { value: JSON.stringify(all) } });
  const after = await computeCommission(pmName, y, m);
  const pick = (c: any) => ({ totalRevenue: c.totalRevenue, prePeriodDelta: c.prePeriodDelta, adjustedRevenue: c.adjustedRevenue, wildlifeCommission: c.wildlifeCommission, totalCommission: c.totalCommission });
  return NextResponse.json({ mode: 'APPLIED', pmName, month, adjustments: list, before: pick(before), after: pick(after) });
}
