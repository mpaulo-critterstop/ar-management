import { NextRequest, NextResponse } from 'next/server';
import { CLOSEOUT_FORM_TEMPLATE_ID } from '@/lib/closeout';
import { prisma } from '@/lib/prisma';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const BASE_URL = 'https://critterstoppest.fieldroutes.com/api';
const OFFICES: Record<string, any> = {
  DFW: { key: process.env.FIELDROUTES_KEY_DFW, token: process.env.FIELDROUTES_TOKEN_DFW, officeId: 1 },
  ATX: { key: process.env.FIELDROUTES_KEY_ATX, token: process.env.FIELDROUTES_TOKEN_ATX, officeId: 5 },
  OKC: { key: process.env.FIELDROUTES_KEY_OKC, token: process.env.FIELDROUTES_TOKEN_OKC, officeId: 3 },
  CStat: { key: process.env.FIELDROUTES_KEY_CSTAT, token: process.env.FIELDROUTES_TOKEN_CSTAT, officeId: 4 },
};
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const custId = sp.get('custId') || '45914';
  const officeName = sp.get('office') || 'ATX';
  const cfg = OFFICES[officeName];
  const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
  // fetch this customer's template-86 form + upsert into cache
  const fs = await fetch(`${BASE_URL}/form/search?customerID=${custId}&${auth}`).then(r => r.json()).catch(() => null);
  const ids = fs?.contractIDs || fs?.formIDs || [];
  let upserted = 0, found: any = null;
  if (ids.length) {
    const idParam = ids.length === 1 ? `${ids[0]},${ids[0]}` : ids.join(',');
    const fg = await fetch(`${BASE_URL}/form/get?contractIDs=${idParam}&${auth}`).then(r => r.json()).catch(() => null);
    const forms = (fg?.forms || fg?.contracts || []).filter((f: any) => parseInt(String(f.formTemplateID)) === CLOSEOUT_FORM_TEMPLATE_ID);
    for (const f of forms) {
      const dateAdded = new Date(f.dateAdded);
      if (isNaN(dateAdded.getTime())) continue;
      found = { formID: f.formID || f.contractID, dateAdded };
      if (sp.get('confirm') === '1') {
        await prisma.closeoutForm.upsert({
          where: { formId: String(f.formID || f.contractID) },
          create: { office: officeName, customerId: custId, formId: String(f.formID || f.contractID), formTemplateId: CLOSEOUT_FORM_TEMPLATE_ID, documentState: f.documentState || null, dateAdded },
          update: { documentState: f.documentState || null, dateAdded },
        });
        upserted++;
      }
    }
  }
  return NextResponse.json({ custId, office: officeName, foundCloseoutForm: found, upserted, note: sp.get('confirm') === '1' ? 'cached' : 'add &confirm=1 to cache it' });
}
