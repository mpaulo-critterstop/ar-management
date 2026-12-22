// Estimate Builder: the proposal tags PMs pick (home stories, roof difficulty), mapped to SmarterLaunch tag uuids.
//   GET [?refresh=1] -> { groups: [{ key, label, options: [{ name, uuid|null }] }], missing, tried }
//   POST { name, uuid } (Admin/Manager) -> set a tag's SL uuid by hand
import { NextRequest, NextResponse } from 'next/server';
import { guardModule } from '@/lib/guard';
import { slTagMap, EB_TAG_GROUPS, tagKeyOf, getSetting, setSetting } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function build(force = false) {
  const { map, tried } = await slTagMap(force);
  const groups = EB_TAG_GROUPS.map(g => ({ key: g.key, label: g.label, options: g.names.map(name => ({ name, uuid: map[tagKeyOf(name)] || null })) }));
  const missing = groups.flatMap(g => g.options.filter(o => !o.uuid).map(o => o.name));
  return { groups, missing, tried };
}

export async function GET(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  try { return NextResponse.json(await build(req.nextUrl.searchParams.get('refresh') === '1')); }
  catch (e: any) { return NextResponse.json({ groups: [], missing: [], error: String(e?.message || e) }); }
}

export async function POST(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  if (!['Admin', 'Manager'].includes(String(gate.user.role))) return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const uuid = String(b.uuid || '').match(/[0-9a-f-]{36}/i)?.[0];
  if (!uuid || !b.name) return NextResponse.json({ error: 'name and uuid required' }, { status: 400 });
  const manual = (await getSetting<Record<string, string>>('eb_sl_tags_manual')) || {};
  manual[tagKeyOf(String(b.name))] = uuid;
  await setSetting('eb_sl_tags_manual', manual);
  return NextResponse.json(await build());
}
