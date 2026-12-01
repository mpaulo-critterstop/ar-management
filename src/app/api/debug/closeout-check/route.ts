import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
const BASE_URL = 'https://critterstoppest.fieldroutes.com/api';
const ATX = { key: process.env.FIELDROUTES_KEY_ATX!, token: process.env.FIELDROUTES_TOKEN_ATX! };
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const custId = req.nextUrl.searchParams.get('custId') || '45914';
  const auth = `authenticationKey=${ATX.key}&authenticationToken=${ATX.token}`;
  // get the full form detail for this customer
  const fs = await fetch(`${BASE_URL}/form/search?${auth}&customerIDs=${custId}`).then(r => r.json()).catch(() => null);
  const formIds = (fs?.formIDs || []);
  let forms: any[] = [];
  if (formIds.length) {
    const g = await fetch(`${BASE_URL}/form/get?${auth}&formIDs=${formIds.join(',')}`).then(r => r.json()).catch(() => null);
    forms = (g?.forms || []).map((f: any) => ({ formID: f.formID, templateID: f.templateID, templateName: f.templateName || f.name, dateAdded: f.dateAdded, dateCompleted: f.dateCompleted, description: f.description }));
  }
  // also list ATX form templates to find the "closeout" one
  const ts = await fetch(`${BASE_URL}/form/search?${auth}&includeData=1`).then(r => r.json()).catch(() => null);
  return NextResponse.json({ custId, forms, ignoredParams: fs?.ignoredParams });
}
