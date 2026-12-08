// READ-ONLY, zero SmarterLaunch calls: inspects the raw SL webhook payloads already stored in the event log to
// see WHERE the FieldRoutes customer id and the template title now live (both broke on 12/7 ~4:21 PM CT).
//   /api/debug/sl-event-shape?token=critterstop2026[&n=6]
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

// Walk an object and report every path whose value looks like an FR customer id (4-6 digit number) or that has
// "pest_routes"/"integration"/"identifier"/"fieldroutes" in its key.
function interestingPaths(obj: any, base = '', out: any[] = [], depth = 0): any[] {
  if (!obj || typeof obj !== 'object' || depth > 7) return out;
  for (const [k, v] of Object.entries(obj)) {
    const p = base ? `${base}.${k}` : k;
    if (v && typeof v === 'object') { interestingPaths(v, p, out, depth + 1); continue; }
    if (/pest_?routes|integration|identifier|field_?routes|external/i.test(p) || (/^\d{4,6}$/.test(String(v)) && /customer|id/i.test(k))) out.push({ path: p, value: v });
  }
  return out;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const n = Math.min(parseInt(sp.get('n') || '6', 10) || 6, 20);
  const row = await prisma.appSetting.findUnique({ where: { key: 'sl_webhook_events' } });
  const log: any[] = row ? JSON.parse(row.value) : [];
  const excl = log.filter(e => /Permanent Rodent Solution/i.test(`${e.raw?.proposal?.title || ''} ${e.raw?.proposal?.proposal_template?.title || ''}`));
  return NextResponse.json({
    totalEvents: log.length, exclusionEvents: excl.length,
    latest: excl.slice(0, n).map(e => ({
      receivedAt: e.receivedAt, event: e.event, customerUuid: e.customerUuid,
      proposalTitle: e.raw?.proposal?.title ?? null,
      proposalTemplateTitle: e.raw?.proposal?.proposal_template?.title ?? e.raw?.proposal?.proposal_template_title ?? null,
      frIdAtOldPath: e.raw?.customer?.integrations?.pest_routes?.identifier ?? null,
      customerKeys: e.raw?.customer ? Object.keys(e.raw.customer) : null,
      customerIntegrations: e.raw?.customer?.integrations ?? null,
      candidatePaths: interestingPaths(e.raw).slice(0, 25),
    })),
  });
}
