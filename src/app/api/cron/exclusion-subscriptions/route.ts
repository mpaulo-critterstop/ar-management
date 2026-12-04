import { NextRequest, NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { prisma } from '@/lib/prisma';
import { FR_OFFICES } from '@/lib/helcimBridge';
import {
  resolveGuarantee, createAnnualInspection, createTrapCheck, customerHasService, pmNameToFrId,
  ANNUAL_INSPECTION_SERVICE, TRAP_CHECK_SERVICE, fetchGuaranteeFromSL, frFetch,
} from '@/lib/annualInspection';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const FR_BASE = 'https://critterstoppest.fieldroutes.com/api';
const EXCL_SERVICE = '553';
const STATE_KEY = 'excl_sub_created_state'; // JSON map: `${customerId}` -> { ai: subId|'existing', trap: subId|'existing', at }
const PM_OVERRIDE_KEY = 'excl_pm_fr_ids';   // JSON: { "PM Name": { "DFW": "<FR employeeID>" } } for names FR can't match
const LAST_RUN_KEY = 'excl_sub_last_run';  // compact summary of the last non-dry run (for background/cron runs)
const TIME_BUDGET_MS = 240_000;            // stop cleanly before the 300s function cap; the rest is picked up next run

// Daily: find exclusions (553) completed in the lookback window, and for each, create the Annual Inspection (533)
// subscription (and Trap Check 504 if trapping was in the proposal) — guarantee tier + PM come from the stored
// SmarterLaunch estimate record (live SL fallback for older records).
//   ?token=critterstop2026 &dry=1 (no FR writes) &days=N (lookback, max 30) &limit=N (max NEW subs per run, default 25)
//   &slMax=N (max SmarterLaunch requests per run, default 10 — SL has a tight daily limit; lookups are cached)
// Safety: idempotent via state + live FR checks; FR errors FAIL CLOSED (customer skipped, retried next run) so a
// rate-limit can never cause a duplicate; never creates a sub without soldBy when the PM is known but unresolved.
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
  // SmarterLaunch has a tight DAILY limit shared with the proposal estimator — cap SL REQUESTS per run
  // (each uncached guarantee lookup costs up to 2). Results are cached on the estimate record forever.
  const slMax = Math.max(0, Math.min(parseInt(sp.get('slMax') || '10', 10) || 0, 200));
  let slCalls = 0, slDeferred = 0;
  let slTripped: string | null = null; // first SL error stops all SL calls for the rest of the run
  const started = Date.now();

  const now = new Date();
  const from = new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
  const to = now.toISOString().slice(0, 10);

  // load state + stored estimates + PM overrides
  const stateRow = await prisma.appSetting.findUnique({ where: { key: STATE_KEY } });
  const state: Record<string, any> = stateRow ? JSON.parse(stateRow.value) : {};
  const estRows = await prisma.appSetting.findMany({ where: { key: { startsWith: 'excl_estimate:' } } });
  const estByFr: Record<string, any> = {};
  const estKeyByFr: Record<string, string> = {};
  for (const r of estRows) { try { const rec = JSON.parse(r.value); if (rec.frCustomerId) { estByFr[String(rec.frCustomerId)] = rec; estKeyByFr[String(rec.frCustomerId)] = r.key; } } catch {} }
  // Built-in PM -> FR employee overrides for names SmarterLaunch and FR spell differently; the
  // app_setting map (if any) is merged on top and wins.
  let overrides: Record<string, Record<string, string>> = {
    'Ging-Han Bien': { DFW: '10818' }, // FR has him as "Han Bien"
  };
  try { const o = await prisma.appSetting.findUnique({ where: { key: PM_OVERRIDE_KEY } }); if (o?.value) overrides = { ...overrides, ...JSON.parse(o.value) }; } catch {}

  const actions: any[] = [];
  const seen = new Set<string>();
  const unresolvedPms = new Set<string>();
  let rawCount = 0, windowCount = 0;
  let createdAI = 0, createdTrap = 0, wouldAI = 0, wouldTrap = 0, errors = 0;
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
      if (!dry && createdAI + createdTrap >= limit) { stoppedEarly = `create limit (${limit}) reached — run again to continue`; break officeLoop; }

      const customerId = String(a.customerID);
      if (seen.has(customerId)) continue; // one per customer per run
      seen.add(customerId);
      const exclusionDate = a.dateCompleted;
      const est = estByFr[customerId];

      // Need the estimate record (has guarantee + PM + trapping). No record -> flag, skip (can't know guarantee).
      if (!est?.estimate) {
        actions.push({ office, customerId, exclusionDate, skipped: 'no estimate record (guarantee unknown)' });
        continue;
      }
      const hasTrapping = est.estimate.hasTrapping === true;
      const st = state[customerId] || {};
      if (!dry) state[customerId] = st; // by reference — anything created below is kept even if a later step errors

      // Already fully handled → no SL/FR calls needed.
      if (st.ai && (!hasTrapping || st.trap)) {
        actions.push({ office, customerId, exclusionDate, skipped: 'already handled (state)', annualInspection: st.ai, trapCheck: st.trap || null });
        continue;
      }

      try {
        let selected: string[] = est.estimate.selectedGroups?.filter((g: string) => /guarantee|warranty|lifetime/i.test(g)) || [];
        let pmName: string | null = est.pm || null;
        // Fallback: older stored estimates predate guarantee capture. Use the CACHED SL lookup if we've done it
        // before; otherwise fetch live from SL — budgeted, circuit-broken, and cached so it's a one-time cost.
        if (!st.ai && selected.length === 0) {
          if (est.slCheckedAt) {
            selected = est.slGuarantees || [];
            if (!pmName) pmName = est.slPm || null;
          } else if (est.customerUuid) {
            if (slTripped || slCalls + 2 > slMax) {
              slDeferred++;
              actions.push({ office, customerId, exclusionDate, skipped: slTripped
                ? `SmarterLaunch unavailable (${slTripped}) — will retry next run`
                : `SmarterLaunch budget for this run used (slMax=${slMax}) — will retry next run` });
              continue;
            }
            let live: { guarantees: string[]; pm: string | null } | null;
            try {
              live = await fetchGuaranteeFromSL(est.customerUuid, () => { slCalls++; });
            } catch (e: any) {
              slTripped = String(e?.message || e).slice(0, 120);
              slDeferred++;
              actions.push({ office, customerId, exclusionDate, skipped: `SmarterLaunch lookup failed (${slTripped}) — will retry next run` });
              continue;
            }
            // Cache permanently on the estimate record (also in dry runs — it's a read cache, not an FR write)
            // so this customer never costs SL calls again.
            est.slGuarantees = live?.guarantees || [];
            est.slPm = live?.pm || null;
            est.slCheckedAt = new Date().toISOString();
            const k = estKeyByFr[customerId];
            if (k) await prisma.appSetting.update({ where: { key: k }, data: { value: JSON.stringify(est) } });
            selected = est.slGuarantees;
            if (!pmName) pmName = est.slPm;
          }
        }
        const resolved = resolveGuarantee(selected);

        // Resolve soldBy once (throws on FR error → whole customer retried next run).
        let soldBy: string | null = null, pmUnresolved = false;
        const mayCreate = (!st.ai && !!resolved) || (hasTrapping && !st.trap);
        if (mayCreate && pmName) {
          soldBy = await pmNameToFrId(office, pmName, overrides);
          if (!soldBy) { pmUnresolved = true; unresolvedPms.add(`${pmName} (${office})`); }
        }
        const pmSkip = `skipped — PM "${pmName}" not found in FR employees (add to ${PM_OVERRIDE_KEY}); will retry`;

        // ----- Annual Inspection (533) -----
        let aiResult: any = null;
        if (st.ai) {
          aiResult = { status: 'already created (state)', subscriptionID: st.ai };
        } else if (!resolved) {
          aiResult = { status: 'skipped — no qualifying guarantee (12mo/none/unknown)', selected };
        } else if (await customerHasService(office, customerId, ANNUAL_INSPECTION_SERVICE)) {
          aiResult = { status: 'skipped — already has 533', guarantee: resolved.name };
          st.ai = 'existing';
        } else if (pmUnresolved) {
          aiResult = { status: pmSkip, guarantee: resolved.name };
        } else if (dry) {
          wouldAI++;
          aiResult = { status: 'WOULD CREATE 533', guarantee: resolved.name, months: resolved.term.months, noExpiration: resolved.term.noExpiration, soldBy, pmName };
        } else {
          const res = await createAnnualInspection(office, { customerId, exclusionDate, term: resolved.term, soldBy });
          if (res.ok) { createdAI++; st.ai = res.subscriptionID; }
          aiResult = {
            status: !res.ok ? 'FAILED 533' : res.updated ? 'CREATED 533' : 'CREATED 533 — FOLLOW-UP UPDATE FAILED (check nextService/expiration/soldBy in FR)',
            subscriptionID: res.subscriptionID, guarantee: resolved.name, soldBy, pmName, detail: res.detail,
          };
        }

        // ----- Trap Check (504) — only if trapping in proposal -----
        let trapResult: any = null;
        if (hasTrapping) {
          if (st.trap) {
            trapResult = { status: 'already created (state)', subscriptionID: st.trap };
          } else if (await customerHasService(office, customerId, TRAP_CHECK_SERVICE)) {
            trapResult = { status: 'skipped — already has 504' };
            st.trap = 'existing';
          } else if (pmUnresolved) {
            trapResult = { status: pmSkip };
          } else if (dry) {
            wouldTrap++;
            trapResult = { status: 'WOULD CREATE 504', soldBy };
          } else {
            const res = await createTrapCheck(office, { customerId, soldBy });
            if (res.ok) { createdTrap++; st.trap = res.subscriptionID; }
            trapResult = {
              status: !res.ok ? 'FAILED 504' : res.updated ? 'CREATED 504' : 'CREATED 504 — FOLLOW-UP UPDATE FAILED (check soldBy in FR)',
              subscriptionID: res.subscriptionID, detail: res.detail,
            };
          }
        }

        if (!dry) st.at = new Date().toISOString();
        actions.push({ office, customerId, exclusionDate, guarantee: resolved?.name || null, hasTrapping, annualInspection: aiResult, trapCheck: trapResult });
      } catch (e: any) {
        // FAIL CLOSED: an FR/SL error means we couldn't verify — skip this customer, it's retried next run.
        errors++;
        actions.push({ office, customerId, exclusionDate, error: `skipped — lookup failed, will retry next run: ${String(e?.message || e).slice(0, 200)}` });
      }
    }
  }

  if (!dry) await prisma.appSetting.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value: JSON.stringify(state) }, update: { value: JSON.stringify(state) } });

  const summary = {
    at: new Date().toISOString(),
    dry, window: `${from} to ${to}`, limit,
    createdAI, createdTrap, wouldCreateAI: wouldAI, wouldCreateTrap: wouldTrap, errors,
    unresolvedPms: [...unresolvedPms], stoppedEarly,
    smarterLaunch: { calls: slCalls, max: slMax, deferredCustomers: slDeferred, stoppedOnError: slTripped },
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
