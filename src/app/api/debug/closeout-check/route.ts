import { NextRequest, NextResponse } from 'next/server';
import { CLOSEOUT_FORM_TEMPLATE_ID } from '@/lib/closeout';
import { prisma } from '@/lib/prisma';
export const dynamic = 'force-dynamic';
const BASE_URL = 'https://critterstoppest.fieldroutes.com/api';
const ATX = { key: process.env.FIELDROUTES_KEY_ATX!, token: process.env.FIELDROUTES_TOKEN_ATX! };
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const custId = req.nextUrl.searchParams.get('custId') || '45914';
  const auth = `authenticationKey=${ATX.key}&authenticationToken=${ATX.token}`;
  // use the SAME param as the sync: customerID singular
  const fs = await fetch(`${BASE_URL}/form/search?customerID=${custId}&${auth}`).then(r => r.json()).catch(() => null);
  const ids = fs?.contractIDs || fs?.formIDs || [];
  let forms: any[] = [];
  if (ids.length) {
    const idParam = ids.length === 1 ? `${ids[0]},${ids[0]}` : ids.join(',');
    const fg = await fetch(`${BASE_URL}/form/get?contractIDs=${idParam}&${auth}`).then(r => r.json()).catch(() => null);
    forms = (fg?.forms || fg?.contracts || []).map((f: any) => ({ formID: f.formID || f.contractID, formTemplateID: f.formTemplateID, templateID: f.templateID, dateAdded: f.dateAdded, documentState: f.documentState }));
  }
  const closeouts = forms.filter((f: any) => parseInt(String(f.formTemplateID)) === CLOSEOUT_FORM_TEMPLATE_ID);
  const cached = await prisma.closeoutForm.findMany({ where: { customerId: custId } }).catch(() => []);
  return NextResponse.json({
    custId, usedParam: 'customerID (singular)', ignoredParams: fs?.ignoredParams,
    CLOSEOUT_FORM_TEMPLATE_ID,
    formCount: forms.length, allForms: forms, closeoutForms: closeouts,
    inHubCache: cached,
  });
}
