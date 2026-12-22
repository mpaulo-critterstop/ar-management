// Estimate Builder: SmarterLaunch users for the "Prepared by" picker.
//   GET -> { users: [{name, uuid}] }
//   POST { name, uuid } (Admin/Manager) -> add a user by hand
import { NextRequest, NextResponse } from 'next/server';
import { guardModule } from '@/lib/guard';
import { knownSlUsers, getSetting, setSetting } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET() {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  try { return NextResponse.json({ users: await knownSlUsers() }); }
  catch (e: any) { return NextResponse.json({ users: [], error: String(e?.message || e) }); }
}

export async function POST(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  if (!['Admin', 'Manager'].includes(String(gate.user.role))) return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const uuid = String(b.uuid || '').match(/[0-9a-f-]{36}/i)?.[0];
  const name = String(b.name || '').trim().toLowerCase();
  if (!uuid || !name) return NextResponse.json({ error: 'name and uuid required' }, { status: 400 });
  const manual = (await getSetting<Record<string, string>>('eb_sl_users_manual')) || {};
  manual[name] = uuid;
  await setSetting('eb_sl_users_manual', manual);
  return NextResponse.json({ users: await knownSlUsers() });
}
