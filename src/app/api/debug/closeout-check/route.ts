import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { CLOSEOUT_FORM_TEMPLATE_ID } from '@/lib/closeout';
export const dynamic = 'force-dynamic';
const BASE_URL = 'https://critterstoppest.fieldroutes.com/api';
const ATX = { key: process.env.FIELDROUTES_KEY_ATX!, token: process.env.FIELDROUTES_TOKEN_ATX! };
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const custId = req.nextUrl.searchParams.get('custId') || '45914';
  const auth = `authenticationKey=${ATX.key}&authenticationToken=${ATX.token}`;
  // 1) is there a closeout form in FR for this customer?
  const fs = await fetch(`${BASE_URL}/form/search?${auth}&customerIDs=${custId}`).then(r => r.json()).catch(() => null);
  const formIds = (fs?.formIDs || []).slice(0, 30);
  let forms: any[] = [];
  if (formIds.length) {
    const g = await fetch(`${BASE_URL}/form/get?${auth}&formIDs=${formIds.join(',')}`).then(r => r.json()).catch(() => null);
    forms = (g?.forms || []).map((f: any) => ({ formID: f.formID, templateID: f.templateID, dateAdded: f.dateAdded, dateCompleted: f.dateCompleted }));
  }
  const template86 = forms.filter((f: any) => String(f.templateID) === String(CLOSEOUT_FORM_TEMPLATE_ID));
  // 2) is it in the Hub's closeout_forms cache?
  const cached = await prisma.closeoutForm.findMany({ where: { customerId: custId } }).catch(() => []);
  // 3) is the dispatch job still active?
  const job = await prisma.dispatchJob.findMany({ where: { customer: { externalId: custId } }, select: { id: true, status: true, closedOut: true, office: true } }).catch(() => []);
  return NextResponse.json({
    custId, closeoutTemplateID: CLOSEOUT_FORM_TEMPLATE_ID,
    frForms_template86: template86, allFormCount: forms.length,
    inHubCache: cached, dispatchJobs: job,
  });
}
