// Admin (read-only): list a PM's pest-control commission by month — the LIVE recompute from pest_sales
// next to the STORED value in commission_months (and whether that month is finalized/frozen). Surfaces
// timing gaps like a sale that completed after a month was finalized (compute skips finalized months).
//
//   /api/admin/pm-pest-commission-list?token=critterstop2026&pm=Ryan Fitzsimmons
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { computePmMonthCommission, PestCommCategory } from '@/lib/pestCommission';

export const dynamic = 'force-dynamic';
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const session = await getServerSession(authOptions);
  const tokenOk = sp.get('token') === 'critterstop2026';
  if (!session && !tokenOk) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session && (session.user as any)?.role !== 'Admin' && !tokenOk) return NextResponse.json({ error: 'Admin only' }, { status: 403 });

  const pm = (sp.get('pm') || '').trim();
  if (!pm) return NextResponse.json({ error: 'pm is required' }, { status: 400 });

  // Rodent-as-Pest-Control override (same source as the compute cron).
  let rodentAsPestControlPms: string[] = ['Ryan Fitzsimmons'];
  let overrideEffectiveFrom = '2026-10';
  try {
    const cfg = await prisma.appSetting.findUnique({ where: { key: 'pest_comm_rodent_as_pestcontrol_pms' } });
    if (cfg?.value) { const p = JSON.parse(cfg.value); if (Array.isArray(p.pms)) rodentAsPestControlPms = p.pms; if (p.effectiveFrom) overrideEffectiveFrom = p.effectiveFrom; }
  } catch { /* defaults */ }

  // Completed, commissionable pest sales for this PM.
  const sales = await prisma.pestSale.findMany({
    where: { sellerType: 'pm', pmName: pm, initialDone: true, commissionMonth: { not: null } },
    select: { category: true, contractValue: true, initialCompletedAt: true, commissionMonth: true },
  });

  // Group by commissionMonth, applying the override.
  const groups = new Map<string, { category: PestCommCategory; cv: number; initialCompletedAt: Date | null }[]>();
  for (const s of sales) {
    const month = s.commissionMonth!;
    let cat = s.category as PestCommCategory;
    if (cat === 'Rodent Bundle' && rodentAsPestControlPms.includes(pm) && month >= overrideEffectiveFrom) cat = 'Pest Control';
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month)!.push({ category: cat, cv: s.contractValue || 0, initialCompletedAt: s.initialCompletedAt });
  }

  // Stored commission_months for this PM.
  const stored = await prisma.commissionMonth.findMany({ where: { pmName: pm } });
  const storedByMonth = new Map<string, any>();
  for (const r of stored) {
    const key = `${r.month.getUTCFullYear()}-${String(r.month.getUTCMonth() + 1).padStart(2, '0')}`;
    storedByMonth.set(key, r);
  }

  const allMonths = [...new Set([...groups.keys(), ...storedByMonth.keys()])].sort();
  const rows = allMonths.map(month => {
    const saleList = groups.get(month) || [];
    const { total, byCategory } = computePmMonthCommission(saleList);
    const computed = r2(total);
    const st = storedByMonth.get(month);
    const storedComm = st ? r2(st.pestControlComm) : null;
    const finalized = st ? !!st.finalized : false;
    const diff = storedComm === null ? null : r2(computed - storedComm);
    return {
      month,
      saleCount: saleList.filter(s => s.initialCompletedAt != null && s.category !== 'EXCLUDE').length,
      computed,
      stored: storedComm,
      diff,
      finalized,
      finalizedAt: st?.finalizedAt ?? null,
      byCategory: Object.fromEntries(Object.entries(byCategory).map(([k, v]) => [k, r2(v as number)])),
      flag: diff !== null && Math.abs(diff) >= 0.01 ? (finalized ? 'FROZEN — live differs from paid' : 'open — will update on next compute') : null,
    };
  });

  const totals = {
    computedAllTime: r2(rows.reduce((s, r) => s + r.computed, 0)),
    storedAllTime: r2(rows.reduce((s, r) => s + (r.stored || 0), 0)),
  };

  return NextResponse.json({ pm, override: { rodentAsPestControl: rodentAsPestControlPms.includes(pm), effectiveFrom: overrideEffectiveFrom }, totals, months: rows });
}
