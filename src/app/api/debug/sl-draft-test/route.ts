// SmarterLaunch "create draft proposal" test.
//   Step A (read-only): GET ?token=critterstop2026&uuid=<existing proposal uuid>
//     -> everything POST /proposals needs, read off a real proposal: template, location, customer, address,
//        service plans, tags, and the shape of proposal_values (pricingGroupValues + any other keys, e.g. options).
//   Step B (creates ONE draft): add &apply=1
//     -> POST /proposals cloning that proposal's template/plans/quantities as a DRAFT titled "TEST – Hub API draft – delete me".
//        Optional &customer_uuid=&customer_address_uuid= to put it on a test customer instead of the same one.
import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SL = 'https://api.smarterlaunch.com/api/v1';
const pick = (o: any, re: RegExp) => {
  const out: any = {};
  for (const k of Object.keys(o || {})) if (re.test(k)) out[k] = o[k];
  return out;
};
const uuidOf = (...vals: any[]) => vals.find(v => typeof v === 'string' && v.length === 36) ?? null;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const KEY = process.env.SMARTERLAUNCH_API_KEY;
  if (!KEY) return NextResponse.json({ error: 'SMARTERLAUNCH_API_KEY not set' }, { status: 400 });
  const uuid = sp.get('uuid');
  if (!uuid) return NextResponse.json({ error: 'pass &uuid=<an existing proposal uuid> (ideally one with optional items)' });
  const h = { 'X-API-Key': KEY, Accept: 'application/json', 'Content-Type': 'application/json' };

  const r = await fetch(`${SL}/proposals/${uuid}`, { headers: h });
  const j: any = await r.json().catch(() => null);
  if (!r.ok || !j?.data) return NextResponse.json({ error: `SL ${r.status}`, body: j });
  const d = j.data;

  // names for every uuid in the payload (pricing groups, plans, tags)
  const names: Record<string, string> = {};
  (function walk(o: any) {
    if (o && typeof o === 'object') {
      if (typeof o.uuid === 'string' && o.uuid.length === 36 && (o.name || o.title) && !(o.uuid in names)) names[o.uuid] = o.name || o.title;
      for (const v of Object.values(o)) walk(v);
    }
  })(d);

  const pv = d.latest_version?.proposal_values || d.proposal_values || {};
  const pgv = pv.pricingGroupValues || {};
  const templateUuid = uuidOf(d.proposal_template_uuid, d.proposal_template?.uuid, d.template_uuid);
  const locationUuid = uuidOf(d.company_location_uuid, d.company_location?.uuid, d.location?.uuid, d.customer?.company_location_uuid);
  const customerUuid = uuidOf(d.customer_uuid, d.customer?.uuid);
  const addressUuid = uuidOf(d.customer_address_uuid, d.customer_address?.uuid, d.address?.uuid);
  const planUuids: string[] = (d.service_plans || []).map((p: any) => p.uuid).filter(Boolean);
  const tagUuids: string[] = (d.tags || []).map((t: any) => t.uuid).filter(Boolean);

  // Other keys in proposal_values (this is where "optional" items are likely kept)
  const otherPv: any = {};
  for (const [k, v] of Object.entries(pv)) {
    if (k === 'pricingGroupValues') continue;
    otherPv[k] = typeof v === 'object' && v ? JSON.stringify(v).slice(0, 1500) : v;
  }
  // Pricing-group-level flags that might mark an item as optional
  const groupFlags: any[] = [];
  for (const plan of d.service_plans || []) for (const g of plan.pricing_groups || []) {
    const f = pick(g, /option|optional|selected|required|default|addon|add_on/i);
    if (Object.keys(f).length) groupFlags.push({ plan: plan.name, group: g.name, uuid: g.uuid, ...f });
  }

  const shape = {
    title: d.title,
    status: d.status?.name || d.status?.status_code || d.status,
    topLevelKeys: Object.keys(d),
    proposalTemplate: { uuid: templateUuid, name: templateUuid ? names[templateUuid] || d.proposal_template_title : null },
    companyLocationUuid: locationUuid,
    customer: { uuid: customerUuid, name: d.customer_account_name || d.customer?.name },
    customerAddressUuid: addressUuid,
    servicePlans: planUuids.map(u => ({ uuid: u, name: names[u] })),
    tags: tagUuids.map(u => ({ uuid: u, name: names[u] })),
    pricingGroupValues: Object.entries(pgv).map(([u, v]) => ({ uuid: u, name: names[u] || '?', value: v })),
    otherProposalValueKeys: otherPv,
    groupFlagsSample: groupFlags.slice(0, 40),
    settings: typeof d.settings === 'object' ? JSON.stringify(d.settings).slice(0, 800) : d.settings,
  };

  if (sp.get('apply') !== '1') return NextResponse.json({ mode: 'read-only', next: 'add &apply=1 to create ONE test draft from this', ...shape });

  const body: any = {
    title: 'TEST – Hub API draft – delete me',
    description: 'Created by the Critter Stop Hub to test the SmarterLaunch API. Safe to delete.',
    company_location_uuid: locationUuid,
    customer_uuid: sp.get('customer_uuid') || customerUuid,
    customer_address_uuid: sp.get('customer_address_uuid') || addressUuid,
    proposal_template_uuid: templateUuid,
    service_plan_uuids: planUuids,
    status_uuid: '',
    proposal_values: pv, // full copy: quantities + whatever else (options) lives here
    settings: [],
    tag_uuids: tagUuids,
    metadata: { source: 'critterstop_hub_test' },
  };
  const c = await fetch(`${SL}/proposals`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const cj: any = await c.json().catch(() => null);
  return NextResponse.json({
    mode: 'APPLIED', slStatus: c.status,
    created: cj?.data ? { uuid: cj.data.uuid, title: cj.data.title, status: cj.data.status?.name || cj.data.status } : null,
    slResponse: cj?.data ? undefined : cj,
    sent: { ...body, proposal_values: `(${Object.keys(pgv).length} pricing groups + ${Object.keys(otherPv).length} other keys)` },
  });
}
