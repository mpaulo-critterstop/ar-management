// Estimate Builder: find the SmarterLaunch customer for a FieldRoutes customer.
//   GET ?fr=<FR customer id>&name=<name>&address=<street>
//   POST { fr, customerUuid, addressUuid?, locationUuid? }  (Admin/Manager) -> set the match by hand
import { NextRequest, NextResponse } from 'next/server';
import { guardModule } from '@/lib/guard';
import { findSlCustomer, setSetting, SlError } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const sp = req.nextUrl.searchParams;
  const fr = sp.get('fr') || '';
  if (!/^\d+$/.test(fr)) return NextResponse.json({ error: 'fr required' }, { status: 400 });
  try {
    const r = await findSlCustomer(fr, sp.get('name') || '', sp.get('address') || undefined);
    return NextResponse.json(r);
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: e instanceof SlError ? 502 : 500 });
  }
}

export async function POST(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const b = await req.json().catch(() => ({}));
  const uuid = String(b.customerUuid || '').match(/[0-9a-f-]{36}/i)?.[0];
  if (!/^\d+$/.test(String(b.fr || '')) || !uuid) return NextResponse.json({ error: 'fr and customerUuid required' }, { status: 400 });
  const match = { customerUuid: uuid, addressUuid: b.addressUuid || null, locationUuid: b.locationUuid || null, name: b.name || '', how: 'set by hand' };
  await setSetting(`eb_slcust_${b.fr}`, match);
  return NextResponse.json({ match });
}
