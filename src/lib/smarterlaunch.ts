// SmarterLaunch API client + helpers for the Estimate Builder.
// The API key stays on the server (SMARTERLAUNCH_API_KEY). Every call checks the HTTP status so an SL error
// (e.g. 429 daily limit) is reported as such instead of looking like "nothing found".
import { prisma } from '@/lib/prisma';

export const SL_BASE = 'https://api.smarterlaunch.com/api/v1';

export class SlError extends Error {
  constructor(public status: number, public path: string, public body: any) {
    super(`SmarterLaunch ${status}${status === 429 ? ' (daily limit reached)' : ''} on ${path.split('?')[0]}: ${body?.msg || body?.message || ''}`.trim());
  }
}

export async function sl(method: string, path: string, body?: any): Promise<any> {
  const key = process.env.SMARTERLAUNCH_API_KEY;
  if (!key) throw new Error('SMARTERLAUNCH_API_KEY not set');
  const r = await fetch(`${SL_BASE}${path}`, {
    method,
    headers: { 'X-API-Key': key, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const text = await r.text();
  let j: any = null;
  try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 500) }; }
  if (!r.ok) throw new SlError(r.status, path, j);
  return j;
}

// ---------- small AppSetting helpers (JSON) ----------
export async function getSetting<T = any>(key: string): Promise<T | null> {
  const row = await prisma.appSetting.findUnique({ where: { key } }).catch(() => null);
  if (!row) return null;
  try { return JSON.parse(row.value) as T; } catch { return row.value as any; }
}
export async function setSetting(key: string, value: any) {
  const v = typeof value === 'string' ? value : JSON.stringify(value);
  await prisma.appSetting.upsert({ where: { key }, create: { key, value: v }, update: { value: v } });
}

// ---------- template structure ----------
export type SlItem = {
  uuid: string; name: string; plan: string; planUuid: string;
  kind: 'count' | 'check'; unit?: string | null; step: number;
  isGuarantee: boolean; defaultValue: any;
};
export type SlTemplate = {
  uuid: string; name: string; planUuids: string[];
  plans: { uuid: string; name: string; items: SlItem[] }[];
  companyLocationUuid?: string | null;
  source: string; sampleGroupKeys?: string[];
};

const isUuid = (v: any) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const asObj = (v: any) => { if (typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } } return v; };

/** Decide whether a pricing group takes a quantity or is a yes/no item, from whatever fields SL gives it. */
function kindOf(g: any, defaultVal: any): { kind: 'count' | 'check'; unit: string | null } {
  let unit: string | null = null;
  for (const k of Object.keys(g || {})) {
    if (/unit_?name|unit_?label|measurement|uom/i.test(k) && typeof g[k] === 'string' && g[k]) unit = g[k];
  }
  const flat = JSON.stringify(g || {}).toLowerCase();
  const q = (o: any): boolean => {
    if (!o || typeof o !== 'object') return false;
    for (const [k, v] of Object.entries(o)) {
      if (/is_?quantity_?enabled|quantity_?enabled|has_?quantity|allow_?quantity/i.test(k)) return !!v;
      if (typeof v === 'object' && q(v)) return true;
    }
    return false;
  };
  if (q(g)) return { kind: 'count', unit };
  if (/"(pricing_?type|price_?type|input_?type|calculation_?type|type)":"[^"]*(per_?unit|quantity|sq|linear|each|count|unit)/.test(flat)) return { kind: 'count', unit };
  if (typeof defaultVal === 'boolean') return { kind: 'check', unit };
  if (typeof defaultVal === 'number' && defaultVal > 1) return { kind: 'count', unit };
  if (/"(pricing_?type|price_?type|input_?type|calculation_?type|type)":"[^"]*(flat|fixed|checkbox|toggle|boolean)/.test(flat)) return { kind: 'check', unit };
  return { kind: 'count', unit }; // unknown: a 0/1+ stepper is safe either way
}

/** Find plans (objects holding a pricing_groups array) anywhere in an SL payload and turn them into a template. */
export function parseTemplate(root: any, tplUuid: string, tplName: string, source: string, defaults: Record<string, any> = {}, order: string[] = []): SlTemplate {
  const plans = new Map<string, { uuid: string; name: string; items: SlItem[] }>();
  let sampleGroupKeys: string[] | undefined;
  const overridesP = {} as Record<string, 'count' | 'check'>;
  (function walk(o: any, parentPlan: any) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(x => walk(x, parentPlan)); return; }
    const groups = o.pricing_groups || o.pricingGroups;
    if (Array.isArray(groups) && (o.name || o.title)) {
      const planUuid = isUuid(o.service_plan_uuid) ? o.service_plan_uuid : isUuid(o.service_plan?.uuid) ? o.service_plan.uuid : o.uuid;
      const planName = o.service_plan?.name || o.name || o.title;
      if (isUuid(planUuid) && !plans.has(planUuid)) {
        const items: SlItem[] = [];
        for (const g of groups) {
          if (!g || !isUuid(g.uuid)) continue;
          if (!sampleGroupKeys) sampleGroupKeys = Object.keys(g);
          const dv = defaults[g.uuid];
          const { kind, unit } = kindOf(g, dv);
          const name = String(g.name || g.title || '').trim();
          const isGuarantee = /guarantee|warranty|protection plan/i.test(`${name} ${planName}`);
          items.push({ uuid: g.uuid, name, plan: planName, planUuid, kind: overridesP[g.uuid] || kind, unit, step: unit && /sq|ft|feet|linear/i.test(unit) ? 100 : 1, isGuarantee, defaultValue: dv ?? (isGuarantee ? true : 0) });
        }
        plans.set(planUuid, { uuid: planUuid, name: planName, items });
      }
    }
    for (const v of Object.values(o)) walk(v, parentPlan);
  })(root, null);
  let list = [...plans.values()];
  if (order.length) list.sort((a, b) => (order.indexOf(a.uuid) + 1 || 999) - (order.indexOf(b.uuid) + 1 || 999));
  return { uuid: tplUuid, name: tplName, planUuids: order.length ? order : list.map(p => p.uuid), plans: list, source, sampleGroupKeys };
}

/** Build the template structure. Tries the template endpoint, then a registered reference proposal of that template. Cached 12 h. */
export async function getTemplate(tplUuid: string, opts: { refresh?: boolean; refProposal?: string } = {}): Promise<SlTemplate> {
  const cacheKey = `eb_tpl_cache_v3_${tplUuid}`;
  if (opts.refProposal && opts.refProposal !== tplUuid) {
    const main = await getSetting<string>(`eb_tpl_ref_${tplUuid}`);
    if (!main) await setSetting(`eb_tpl_ref_${tplUuid}`, opts.refProposal);
    else if (main !== opts.refProposal) {
      const extra = (await getSetting<string[]>(`eb_tpl_refs_extra_${tplUuid}`)) || [];
      if (!extra.includes(opts.refProposal)) await setSetting(`eb_tpl_refs_extra_${tplUuid}`, [...extra, opts.refProposal]);
    }
  }
  if (opts.refProposal === tplUuid) opts.refresh = true;
  if (!opts.refresh && !opts.refProposal) {
    const c = await getSetting<{ at: number; tpl: SlTemplate }>(cacheKey);
    if (c && Date.now() - c.at < 12 * 3600_000 && c.tpl?.plans?.length) return c.tpl;
  }
  const kinds = (await getSetting<Record<string, 'count' | 'check'>>('eb_item_kinds')) || {};
  const errors: string[] = [];
  let tpl: SlTemplate | null = null;

  // 1) template endpoint (name differs between APIs; try the usual spellings)
  for (const p of [`/proposal-templates/${tplUuid}`, `/proposal_templates/${tplUuid}`, `/templates/${tplUuid}`]) {
    try {
      const j = await sl('GET', p);
      const d = j?.data || j;
      const defaults = asObj(d?.proposal_values || d?.default_values || d?.template_values)?.pricingGroupValues || {};
      const order = asObj((d?.proposal_values || {}).servicePlansOrder) || [];
      const t = parseTemplate(d, tplUuid, d?.title || d?.name || 'Template', `template endpoint ${p}`, defaults, Array.isArray(order) ? order : []);
      if (t.plans.length) { tpl = t; break; }
      errors.push(`${p}: no plans found`);
    } catch (e: any) { errors.push(String(e?.message || e)); if (e?.status === 429) throw e; }
  }
  // 2) a reference proposal built from this template (its proposal_template_data carries the plans).
  //    None registered yet: look for a recent proposal made from this template and remember it.
  // A saved reference equal to the template's own UUID (pasted by mistake) is not a proposal: drop it.
  if ((await getSetting<string>(`eb_tpl_ref_${tplUuid}`)) === tplUuid) await prisma.appSetting.delete({ where: { key: `eb_tpl_ref_${tplUuid}` } }).catch(() => null);
  if (!tpl && !(await getSetting<string>(`eb_tpl_ref_${tplUuid}`))) {
    const found = await findProposalOfTemplate(tplUuid, errors);
    if (found) await setSetting(`eb_tpl_ref_${tplUuid}`, found);
  }
  if (!tpl) {
    const ref = await getSetting<string>(`eb_tpl_ref_${tplUuid}`);
    if (ref) {
      let j: any;
      try { j = await sl('GET', `/proposals/${ref}`); }
      catch (e: any) {
        if (e?.status === 404) { await prisma.appSetting.delete({ where: { key: `eb_tpl_ref_${tplUuid}` } }).catch(() => null); throw new Error(`The saved reference ${ref} is not a proposal (deleted it). Paste a PROPOSAL UUID made from this template, not the template's UUID.`); }
        throw e;
      }
      const d = j?.data || {};
      const ptd = asObj(d.proposal_template_data) || {};
      const pv = d.latest_version?.proposal_values || {};
      const order = asObj(pv.servicePlansOrder) || [];
      // Defaults: the template's own defaults if present, else the guarantee tiers on (never copy the reference customer's counts)
      const tplDefaults = asObj(ptd.proposal_values || ptd.default_values)?.pricingGroupValues || {};
      let t = parseTemplate({ ptd, plans: d.proposal_service_plans }, tplUuid, d.proposal_template?.title || ptd.title || 'Template', `reference proposal ${ref}`, tplDefaults, Array.isArray(order) ? order : []);
      if (!t.plans.length) t = parseFromReference(d, ptd, pv, tplUuid, `reference proposal ${ref}`, Array.isArray(order) ? order : []);
      t.companyLocationUuid = d.company_location?.uuid || null;
      const pspUuids = (d.proposal_service_plans || []).map((p: any) => p.service_plan_uuid || p.service_plan?.uuid).filter(isUuid);
      if (pspUuids.length) t.planUuids = pspUuids;
      // Remember who prepared it (name -> SL user) for "Prepared by" lookups
      if (d.user?.uuid) await rememberSlUser(d.user);
      if (t.plans.length) {
        // The template's own plan list (some plans, e.g. Full Attic Restoration, may not be on this proposal)
        const tplPlanOrder: string[] = (Array.isArray(ptd.servicePlansOrder) ? ptd.servicePlansOrder : Array.isArray(asObj(ptd.settings)?.servicePlansOrder) ? asObj(ptd.settings).servicePlansOrder : []).filter(isUuid);
        await fillMissingPlans(t, tplUuid, ref, tplPlanOrder);
        tpl = t;
      } else errors.push(`reference proposal ${ref}: no plans found (keys: ${Object.keys(ptd).slice(0, 20).join(', ')})`);
    } else errors.push('no reference proposal registered (open the template with &ref=<proposal uuid>)');
  }
  if (!tpl) throw new Error(`Could not read template ${tplUuid}: ${errors.join(' | ')}`);
  for (const p of tpl.plans) for (const it of p.items) if (kinds[it.uuid]) it.kind = kinds[it.uuid];
  await setSetting(cacheKey, { at: Date.now(), tpl });
  return tpl;
}

/** Office a template belongs to (OKC has its own non-taxable templates). Saved office wins, else read from the name. */
export function officeOfTemplate(t: { name: string; office?: string | null }): string | null {
  if (t.office) return t.office;
  if (/\bOKC\b|oklahoma/i.test(t.name)) return 'OKC';
  if (/\bATX\b|austin/i.test(t.name)) return 'ATX';
  if (/college station|\bCStat\b/i.test(t.name)) return 'CStat';
  return null;
}
type TplEntry = { uuid: string; name: string; office?: string | null };
const SEED: TplEntry[] = [{ uuid: '03a87798-2a4a-43a1-9107-8710f8a965d9', name: 'Permanent Rodent Solution' }];
/** Templates offered in the builder: saved list (seeded with Permanent Rodent Solution) + templates seen in the SL webhook log. */
export async function listTemplates(): Promise<(TplEntry & { office: string | null })[]> {
  const saved = (await getSetting<TplEntry[]>('eb_templates')) || SEED;
  const out = new Map(saved.map(t => [t.uuid, t]));
  // Once an admin has curated the list, it's the only source (no templates picked up from the webhook log)
  const curated = !!(await getSetting<boolean>('eb_templates_curated'));
  const log = curated ? [] : (await getSetting<any[]>('sl_webhook_events')) || [];
  for (const e of log) {
    const pt = e?.raw?.proposal?.proposal_template;
    if (isUuid(pt?.uuid) && pt?.title && !out.has(pt.uuid)) out.set(pt.uuid, { uuid: pt.uuid, name: String(pt.title).replace(/^Critter Stop\s*-\s*/i, '').trim() });
  }
  return [...out.values()].map(t => ({ ...t, office: officeOfTemplate(t) }));
}
export async function resetTemplates() {
  await setSetting('eb_templates', [
    { uuid: '03a87798-2a4a-43a1-9107-8710f8a965d9', name: 'Permanent Rodent Solution' },
    { uuid: 'f6844e3b-200d-4d7e-be18-c3de259abfea', name: 'The Forever Home Protection' },
  ]);
  await setSetting('eb_templates_curated', true);
}
export async function addTemplate(uuid: string, name: string, office?: string | null) {
  const saved = (await getSetting<TplEntry[]>('eb_templates')) || SEED;
  const i = saved.findIndex(t => t.uuid === uuid);
  const entry = { uuid, name, ...(office ? { office } : {}) };
  if (i >= 0) saved[i] = { ...saved[i], ...entry }; else saved.push(entry);
  await setSetting('eb_templates', saved);
}

/** Plans that must be sold on their own Forever Home Protection proposal, never inside another template. */
export async function separatePlanNames(): Promise<string[]> {
  return (await getSetting<string[]>('eb_separate_plans')) || ['Rodent Bundle', 'The Defender', 'The Shield'];
}
export const isForeverHome = (name: string) => /forever\s*home/i.test(name || '');
const normPlan = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
export async function separatePlanFilter(tplName: string): Promise<(planName: string) => boolean> {
  if (isForeverHome(tplName)) return () => false;
  const names = new Set((await separatePlanNames()).map(normPlan));
  return (planName: string) => names.has(normPlan(planName));
}

// ---------- customer match (FieldRoutes ID -> SL customer + address) ----------
export type SlCustomerMatch = { customerUuid: string; addressUuid: string | null; locationUuid: string | null; name: string; how: string };

export async function findSlCustomer(frCustomerId: string, name: string, address?: string): Promise<{ match: SlCustomerMatch | null; tried: string[]; sample?: string[] | null }> {
  const cacheKey = `eb_slcust_${frCustomerId}`;
  const cached = await getSetting<SlCustomerMatch>(cacheKey);
  if (cached?.customerUuid) return { match: cached, tried: ['cache'] };
  const tried: string[] = [];
  // Does this SL customer carry the FieldRoutes ID anywhere (integrations / external ids, any nesting)?
  const hasFr = (c: any): boolean => {
    let hit = false;
    (function walk(o: any, k: string) {
      if (hit || o == null) return;
      if (typeof o !== 'object') { if (String(o) === String(frCustomerId) && /ident|extern|pest|field|route|integration|crm|source/i.test(k)) hit = true; return; }
      for (const [kk, v] of Object.entries(o)) walk(v, `${k}.${kk}`);
    })(c, '');
    return hit;
  };
  const norm = (x: any) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const nameOf = (c: any) => c?.account_name || c?.name || [c?.first_name, c?.last_name].filter(Boolean).join(' ') || c?.company_name || '';
  const queries = [
    `/customers?search=${encodeURIComponent(frCustomerId)}`,
    `/customers?search=${encodeURIComponent(name)}`,
    address ? `/customers?search=${encodeURIComponent(address)}` : '',
  ].filter(Boolean);
  let found: any = null, how = '';
  let sample: string[] | null = null;
  for (const q of queries) {
    try {
      const j = await sl('GET', q);
      const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.data?.data) ? j.data.data : [];
      tried.push(`${q.split('?')[1]} → ${list.length}`);
      if (list[0] && !sample) sample = Object.keys(list[0]).slice(0, 40);
      const byFr = list.find(hasFr);
      if (byFr) { found = byFr; how = 'FieldRoutes ID'; break; }
      // A search by the FR ID that returns exactly one customer with the same name is the same customer.
      if (q.includes(encodeURIComponent(frCustomerId)) && list.length === 1 && name && norm(nameOf(list[0])).includes(norm(name).slice(0, 6))) {
        found = list[0]; how = 'FieldRoutes ID search + name'; break;
      }
      // One exact name match among the results
      const byName = list.filter(c => name && norm(nameOf(c)) === norm(name));
      if (byName.length === 1 && !q.includes(encodeURIComponent(frCustomerId))) { found = byName[0]; how = 'name'; break; }
    } catch (e: any) { tried.push(`${q.split('?')[1]} → ${e?.status || 'error'}`); if (e?.status === 429) throw e; }
  }
  if (!found) return { match: null, tried, sample };
  // Detail for the address + location
  let det: any = found;
  try { det = (await sl('GET', `/customers/${found.uuid}`))?.data || found; } catch { /* use list row */ }
  const addrs: any[] = det.customer_addresses || det.addresses || det.service_addresses || [];
  const addr = addrs.find((a: any) => a?.is_primary || a?.primary) || addrs[0];
  const match: SlCustomerMatch = {
    customerUuid: found.uuid,
    addressUuid: addr?.uuid || det.customer_address?.uuid || det.primary_address?.uuid || null,
    locationUuid: det.company_location?.uuid || det.company_location_uuid || null,
    name: nameOf(det) || name,
    how,
  };
  await setSetting(cacheKey, match);
  return { match, tried };
}

/** Find a recent proposal made from a template (SL needs a date range or customer to list proposals). */
async function findProposalOfTemplate(tplUuid: string, errors: string[]): Promise<string | null> {
  // First: accepted proposals the SL webhook already saved in the Hub (excl_estimate:<FR id>), newest first.
  const saved = await prisma.appSetting.findMany({ where: { key: { startsWith: 'excl_estimate:' } }, orderBy: { updatedAt: 'desc' }, take: 25 }).catch(() => []);
  for (const row of saved) {
    let rec: any; try { rec = JSON.parse(row.value); } catch { continue; }
    if (!rec?.proposalUuid) continue;
    try {
      const j = await sl('GET', `/proposals/${rec.proposalUuid}`);
      const d = j?.data || {};
      if (d?.proposal_template?.uuid === tplUuid || d?.proposal_template_uuid === tplUuid) return rec.proposalUuid;
    } catch (e: any) { if (e?.status === 429) throw e; }
  }
  const ymd = (d: Date) => d.toISOString().slice(0, 10);
  const end = ymd(new Date(Date.now() + 86400000));
  for (const days of [14, 60, 180]) {
    const start = ymd(new Date(Date.now() - days * 86400000));
    const tries = [
      `proposal_template_uuid=${tplUuid}&start_date=${start}&end_date=${end}`,
      `start_date=${start}&end_date=${end}`,
      `date_from=${start}&date_to=${end}`,
      `from=${start}&to=${end}`,
      `created_from=${start}&created_to=${end}`,
      `date_range[start]=${start}&date_range[end]=${end}`,
    ];
    for (const q of tries) {
      try {
        const j = await sl('GET', `/proposals?${q}&page_size=100`);
        const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.data?.data) ? j.data.data : [];
        const hit = list.find(p => p?.proposal_template?.uuid === tplUuid || p?.proposal_template_uuid === tplUuid);
        if (hit?.uuid) return hit.uuid;
        if (list.length) { errors.push(`listed ${list.length} proposals (${q.split('&')[0]}…), none from this template`); break; }
      } catch (e: any) { if (e?.status === 429) throw e; }
    }
  }
  errors.push('could not find a proposal made from this template automatically');
  return null;
}

/**
 * Structure-agnostic reader: the reference proposal's pricingGroupValues keys ARE the template's line items.
 * Names come from wherever those uuids appear in the payload; each item belongs to the service plan whose
 * subtree contains its uuid (template data's service_plans, or the proposal's own plans).
 */
function parseFromReference(d: any, ptd: any, pv: any, tplUuid: string, source: string, order: string[]): SlTemplate {
  const pgv: Record<string, any> = asObj(pv.pricingGroupValues) || {};
  const groupUuids = Object.keys(pgv).filter(isUuid);
  const objs = new Map<string, any>();
  (function walk(o: any) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (isUuid(o.uuid) && (o.name || o.title) && pgv[o.uuid] !== undefined && !objs.has(o.uuid)) objs.set(o.uuid, o);
    for (const v of Object.values(o)) walk(v);
  })(d);
  const planObjs: any[] = [...(Array.isArray(ptd?.service_plans) ? ptd.service_plans : []), ...(Array.isArray(d.proposal_service_plans) ? d.proposal_service_plans : [])];
  const plans = new Map<string, { uuid: string; name: string; items: SlItem[]; text: string }>();
  for (const p of planObjs) {
    const uuid = isUuid(p?.service_plan_uuid) ? p.service_plan_uuid : isUuid(p?.service_plan?.uuid) ? p.service_plan.uuid : p?.uuid;
    if (!isUuid(uuid) || plans.has(uuid)) continue;
    plans.set(uuid, { uuid, name: p?.service_plan?.name || p?.name || p?.title || 'Plan', items: [], text: JSON.stringify(p) });
  }
  const other = { uuid: 'other', name: 'Other', items: [] as SlItem[], text: '' };
  let sampleGroupKeys: string[] | undefined;
  for (const g of groupUuids) {
    const o = objs.get(g) || {};
    if (!sampleGroupKeys && objs.get(g)) sampleGroupKeys = Object.keys(o);
    const home = [...plans.values()].find(p => p.text.includes(g)) || other;
    const dv = pgv[g];
    const { kind, unit } = kindOf(o, typeof dv === 'boolean' ? true : dv);
    const name = String(o.name || o.title || 'Item').trim();
    const isGuarantee = /guarantee|warranty|protection plan/i.test(`${name} ${home.name}`);
    home.items.push({ uuid: g, name, plan: home.name, planUuid: home.uuid, kind, unit, step: unit && /sq|ft|feet|linear/i.test(unit) ? 100 : 1, isGuarantee, defaultValue: isGuarantee ? true : (kind === 'check' ? 0 : 0) });
  }
  for (const p of plans.values()) p.items.sort((a, b) => p.text.indexOf(a.uuid) - p.text.indexOf(b.uuid));
  let list = [...plans.values(), other].filter(p => p.items.length).map(({ text, ...p }) => p);
  if (order.length) list.sort((a, b) => (order.indexOf(a.uuid) + 1 || 999) - (order.indexOf(b.uuid) + 1 || 999));
  const planUuids = order.length ? order : list.filter(p => p.uuid !== 'other').map(p => p.uuid);
  return { uuid: tplUuid, name: d.proposal_template?.title || ptd?.title || 'Template', planUuids, plans: list, source, sampleGroupKeys };
}

// ---------- SL users ("Prepared by" — required to create a proposal, and drives PM credit) ----------
const userName = (u: any) => (u?.name || [u?.first_name, u?.last_name].filter(Boolean).join(' ') || '').trim();
async function rememberSlUser(u: any) {
  const n = userName(u).toLowerCase(); if (!n || !isUuid(u?.uuid)) return;
  const map = (await getSetting<Record<string, string>>('eb_sl_users')) || {};
  if (map[n] !== u.uuid) { map[n] = u.uuid; await setSetting('eb_sl_users', map); }
}
/** SmarterLaunch user uuid for a PM name: saved map, SL user list (if the API has one), then saved accepted proposals. */
export async function slUserFor(pmName: string): Promise<{ uuid: string | null; tried: string[] }> {
  const tried: string[] = [];
  const want = pmName.toLowerCase().trim();
  if (!want) return { uuid: null, tried: ['no PM name'] };
  const lookup = (map: Record<string, string>) => {
    if (map[want]) return map[want];
    const [f, ...rest] = want.split(/\s+/); const l = rest.pop() || '';
    const hit = Object.entries(map).find(([n]) => n.endsWith(' ' + l) && n.startsWith(f.slice(0, 3)));
    return hit?.[1] || null;
  };
  let map = (await getSetting<Record<string, string>>('eb_sl_users')) || {};
  let u = lookup(map); if (u) return { uuid: u, tried: ['saved'] };
  for (const path of ['/users', '/team-members', '/company-users']) {
    try {
      const j = await sl('GET', `${path}?page_size=200`);
      const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.data?.data) ? j.data.data : [];
      tried.push(`${path} → ${list.length}`);
      for (const x of list) if (x?.uuid && userName(x)) map[userName(x).toLowerCase()] = x.uuid;
      if (list.length) break;
    } catch (e: any) { tried.push(`${path} → ${e?.status || 'error'}`); if (e?.status === 429) throw e; }
  }
  u = lookup(map);
  if (!u) {
    const saved = await prisma.appSetting.findMany({ where: { key: { startsWith: 'excl_estimate:' } }, orderBy: { updatedAt: 'desc' }, take: 40 }).catch(() => []);
    for (const row of saved) {
      let rec: any; try { rec = JSON.parse(row.value); } catch { continue; }
      if (!rec?.proposalUuid || (rec.pm && !String(rec.pm).toLowerCase().includes(want.split(/\s+/).pop() || '~'))) continue;
      try { const d = (await sl('GET', `/proposals/${rec.proposalUuid}`))?.data; if (d?.user?.uuid) map[userName(d.user).toLowerCase()] = d.user.uuid; } catch (e: any) { if (e?.status === 429) throw e; }
      u = lookup(map); if (u) break;
    }
    tried.push('accepted proposals saved by the webhook');
  }
  await setSetting('eb_sl_users', map);
  return { uuid: u, tried };
}

/** All SmarterLaunch users we know (name -> uuid), learned from accepted proposals the webhook saved. Rescans daily. */
export async function knownSlUsers(): Promise<{ name: string; uuid: string }[]> {
  let map = (await getSetting<Record<string, string>>('eb_sl_users')) || {};
  const last = (await getSetting<number>('eb_sl_users_scanned_at')) || 0;
  if (Date.now() - Number(last) > 24 * 3600_000) {
    const saved = await prisma.appSetting.findMany({ where: { key: { startsWith: 'excl_estimate:' } }, orderBy: { updatedAt: 'desc' }, take: 60 }).catch(() => []);
    const seenPm = new Set<string>();
    for (const row of saved) {
      let rec: any; try { rec = JSON.parse(row.value); } catch { continue; }
      const pmKey = String(rec?.pm || '').toLowerCase();
      if (!rec?.proposalUuid || (pmKey && seenPm.has(pmKey))) continue; // one proposal per PM is enough
      try {
        const d = (await sl('GET', `/proposals/${rec.proposalUuid}`))?.data;
        if (d?.user?.uuid && userName(d.user)) map[userName(d.user).toLowerCase()] = d.user.uuid;
        if (pmKey) seenPm.add(pmKey);
      } catch (e: any) { if (e?.status === 429) break; }
    }
    await setSetting('eb_sl_users', map);
    await setSetting('eb_sl_users_scanned_at', Date.now());
  }
  const manual = (await getSetting<Record<string, string>>('eb_sl_users_manual')) || {};
  map = { ...map, ...manual };
  const title = (n: string) => n.replace(/\b\w/g, c => c.toUpperCase());
  return Object.entries(map).map(([name, uuid]) => ({ name: title(name), uuid })).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- proposal tags (home stories / roof difficulty) ----------
export const EB_TAG_GROUPS = [
  { key: 'stories', label: 'Home', names: ['1 Story Home', '2 Story Home'] },
  { key: 'roof', label: 'Roof difficulty', names: ['Roof Difficulty - Easy', 'Roof Difficulty - Moderate', 'Roof Difficulty - Difficult'] },
];
const tagKey = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
/** SL tag uuids by name. Tries the API's tag list, then tags on proposals the webhook saved. Cached; admins can set one by hand. */
export async function slTagMap(force = false): Promise<{ map: Record<string, string>; tried: string[] }> {
  const tried: string[] = [];
  let map = (await getSetting<Record<string, string>>('eb_sl_tags')) || {};
  const manual = (await getSetting<Record<string, string>>('eb_sl_tags_manual')) || {};
  const wanted = EB_TAG_GROUPS.flatMap(g => g.names).map(tagKey);
  const have = () => wanted.every(k => map[k] || manual[k]);
  const last = Number((await getSetting<number>('eb_sl_tags_scanned_at')) || 0);
  if (!have() && (force || Date.now() - last > 3600_000)) {
    for (const path of ['/tags', '/proposal-tags', '/proposals/tags', '/customer-tags']) {
      try {
        const j = await sl('GET', `${path}?page_size=500`);
        const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.data?.data) ? j.data.data : [];
        tried.push(`${path} → ${list.length}`);
        for (const t of list) if (t?.uuid && (t.name || t.title)) map[tagKey(t.name || t.title)] = t.uuid;
        if (list.length) break;
      } catch (e: any) { tried.push(`${path} → ${e?.status || 'error'}`); if (e?.status === 429) throw e; }
    }
    if (!have()) {
      const saved = await prisma.appSetting.findMany({ where: { key: { startsWith: 'excl_estimate:' } }, orderBy: { updatedAt: 'desc' }, take: 40 }).catch(() => []);
      let n = 0;
      for (const row of saved) {
        if (have()) break;
        let rec: any; try { rec = JSON.parse(row.value); } catch { continue; }
        if (!rec?.proposalUuid) continue;
        try {
          const d = (await sl('GET', `/proposals/${rec.proposalUuid}`))?.data; n++;
          for (const t of d?.tags || []) if (t?.uuid && (t.name || t.title)) map[tagKey(t.name || t.title)] = t.uuid;
        } catch (e: any) { if (e?.status === 429) break; }
      }
      tried.push(`tags on ${n} saved proposals`);
    }
    await setSetting('eb_sl_tags', map);
    await setSetting('eb_sl_tags_scanned_at', Date.now());
  }
  return { map: { ...map, ...manual }, tried };
}
export const tagKeyOf = tagKey;

/** Merge plans (and their items) from one proposal into a template. */
function mergeFromProposal(t: SlTemplate, d: any) {
  const ptd = asObj(d.proposal_template_data) || {};
  const pv = d.latest_version?.proposal_values || {};
  const part = parseFromReference(d, ptd, pv, t.uuid, 'extra', []);
  for (const p of part.plans) {
    if (p.uuid === 'other') continue;
    const have = t.plans.find(x => x.uuid === p.uuid);
    if (!have) { t.plans.push(p); continue; }
    for (const it of p.items) if (!have.items.some(x => x.uuid === it.uuid)) have.items.push(it);
  }
  // items this proposal placed under a real plan should leave "Other"
  const placed = new Set(t.plans.filter(p => p.uuid !== 'other').flatMap(p => p.items.map(i => i.uuid)));
  const other = t.plans.find(p => p.uuid === 'other');
  if (other) other.items = other.items.filter(i => !placed.has(i.uuid));
  t.plans = t.plans.filter(p => p.items.length);
}

/**
 * Plans the template offers but the reference proposal didn't include (e.g. Full Attic Restoration) have no line items yet.
 * Look for them on: extra references pasted by an admin, then accepted proposals the webhook saved, then the
 * builder's own drafts. Up to 30 SL reads; found proposals are remembered as extra references.
 */
async function fillMissingPlans(t: SlTemplate, tplUuid: string, mainRef: string, tplPlanOrder: string[]) {
  const have = () => new Set(t.plans.map(p => p.uuid));
  const wanted = new Set([...tplPlanOrder, ...t.planUuids]);
  const missing = () => [...wanted].filter(u => !have().has(u));
  const extra = (await getSetting<string[]>(`eb_tpl_refs_extra_${tplUuid}`)) || [];
  const tried = new Set<string>([mainRef]);
  const consider = async (uuid: string, remember: boolean) => {
    if (!uuid || tried.has(uuid)) return;
    tried.add(uuid);
    try {
      const d = (await sl('GET', `/proposals/${uuid}`))?.data;
      if (!d) return;
      const tplOf = d.proposal_template?.uuid || d.proposal_template_uuid;
      if (tplOf && tplOf !== tplUuid) return;
      const plans = (d.proposal_service_plans || []).map((p: any) => p.service_plan_uuid || p.service_plan?.uuid);
      const before = missing().length;
      const adds = plans.some((u: string) => !have().has(u));
      if (!adds && extra.includes(uuid) === false) return;
      mergeFromProposal(t, d);
      for (const u of plans) if (isUuid(u)) wanted.add(u);
      if (remember && missing().length < before && !extra.includes(uuid)) extra.push(uuid);
    } catch (e: any) { if (e?.status === 429) throw e; }
  };
  for (const u of extra) await consider(u, false);
  let reads = 0;
  if (missing().length) {
    const rows = await prisma.appSetting.findMany({
      where: { OR: [{ key: { startsWith: 'excl_estimate:' } }, { key: { startsWith: 'eb_draft_' } }] },
      orderBy: { updatedAt: 'desc' }, take: 60,
    }).catch(() => []);
    for (const row of rows) {
      if (!missing().length || reads >= 30) break;
      let rec: any; try { rec = JSON.parse(row.value); } catch { continue; }
      if (!rec?.proposalUuid || tried.has(rec.proposalUuid)) continue;
      reads++;
      await consider(rec.proposalUuid, true);
    }
  }
  await setSetting(`eb_tpl_refs_extra_${tplUuid}`, extra);
  const order = [...tplPlanOrder, ...t.planUuids];
  t.planUuids = [...new Set([...t.planUuids, ...t.plans.map(p => p.uuid).filter(u => u !== 'other')])];
  t.plans.sort((a, b) => (order.indexOf(a.uuid) + 1 || 999) - (order.indexOf(b.uuid) + 1 || 999));
  (t as any).missingPlans = missing();
}
