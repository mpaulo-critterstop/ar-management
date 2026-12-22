// Find where SmarterLaunch stores a setting by comparing a proposal before and after a change made in the SL app.
//   1) GET ?token=critterstop2026&uuid=<proposal>&save=1   -> saves a snapshot (read-only on SL)
//   2) change the proposal in SmarterLaunch (e.g. turn on "Allow customer to toggle pricing options",
//      mark one item Recommended and one Required), save it there
//   3) GET ?token=critterstop2026&uuid=<proposal>          -> every field that changed, old -> new
import { NextRequest, NextResponse } from 'next/server';
import { sl, getSetting, setSetting } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function flatten(o: any, prefix = '', out: Record<string, any> = {}) {
  if (typeof o === 'string' && /^[\[{]/.test(o.trim())) { try { o = JSON.parse(o); } catch { /* keep string */ } }
  if (o && typeof o === 'object') {
    const entries = Array.isArray(o) ? o.map((v, i) => [String(i), v] as const) : Object.entries(o);
    if (!entries.length) out[prefix || '(root)'] = Array.isArray(o) ? '[]' : '{}';
    for (const [k, v] of entries) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else out[prefix] = o;
  return out;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const uuid = (sp.get('uuid') || '').match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0];
  if (!uuid) return NextResponse.json({ error: 'pass &uuid=<proposal uuid or SL link>' });
  const d = (await sl('GET', `/proposals/${uuid}`))?.data;
  if (!d) return NextResponse.json({ error: 'proposal not found' });
  // &settings=1: show every settings object on the proposal (where toggles like "Allow customer to toggle pricing options" live)
  if (sp.get('settings') === '1') {
    const parse = (v: any) => { if (typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } } return v; };
    const strip = (o: any) => { const x = { ...(parse(o) || {}) }; delete x.pricing_table; return x; };
    const ptd = parse(d.proposal_template_data) || {};
    return NextResponse.json({
      versionSettings: strip(d.latest_version?.settings),
      templateSettings: strip(ptd.settings),
      reportSettings: d.report_settings,
      metadata: d.metadata,
      versionKeys: Object.keys(d.latest_version || {}),
    });
  }
  const now = flatten(d);
  for (const k of Object.keys(now)) if (/updated_at|created_at|sent_at|_at$/.test(k)) delete now[k];
  const key = `debug_sl_snap_${uuid}`;
  if (sp.get('save') === '1') {
    await setSetting(key, now);
    return NextResponse.json({ saved: true, fields: Object.keys(now).length, next: 'Make the change in SmarterLaunch, save it, then open this link again without &save=1' });
  }
  const before = await getSetting<Record<string, any>>(key);
  if (!before) return NextResponse.json({ error: 'No snapshot yet: open this link with &save=1 first' });
  const changed: any[] = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(now)])) {
    const a = before[k], b = now[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) changed.push({ field: k, before: a === undefined ? '(none)' : a, after: b === undefined ? '(none)' : b });
  }
  // Names for uuids that show up in changed fields
  const names: Record<string, string> = {};
  (function walk(o: any) { if (o && typeof o === 'object') { if (o.uuid && (o.name || o.title)) names[o.uuid] = o.name || o.title; Object.values(o).forEach(walk); } })(d);
  const label = (v: any) => (typeof v === 'string' && names[v] ? `${v} (${names[v]})` : v);
  return NextResponse.json({ changedCount: changed.length, changed: changed.slice(0, 200).map(c => ({ ...c, before: label(c.before), after: label(c.after), fieldNames: c.field.split('.').map((p: string) => names[p] ? `${p}=${names[p]}` : null).filter(Boolean) })) });
}
