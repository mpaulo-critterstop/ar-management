// Admin: seed the exclusion-subscription SmarterLaunch cache (slGuarantees/slPm/slCheckedAt on each
// excl_estimate:* record) from data the 2026-12-04 dry run already fetched — so creating those customers'
// Annual Inspections costs ZERO SmarterLaunch calls. Never overwrites an existing cache entry.
//
//   PREVIEW: /api/admin/seed-excl-guarantee-cache?token=critterstop2026
//   APPLY:   ...&apply=1
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { EXCL_GUARANTEE_SEED } from '@/lib/exclGuaranteeSeed';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const apply = sp.get('apply') === '1';

  const rows = await prisma.appSetting.findMany({ where: { key: { startsWith: 'excl_estimate:' } } });
  const byFr = new Map<string, { key: string; rec: any }>();
  for (const r of rows) { try { const rec = JSON.parse(r.value); if (rec.frCustomerId) byFr.set(String(rec.frCustomerId), { key: r.key, rec }); } catch {} }

  const toSeed: string[] = [], alreadyCached: string[] = [], noRecord: string[] = [];
  for (const cid of Object.keys(EXCL_GUARANTEE_SEED)) {
    const hit = byFr.get(cid);
    if (!hit) noRecord.push(cid);
    else if (hit.rec.slCheckedAt) alreadyCached.push(cid);
    else toSeed.push(cid);
  }

  let seeded = 0;
  if (apply) {
    const now = new Date().toISOString();
    for (const cid of toSeed) {
      const { key, rec } = byFr.get(cid)!;
      const s = EXCL_GUARANTEE_SEED[cid];
      rec.slGuarantees = s.guarantees;
      rec.slPm = rec.slPm || s.pm || null;
      rec.slCheckedAt = now;
      rec.slSource = 'seeded from 2026-12-04 dry run';
      await prisma.appSetting.update({ where: { key }, data: { value: JSON.stringify(rec) } });
      seeded++;
    }
  }

  return NextResponse.json({
    mode: apply ? 'APPLIED' : 'PREVIEW — no changes. Add &apply=1 to seed.',
    seedEntries: Object.keys(EXCL_GUARANTEE_SEED).length,
    toSeed: toSeed.length, alreadyCached: alreadyCached.length, noEstimateRecord: noRecord,
    seeded,
  });
}
