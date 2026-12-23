// Recent Estimate Builder drafts: the link the Hub gave, and whether SmarterLaunch knows that proposal uuid.
//   GET ?token=critterstop2026[&n=5]
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { sl } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const n = Math.min(10, Number(sp.get('n') || 5));
  const rows = await prisma.appSetting.findMany({ where: { key: { startsWith: 'eb_draft_' } }, orderBy: { updatedAt: 'desc' }, take: n * 2 });
  const seen = new Set<string>(); const out: any[] = [];
  for (const r of rows) {
    let rec: any; try { rec = JSON.parse(r.value); } catch { continue; }
    if (!rec?.proposalUuid || seen.has(rec.proposalUuid)) continue;
    seen.add(rec.proposalUuid);
    let sl_: any = null;
    try {
      const d = (await sl('GET', `/proposals/${rec.proposalUuid}`))?.data || {};
      sl_ = { found: true, uuid: d.uuid, title: d.title, versionUuid: d.latest_version?.uuid, status: d.status?.name || d.status?.status_code || d.status, deleted: d.deleted_at || null };
    } catch (e: any) { sl_ = { found: false, status: e?.status, msg: e?.body?.msg }; }
    out.push({ key: r.key, at: rec.at, action: rec.action, linkGiven: rec.url, proposalUuid: rec.proposalUuid, sl: sl_ });
    if (out.length >= n) break;
  }
  return NextResponse.json({ drafts: out });
}
