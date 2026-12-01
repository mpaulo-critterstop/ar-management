import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { CLOSEOUT_FORM_TEMPLATE_ID } from '@/lib/closeout';
export const dynamic = 'force-dynamic';
export const maxDuration = 800;
const BASE_URL = 'https://critterstoppest.fieldroutes.com/api';
const OFFICES: Record<string, any> = {
  DFW: { key: process.env.FIELDROUTES_KEY_DFW, token: process.env.FIELDROUTES_TOKEN_DFW },
  ATX: { key: process.env.FIELDROUTES_KEY_ATX, token: process.env.FIELDROUTES_TOKEN_ATX },
  OKC: { key: process.env.FIELDROUTES_KEY_OKC, token: process.env.FIELDROUTES_TOKEN_OKC },
  CStat: { key: process.env.FIELDROUTES_KEY_CSTAT, token: process.env.FIELDROUTES_TOKEN_CSTAT },
};
let chain: Promise<any> = Promise.resolve();
function frFetch(url: string): Promise<any> {
  const run = chain.then(async () => { await new Promise(r => setTimeout(r, 150)); const r = await fetch(url); return r.json(); });
  chain = run.catch(() => {});
  return run;
}
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const officeName = sp.get('office') || 'ATX';
  const cfg = OFFICES[officeName];
  const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
  // ALL active jobs (both FAR and non-FAR) so we can REPORT which affected ones have FAR
  const jobs = await prisma.dispatchJob.findMany({
    where: { office: officeName, status: 'ACTIVE' },
    select: { id: true, closedOut: true, hasFAR: true, farDone: true, hasExclusion: true, hasTrapping: true, customer: { select: { externalId: true, name: true } } },
    orderBy: { customer: { externalId: 'asc' } },
  });
  const noFar: any[] = [], withFar: any[] = [];
  for (const job of jobs) {
    const custId = job.customer?.externalId; if (!custId) continue;
    const fs = await frFetch(`${BASE_URL}/form/search?customerID=${custId}&${auth}`);
    const ids = fs?.contractIDs || fs?.formIDs || [];
    if (!ids.length) continue;
    const fg = await frFetch(`${BASE_URL}/form/get?contractIDs=${ids.join(',')}${ids.length===1?','+ids[0]:''}&${auth}`);
    const co = (fg?.forms || fg?.contracts || []).filter((f: any) => parseInt(String(f.formTemplateID)) === CLOSEOUT_FORM_TEMPLATE_ID);
    if (!co.length) continue;
    const latest = co.map((f: any) => new Date(f.dateAdded)).sort((a: Date, b: Date) => b.getTime() - a.getTime())[0];
    const rec = { custId, name: job.customer?.name, closed: latest.toISOString().slice(0,10), hasFAR: job.hasFAR, farDone: job.farDone };
    if (job.hasFAR) withFar.push(rec); else noFar.push(rec);
  }
  return NextResponse.json({ office: officeName, totalActiveJobs: jobs.length,
    affectedNoFAR: { count: noFar.length, list: noFar },
    affectedWithFAR: { count: withFar.length, note: 'have closeout form AND a FAR — would NOT be auto-closed (need FAR completion); flagged for awareness', list: withFar },
  });
}
