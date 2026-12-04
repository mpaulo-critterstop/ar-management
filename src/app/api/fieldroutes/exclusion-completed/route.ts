// FR webhook: an exclusion (553) was COMPLETED → create the Annual Inspection (533) [+ Trap Check 504] now.
// This is the PRIMARY, event-driven path; /api/cron/exclusion-subscriptions remains as a safety-net sweep.
//
// Configure an FR trigger: event = appointment completed (filter to the Exclusion service if FR allows),
// action = webhook POST to:  https://hub.critterstop.com/api/fieldroutes/exclusion-completed
//
// Flow: ack FR immediately → in the background, RE-FETCH the appointment from FR and verify it really is a
// completed 553 (so a misfiring/over-broad trigger can't create anything) → run the shared engine, which reads the
// customer's stored SmarterLaunch estimate (SL only if the record lacks the guarantee; max 2 calls) and creates
// what's owed. Duplicate deliveries are safe: per-customer lock + state + live FR dedup.
//
// GET ?token=critterstop2026                         → recent events + what happened
// GET ?token=critterstop2026&appointmentId=N [&dry=1] → run one appointment now (manual test / replay)
import { NextRequest, NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { prisma } from '@/lib/prisma';
import { FR_OFFICES } from '@/lib/helcimBridge';
import { frFetch } from '@/lib/annualInspection';
import { loadExclCtx, processExclusionCustomer } from '@/lib/exclusionSubscriptions';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const FR_BASE = 'https://critterstoppest.fieldroutes.com/api';
const EXCL_SERVICE = '553';
const LOG_KEY = 'fr_excl_completed_events';
const SL_MAX_PER_EVENT = 2; // one uncached guarantee lookup at most

async function parseBody(req: NextRequest): Promise<any> {
  const ct = req.headers.get('content-type') || '';
  try {
    if (ct.includes('application/json')) return await req.json();
    if (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data')) {
      const fd = await req.formData(); const o: any = {}; fd.forEach((v, k) => { o[k] = v; }); return o;
    }
    const txt = await req.text();
    try { return JSON.parse(txt); } catch { return { _raw: txt }; }
  } catch { return {}; }
}

// Find the appointment in FR (office hint first) and verify it's a completed exclusion.
async function verifyAppointment(appointmentId: string, officeIdHint?: string) {
  const entries = Object.entries(FR_OFFICES).filter(([, c]) => c.key);
  const ordered = officeIdHint
    ? [...entries.filter(([, c]) => String(c.officeId) === String(officeIdHint)), ...entries.filter(([, c]) => String(c.officeId) !== String(officeIdHint))]
    : entries;
  for (const [office, c] of ordered) {
    const auth = `authenticationKey=${c.key}&authenticationToken=${c.token}`;
    const g = await frFetch(`${FR_BASE}/appointment/get?${auth}&appointmentIDs=${appointmentId},${appointmentId}`).then(r => r.json()).catch(() => null);
    const a = (g?.appointments || []).find((x: any) => String(x.appointmentID) === String(appointmentId));
    if (!a) continue;
    const completed = !!a.dateCompleted && a.dateCompleted !== '0000-00-00 00:00:00';
    return { office, appt: a, isExclusion: String(a.type) === EXCL_SERVICE, completed };
  }
  return null;
}

async function handle(appointmentId: string, officeIdHint: string | undefined, dry: boolean) {
  const v = await verifyAppointment(appointmentId, officeIdHint);
  if (!v) return { ignored: `appointment ${appointmentId} not found in any FR office` };
  if (!v.isExclusion) return { ignored: `not an exclusion (type ${v.appt.type})`, office: v.office };
  if (!v.completed) return { ignored: 'exclusion not completed yet', office: v.office, status: v.appt.status };
  const ctx = await loadExclCtx({ dry, slMax: SL_MAX_PER_EVENT });
  const action = await processExclusionCustomer(ctx, v.office, String(v.appt.customerID), v.appt.dateCompleted);
  return { dry, action, smarterLaunchCalls: ctx.slCalls, unresolvedPms: [...ctx.unresolvedPms] };
}

async function logEvent(entry: any) {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: LOG_KEY } });
    const log: any[] = row ? JSON.parse(row.value) : [];
    const i = log.findIndex(e => e.id === entry.id);
    if (i >= 0) log[i] = { ...log[i], ...entry }; else log.unshift(entry);
    const v = JSON.stringify(log.slice(0, 100));
    await prisma.appSetting.upsert({ where: { key: LOG_KEY }, create: { key: LOG_KEY, value: v }, update: { value: v } });
  } catch (e) { console.error('[excl-completed] log write failed:', e); }
}

export async function POST(req: NextRequest) {
  const body = await parseBody(req);
  const q = req.nextUrl.searchParams;
  const appointmentId = String(body?.appointmentID || body?.appointmentId || body?.appointment_id || q.get('appointmentID') || '') || null;
  const customerId = String(body?.customerID || body?.customerId || q.get('customerID') || '') || null;
  const officeId = String(body?.officeID || body?.officeId || q.get('officeID') || '') || undefined;
  const type = String(body?.type || body?.serviceID || body?.serviceType || '');
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const entry: any = { id, receivedAt: new Date().toISOString(), appointmentId, customerId, officeId, type, body };

  // Cheap short-circuit: if FR told us the service type and it isn't an exclusion, ignore without any FR call.
  if (type && type !== EXCL_SERVICE && /^\d+$/.test(type)) {
    entry.result = { ignored: `not an exclusion (type ${type})` };
    await logEvent(entry);
    return NextResponse.json({ ok: true, ignored: true });
  }
  if (!appointmentId) {
    entry.result = { ignored: 'no appointmentID in payload' };
    await logEvent(entry);
    return NextResponse.json({ ok: true, ignored: true, reason: 'no appointmentID' });
  }

  await logEvent(entry);
  waitUntil((async () => {
    try { entry.result = await handle(appointmentId, officeId, false); }
    catch (e: any) { entry.result = { error: String(e?.message || e).slice(0, 300) }; }
    entry.processedAt = new Date().toISOString();
    await logEvent(entry);
  })());
  return NextResponse.json({ ok: true, received: true, appointmentId });
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  let appt = sp.get('appointmentId');
  const cust = sp.get('customerId');
  if (!appt && cust) {
    // Convenience for testing: find the customer's most recently completed exclusion.
    for (const [, c] of Object.entries(FR_OFFICES)) {
      if (!c.key) continue;
      const auth = `authenticationKey=${c.key}&authenticationToken=${c.token}`;
      const s = await frFetch(`${FR_BASE}/appointment/search?${auth}&officeIDs=${c.officeId}&customerIDs=${cust}&serviceIDs=${EXCL_SERVICE}`).then(r => r.json()).catch(() => null);
      const ids: any[] = s?.appointmentIDs || [];
      if (!ids.length) continue;
      const g = await frFetch(`${FR_BASE}/appointment/get?${auth}&appointmentIDs=${ids.join(',')}${ids.length === 1 ? ',' + ids[0] : ''}`).then(r => r.json()).catch(() => null);
      const done = (g?.appointments || [])
        .filter((a: any) => String(a.type) === EXCL_SERVICE && a.dateCompleted && a.dateCompleted !== '0000-00-00 00:00:00')
        .sort((a: any, b: any) => String(b.dateCompleted).localeCompare(String(a.dateCompleted)));
      if (done[0]) { appt = String(done[0].appointmentID); break; }
    }
    if (!appt) return NextResponse.json({ error: `no completed exclusion found for customer ${cust}` }, { status: 404 });
  }
  if (appt) {
    // Manual test / replay of one appointment (dry=1 makes no FR writes).
    return NextResponse.json(await handle(appt, sp.get('officeID') || undefined, sp.get('dry') === '1'));
  }
  const row = await prisma.appSetting.findUnique({ where: { key: LOG_KEY } });
  const log: any[] = row ? JSON.parse(row.value) : [];
  const full = sp.get('full') === '1';
  return NextResponse.json({
    count: log.length,
    events: log.slice(0, full ? 100 : 25).map(e => full ? e : ({
      receivedAt: e.receivedAt, appointmentId: e.appointmentId, customerId: e.customerId,
      result: e.result?.ignored ? `ignored: ${e.result.ignored}`
        : e.result?.error ? `error: ${e.result.error}`
        : e.result?.action ? (e.result.action.annualInspection?.status || e.result.action.skipped || e.result.action.error || 'processed')
        : 'pending',
    })),
  });
}
