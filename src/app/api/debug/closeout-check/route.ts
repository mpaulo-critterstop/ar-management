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
  const doFix = sp.get('confirm') === '1';
  const jobs = await prisma.dispatchJob.findMany({
    where: { office: officeName, status: 'ACTIVE', hasFAR: false },
    select: { id: true, closedOut: true, customer: { select: { externalId: true, name: true } } }, orderBy: { customer: { externalId: "asc" } },
  });
  const affected: any[] = [];
  for (const job of jobs) {
    const custId = job.customer?.externalId; if (!custId) continue;
    const fs = await frFetch(`${BASE_URL}/form/search?customerID=${custId}&${auth}`);
    const ids = fs?.contractIDs || fs?.formIDs || [];
    if (!ids.length) continue;
    const fg = await frFetch(`${BASE_URL}/form/get?contractIDs=${ids.join(',')}${ids.length===1?','+ids[0]:''}&${auth}`);
    const co = (fg?.forms || fg?.contracts || []).filter((f: any) => parseInt(String(f.formTemplateID)) === CLOSEOUT_FORM_TEMPLATE_ID);
    if (!co.length) continue;
    const latest = co.map((f: any) => new Date(f.dateAdded)).sort((a: Date, b: Date) => b.getTime() - a.getTime())[0];
    const formId = String(co[0].formID || co[0].contractID);
    affected.push({ custId, name: job.customer?.name, formId, dateAdded: latest });
    if (doFix) {
      // cache the form + close the job
      await prisma.closeoutForm.upsert({
        where: { formId }, create: { office: officeName, customerId: custId, formId, formTemplateId: CLOSEOUT_FORM_TEMPLATE_ID, documentState: co[0].documentState || null, dateAdded: new Date(co[0].dateAdded) },
        update: { dateAdded: new Date(co[0].dateAdded) },
      }).catch(() => {});
      await prisma.dispatchJob.update({ where: { id: job.id }, data: { closedOut: true, closedOutDate: latest, status: 'CLOSED', trapsDone: true } }).catch(() => {});
    }
  }
  return NextResponse.json({ office: officeName, activeNonFarJobs: jobs.length, affectedCount: affected.length, fixed: doFix, affected: affected.map(a => ({ ...a, dateAdded: a.dateAdded.toISOString().slice(0,10) })) });
}
