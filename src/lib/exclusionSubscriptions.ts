// Shared engine: given ONE completed exclusion (553), create the Annual Inspection (533) — and the Trap Check
// (504) if trapping was sold — from the customer's stored SmarterLaunch estimate record.
// Used by BOTH the FR "exclusion completed" webhook (event-driven, primary) and the cron sweep (safety net).
//
// Safety:
//  - Per-customer LOCK (atomic app_setting create) so duplicate webhook deliveries / webhook-vs-cron overlap can
//    never create two subs for the same customer.
//  - Per-customer STATE rows (excl_sub_state:<id>), re-read fresh inside the lock.
//  - FR lookups FAIL CLOSED (error → skip, retried later); live FR dedup before any create.
//  - SmarterLaunch only when the stored record lacks the guarantee; budgeted, circuit-broken, cached forever.
//  - Never creates a sub without soldBy when the PM is known but can't be resolved.
import { prisma } from '@/lib/prisma';
import {
  resolveGuarantee, createAnnualInspection, createTrapCheck, customerHasService, pmNameToFrId,
  ANNUAL_INSPECTION_SERVICE, TRAP_CHECK_SERVICE, fetchGuaranteeFromSL,
} from '@/lib/annualInspection';

export const LEGACY_STATE_KEY = 'excl_sub_created_state'; // old single-blob state (read-only now)
const STATE_PREFIX = 'excl_sub_state:';
const LOCK_PREFIX = 'excl_sub_lock:';
const LOCK_STALE_MS = 10 * 60_000;
export const PM_OVERRIDE_KEY = 'excl_pm_fr_ids';
// Built-in PM -> FR employee overrides for names SmarterLaunch and FR spell differently (app_setting merges on top).
const DEFAULT_PM_OVERRIDES: Record<string, Record<string, string>> = {
  'Ging-Han Bien': { DFW: '10818' }, // FR has him as "Han Bien"
};

export type ExclCtx = {
  dry: boolean;
  slMax: number; slCalls: number; slDeferred: number; slTripped: string | null;
  legacyState: Record<string, any>;
  estByFr: Record<string, any>; estKeyByFr: Record<string, string>;
  overrides: Record<string, Record<string, string>>;
  createdAI: number; createdTrap: number; wouldAI: number; wouldTrap: number; errors: number;
  unresolvedPms: Set<string>;
};

export async function loadExclCtx(opts: { dry: boolean; slMax: number }): Promise<ExclCtx> {
  const legacyRow = await prisma.appSetting.findUnique({ where: { key: LEGACY_STATE_KEY } });
  const legacyState: Record<string, any> = legacyRow ? JSON.parse(legacyRow.value) : {};
  const estRows = await prisma.appSetting.findMany({ where: { key: { startsWith: 'excl_estimate:' } } });
  const estByFr: Record<string, any> = {}, estKeyByFr: Record<string, string> = {};
  for (const r of estRows) {
    try { const rec = JSON.parse(r.value); if (rec.frCustomerId) { estByFr[String(rec.frCustomerId)] = rec; estKeyByFr[String(rec.frCustomerId)] = r.key; } } catch {}
  }
  let overrides = { ...DEFAULT_PM_OVERRIDES };
  try { const o = await prisma.appSetting.findUnique({ where: { key: PM_OVERRIDE_KEY } }); if (o?.value) overrides = { ...overrides, ...JSON.parse(o.value) }; } catch {}
  return {
    dry: opts.dry, slMax: opts.slMax, slCalls: 0, slDeferred: 0, slTripped: null,
    legacyState, estByFr, estKeyByFr, overrides,
    createdAI: 0, createdTrap: 0, wouldAI: 0, wouldTrap: 0, errors: 0, unresolvedPms: new Set(),
  };
}

async function readState(ctx: ExclCtx, customerId: string): Promise<any> {
  const row = await prisma.appSetting.findUnique({ where: { key: STATE_PREFIX + customerId } });
  if (row) { try { return JSON.parse(row.value); } catch {} }
  return { ...(ctx.legacyState[customerId] || {}) };
}
async function saveState(customerId: string, st: any) {
  const v = JSON.stringify(st);
  await prisma.appSetting.upsert({ where: { key: STATE_PREFIX + customerId }, create: { key: STATE_PREFIX + customerId, value: v }, update: { value: v } });
}

// Atomic per-customer lock. Returns null if another run holds it (fresh); takes over a stale (crashed) lock.
async function withCustomerLock<T>(customerId: string, fn: () => Promise<T>): Promise<T | null> {
  const key = LOCK_PREFIX + customerId;
  const now = Date.now();
  try {
    await prisma.appSetting.create({ data: { key, value: String(now) } });
  } catch {
    const row = await prisma.appSetting.findUnique({ where: { key } });
    if (!row) return null;
    if (now - Number(row.value || 0) < LOCK_STALE_MS) return null;
    const took = await prisma.appSetting.updateMany({ where: { key, value: row.value }, data: { value: String(now) } });
    if (took.count === 0) return null;
  }
  try { return await fn(); } finally { await prisma.appSetting.delete({ where: { key } }).catch(() => {}); }
}

export async function processExclusionCustomer(ctx: ExclCtx, office: string, customerId: string, exclusionDate: string): Promise<any> {
  const base = { office, customerId, exclusionDate };
  const est = ctx.estByFr[customerId];
  if (!est?.estimate) return { ...base, skipped: 'no estimate record (guarantee unknown)' };
  if (ctx.dry) return inner();
  const r = await withCustomerLock(customerId, inner);
  return r ?? { ...base, skipped: 'being processed by another run right now — skipped' };

  async function inner(): Promise<any> {
    const hasTrapping = est.estimate.hasTrapping === true;
    const st = await readState(ctx, customerId); // fresh read inside the lock
    if (st.ai && (!hasTrapping || st.trap)) {
      return { ...base, skipped: 'already handled (state)', annualInspection: st.ai, trapCheck: st.trap || null };
    }
    try {
      let selected: string[] = est.estimate.selectedGroups?.filter((g: string) => /guarantee|warranty|lifetime/i.test(g)) || [];
      let pmName: string | null = est.pm || null;
      // Older records predate guarantee capture: use the cached SL lookup, else fetch from SL (budgeted, cached).
      if (!st.ai && selected.length === 0) {
        if (est.slCheckedAt) {
          selected = est.slGuarantees || [];
          if (!pmName) pmName = est.slPm || null;
        } else if (est.customerUuid) {
          if (ctx.slTripped || ctx.slCalls + 2 > ctx.slMax) {
            ctx.slDeferred++;
            return { ...base, skipped: ctx.slTripped ? `SmarterLaunch unavailable (${ctx.slTripped}) — will retry` : `SmarterLaunch budget for this run used (slMax=${ctx.slMax}) — will retry` };
          }
          let live: { guarantees: string[]; pm: string | null } | null;
          try {
            live = await fetchGuaranteeFromSL(est.customerUuid, () => { ctx.slCalls++; });
          } catch (e: any) {
            ctx.slTripped = String(e?.message || e).slice(0, 120);
            ctx.slDeferred++;
            return { ...base, skipped: `SmarterLaunch lookup failed (${ctx.slTripped}) — will retry` };
          }
          est.slGuarantees = live?.guarantees || [];
          est.slPm = live?.pm || null;
          est.slCheckedAt = new Date().toISOString();
          const k = ctx.estKeyByFr[customerId];
          if (k) await prisma.appSetting.update({ where: { key: k }, data: { value: JSON.stringify(est) } });
          selected = est.slGuarantees;
          if (!pmName) pmName = est.slPm;
        }
      }
      const resolved = resolveGuarantee(selected);

      let soldBy: string | null = null, pmUnresolved = false;
      const mayCreate = (!st.ai && !!resolved) || (hasTrapping && !st.trap);
      if (mayCreate && pmName) {
        soldBy = await pmNameToFrId(office, pmName, ctx.overrides);
        if (!soldBy) { pmUnresolved = true; ctx.unresolvedPms.add(`${pmName} (${office})`); }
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
      } else if (ctx.dry) {
        ctx.wouldAI++;
        aiResult = { status: 'WOULD CREATE 533', guarantee: resolved.name, months: resolved.term.months, noExpiration: resolved.term.noExpiration, soldBy, pmName };
      } else {
        const res = await createAnnualInspection(office, { customerId, exclusionDate, term: resolved.term, soldBy });
        if (res.ok) { ctx.createdAI++; st.ai = res.subscriptionID; await saveState(customerId, st); }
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
        } else if (ctx.dry) {
          ctx.wouldTrap++;
          trapResult = { status: 'WOULD CREATE 504', soldBy };
        } else {
          const res = await createTrapCheck(office, { customerId, soldBy });
          if (res.ok) { ctx.createdTrap++; st.trap = res.subscriptionID; await saveState(customerId, st); }
          trapResult = {
            status: !res.ok ? 'FAILED 504' : res.updated ? 'CREATED 504' : 'CREATED 504 — FOLLOW-UP UPDATE FAILED (check soldBy in FR)',
            subscriptionID: res.subscriptionID, detail: res.detail,
          };
        }
      }

      if (!ctx.dry) { st.at = new Date().toISOString(); await saveState(customerId, st); }
      return { ...base, guarantee: resolved?.name || null, hasTrapping, annualInspection: aiResult, trapCheck: trapResult };
    } catch (e: any) {
      ctx.errors++;
      return { ...base, error: `skipped — lookup failed, will retry: ${String(e?.message || e).slice(0, 200)}` };
    }
  }
}
