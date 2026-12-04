import { NextRequest, NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { prisma } from '@/lib/prisma';
import { FR_OFFICES } from '@/lib/helcimBridge';
import { frFetch } from '@/lib/annualInspection';
import { loadExclCtx, processExclusionCustomer } from '@/lib/exclusionSubscriptions';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const FR_BASE = 'https://critterstoppest.fieldroutes.com/api';
const EXCL_SERVICE = '553';
const LAST_RUN_KEY = 'excl_sub_last_run';  // compact summary of the last non-dry run (for background/cron runs)
const TIME_BUDGET_MS = 240_000;             // stop cleanly before the 300s function cap; the rest is picked up next run

// SAFETY-NET SWEEP. The primary path is the FR "exclusion completed" webhook (/api/fieldroutes/exclusion-completed);
// this sweep finds completed exclusions (553) in a lookback window and runs the same shared engine, catching
// anything a webhook missed. Both share a per-customer lock, so they can never double-create.
//   ?token=critterstop2026 &dry=1 (no FR writes) &days=N (lookback, max 30) &limit=N (max NEW subs per run, default 25)
//   &slMax=N (max SmarterLaunch requests per run, default 10 — SL has a 250/day limit; lookups are cached)
//   &bg=1 (respond immediately and run in the background — cron-job.org's request timeout is shorter than a run;
//          the summary is saved, view it with &lastRun=1)
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const authed = sp.get('token') === 'critterstop2026' || (!!process.env.CRON_SECRET && bearer === process.env.CRON_SECRET);
  if (!authed) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  if (sp.get('lastRun') === '1') {
    const r = await prisma.appSetting.findUnique({ where: { key: LAST_RUN_KEY } });
    return NextResponse.json(r ? JSON.parse(r.value) : { note: 'no run recorded yet' });
  }
  if (sp.get('bg') === '1') {
    waitUntil(run(sp).catch(async (e: any) => {
      console.error('[exclusion-subscriptions] background run failed:', e);
      const v = JSON.stringify({ at: new Date().toISOString(), failed: String(e?.message || e).slice(0, 500) });
      await prisma.appSetting.upsert({ where: { key: LAST_RUN_KEY }, create: { key: LAST_RUN_KEY, value: v }, update: { value: v } }).catch(() => {});
    }));
    return NextResponse.json({ accepted: true, running: 'background', check: 'same URL with &lastRun=1 (instead of &bg=1) shows the result' }, { status: 202 });
  }
  return NextResponse.json(await run(sp));
}

async function run(sp: URLSearchParams) {
  const dry = sp.get('dry') === '1';
  const days = Math.min(parseInt(sp.get('days') || '2', 10) || 2, 30);
  const limit = Math.max(1, Math.min(parseInt(sp.get('limit') || '25', 10) || 25, 100));
  const slMax = Math.max(0, Math.min(parseInt(sp.get('slMax') || '10', 10) || 0, 200));
  const started = Date.now();
  const now = new Date();
  const from = new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
  const to = now.toISOString().slice(0, 10);

  const ctx = await loadExclCtx({ dry, slMax });
  const actions: any[] = [];
  const seen = new Set<string>();
  let rawCount = 0, windowCount = 0;
  let stoppedEarly: string | null = null;

  officeLoop:
  for (const [office, c] of Object.entries(FR_OFFICES)) {
    if (!c.key) continue;
    const auth = `authenticationKey=${c.key}&authenticationToken=${c.token}`;
    const asRes = await frFetch(`${FR_BASE}/appointment/search?${auth}&officeIDs=${c.officeId}&serviceIDs=${EXCL_SERVICE}&dateCompleted=${encodeURIComponent(JSON.stringify({ operator: 'BETWEEN', value: [`${from} 00:00:00`, `${to} 23:59:59`] }))}`).then(r => r.json()).catch(() => null);
    const aids = (asRes?.appointmentIDs || []).slice(0, 200);
    if (!aids.length) continue;
    const ag = await frFetch(`${FR_BASE}/appointment/get?${auth}&appointmentIDs=${aids.join(',')}${aids.length === 1 ? ',' + aids[0] : ''}`).then(r => r.json()).catch(() => null);
    // FR often ignores the dateCompleted search filter, returning ALL completed exclusions — so filter the
    // window client-side on dateCompleted.
    const fromMs = new Date(`${from}T00:00:00Z`).getTime(), toMs = new Date(`${to}T23:59:59Z`).getTime();
    const appts = (ag?.appointments || []).filter((a: any) => {
      if (String(a.type) !== EXCL_SERVICE) return false; // the real service is the appointment's 'type' field
      if (!a.dateCompleted || a.dateCompleted === '0000-00-00 00:00:00') return false;
      const t = new Date(String(a.dateCompleted).replace(' ', 'T') + 'Z').getTime();
      return t >= fromMs && t <= toMs;
    });
    rawCount += (ag?.appointments || []).length; windowCount += appts.length;

    for (const a of appts) {
      if (Date.now() - started > TIME_BUDGET_MS) { stoppedEarly = 'time budget reached — remaining customers will be picked up next run'; break officeLoop; }
      if (!dry && ctx.createdAI + ctx.createdTrap >= limit) { stoppedEarly = `create limit (${limit}) reached — run again to continue`; break officeLoop; }
      const customerId = String(a.customerID);
      if (seen.has(customerId)) continue; // one per customer per run
      seen.add(customerId);
      actions.push(await processExclusionCustomer(ctx, office, customerId, a.dateCompleted));
    }
  }

  const summary = {
    at: new Date().toISOString(),
    dry, window: `${from} to ${to}`, limit,
    createdAI: ctx.createdAI, createdTrap: ctx.createdTrap, wouldCreateAI: ctx.wouldAI, wouldCreateTrap: ctx.wouldTrap, errors: ctx.errors,
    unresolvedPms: [...ctx.unresolvedPms], stoppedEarly,
    smarterLaunch: { calls: ctx.slCalls, max: slMax, deferredCustomers: ctx.slDeferred, stoppedOnError: ctx.slTripped },
    rawApptsFromFR: rawCount, passedWindowFilter: windowCount, completedExclusions: actions.length,
    seconds: Math.round((Date.now() - started) / 1000),
  };
  // Keep a compact record of the last real run — in background mode nobody sees the response body.
  if (!dry) {
    const notable = actions.filter((a: any) =>
      a.error || /CREATED|FAILED|not found in FR/.test(`${a.annualInspection?.status || ''} ${a.trapCheck?.status || ''}`));
    const v = JSON.stringify({ ...summary, notable });
    await prisma.appSetting.upsert({ where: { key: LAST_RUN_KEY }, create: { key: LAST_RUN_KEY, value: v }, update: { value: v } }).catch(() => {});
  }
  return { ...summary, actions };
}
