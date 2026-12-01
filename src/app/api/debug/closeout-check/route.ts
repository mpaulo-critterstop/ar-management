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
  const run = chain.then(async () => { await new Promise(r => setTimeout(r, 300)); const r = await fetch(url); return r.json(); });
  chain = run.catch(() => {});
  return run;
}
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const officeName = sp.get('office') || 'ATX';
  const cfg = OFFICES[officeName];
  const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
  // all ACTIVE non-FAR jobs in this office (candidates that a form could close)
  const jobs = await prisma.dispatchJob.findMany({
    where: { office: officeName, status: 'ACTIVE', hasFAR: false },
    select: { id: true, closedOut: true, customer: { select: { externalId: true, name: true } } },
  });
  const affected: any[] = [];
  let checked = 0;
  const limit = parseInt(sp.get('limit') || '60');
  for (const job of jobs.slice(0, limit)) {
    const custId = job.customer?.externalId; if (!custId) continue;
    checked++;
    const fs = await frFetch(`${BASE_URL}/form/search?customerID=${custId}&${auth}`);
    const ids = fs?.contractIDs || fs?.formIDs || [];
    if (!ids.length) continue;
    const fg = await frFetch(`${BASE_URL}/form/get?contractIDs=${ids.join(',')}${ids.length===1?','+ids[0]:''}&${auth}`);
    const co = (fg?.forms || fg?.contracts || []).filter((f: any) => parseInt(String(f.formTemplateID)) === CLOSEOUT_FORM_TEMPLATE_ID);
    if (co.length) affected.push({ custId, name: job.customer?.name, formId: co[0].formID || co[0].contractID, dateAdded: co[0].dateAdded });
  }
  return NextResponse.json({ office: officeName, activeNonFarJobs: jobs.length, checked, affectedCount: affected.length, affected });
}
