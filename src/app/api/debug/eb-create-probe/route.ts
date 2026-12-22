// Find out which field makes SmarterLaunch reject POST /proposals (400 "unknown error").
//   GET ?token=critterstop2026&fr=<FR customer id>            -> shows the payload it would send
//   GET ?token=critterstop2026&fr=<FR customer id>&apply=1    -> sends the full payload; on a 400, drops one field at a time
//       until SL accepts it. Creates AT MOST ONE draft, titled "TEST – Hub Estimate Builder – delete me".
import { NextRequest, NextResponse } from 'next/server';
import { sl, getSetting, getTemplate } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const TPL = '03a87798-2a4a-43a1-9107-8710f8a965d9';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const fr = sp.get('fr') || '';
  const match = await getSetting<any>(`eb_slcust_${fr}`);
  if (!match?.customerUuid) return NextResponse.json({ error: `No saved SL match for FR ${fr}. Open the customer in the Estimate Builder first.` });
  const tpl = await getTemplate(sp.get('tpl') || TPL);
  const ref = await getSetting<string>(`eb_tpl_ref_${tpl.uuid}`);
  let refInfo: any = null;
  if (ref) {
    const d = (await sl('GET', `/proposals/${ref}`))?.data || {};
    const ptd = typeof d.proposal_template_data === 'string' ? JSON.parse(d.proposal_template_data) : d.proposal_template_data || {};
    refInfo = {
      ref,
      companyLocation: d.company_location?.uuid,
      defaultServicePlanUuids: ptd.default_service_plan_uuids,
      proposalServicePlans: (d.proposal_service_plans || []).map((p: any) => ({ uuid: p.uuid, service_plan_uuid: p.service_plan_uuid || p.service_plan?.uuid, name: p.service_plan?.name || p.name })),
      customerContact: d.customer_contact?.uuid,
      user: d.user ? { uuid: d.user.uuid, name: [d.user.first_name, d.user.last_name].join(' ') || d.user.name } : null,
      referralUser: d.referral_user?.uuid || null,
    };
  }

  const pgv: Record<string, any> = {};
  for (const p of tpl.plans) for (const it of p.items) pgv[it.uuid] = it.isGuarantee ? true : 0;
  const full: Record<string, any> = {
    title: 'TEST – Hub Estimate Builder – delete me',
    description: 'Created by the Critter Stop Hub to test the API. Safe to delete.',
    company_location_uuid: match.locationUuid || tpl.companyLocationUuid || refInfo?.companyLocation,
    customer_uuid: match.customerUuid,
    customer_address_uuid: match.addressUuid,
    proposal_template_uuid: tpl.uuid,
    service_plan_uuids: tpl.planUuids,
    status_uuid: '',
    proposal_values: { pricingGroupValues: pgv },
    settings: [],
    metadata: { source: 'critterstop_hub_estimate_builder' },
  };
  if (sp.get('apply') !== '1') return NextResponse.json({ mode: 'preview', match, refInfo, payload: { ...full, proposal_values: `(${Object.keys(pgv).length} items)` } });

  const attempts: any[] = [];
  const tryBody = async (label: string, body: any) => {
    try {
      const j = await sl('POST', '/proposals', body);
      attempts.push({ label, ok: true, uuid: j?.data?.uuid });
      return j?.data?.uuid || 'created';
    } catch (e: any) {
      attempts.push({ label, ok: false, status: e?.status, msg: e?.body?.msg || e?.body?.message || e?.message, errors: e?.body?.errors || e?.body?.data });
      if (e?.status === 429) throw e;
      return null;
    }
  };
  // The customer's own addresses and contacts (SL may need a contact, and the address must be theirs)
  let cust: any = {};
  try { cust = (await sl('GET', `/customers/${match.customerUuid}`))?.data || {}; } catch (e: any) { attempts.push({ label: 'GET customer', ok: false, status: e?.status }); }
  const findArr = (o: any, re: RegExp): any[] => { for (const [k, v] of Object.entries(o || {})) if (re.test(k) && Array.isArray(v)) return v as any[]; return []; };
  const addrs = findArr(cust, /address/i), contacts = findArr(cust, /contact/i);
  const contactUuid = (contacts.find((c: any) => c?.is_primary || c?.primary) || contacts[0])?.uuid || cust.customer_contact?.uuid || cust.primary_contact?.uuid || null;
  const addrOk = addrs.some((a: any) => a?.uuid === full.customer_address_uuid);
  const custInfo = { companyLocation: cust.company_location?.uuid, integrationType: cust.integration_type, keys: Object.keys(cust).slice(0, 50), addresses: addrs.map((a: any) => ({ uuid: a.uuid, line: a.address_line_1 || a.street || a.address || a.line1, primary: a.is_primary ?? a.primary })), contacts: contacts.map((c: any) => ({ uuid: c.uuid, name: [c.first_name, c.last_name].join(' '), primary: c.is_primary ?? c.primary })), sentAddressBelongsToCustomer: addrOk };
  const addr = addrOk ? full.customer_address_uuid : (addrs.find((a: any) => a?.is_primary || a?.primary) || addrs[0])?.uuid || full.customer_address_uuid;
  const refPlans = (refInfo?.proposalServicePlans || []).map((p: any) => p.service_plan_uuid).filter(Boolean);
  const minimal = { title: full.title, company_location_uuid: full.company_location_uuid, customer_uuid: full.customer_uuid, customer_address_uuid: addr, proposal_template_uuid: full.proposal_template_uuid };
  const withContact = contactUuid ? { customer_contact_uuid: contactUuid } : {};
  let created: any = null;
  const custLoc = cust.company_location?.uuid || null;
  const userUuid = refInfo?.user?.uuid || null;
  const base = { ...minimal, ...withContact, ...(custLoc ? { company_location_uuid: custLoc } : {}) };
  const plan: [string, any][] = [
    ["minimal, customer's own location", base],
    ['+ user_uuid (prepared by)', { ...base, user_uuid: userUuid }],
    ['+ user_uuid + status draft', { ...base, user_uuid: userUuid, status_uuid: '' }],
    ['+ team_member_uuid', { ...base, team_member_uuid: userUuid }],
    ['+ docs-style empty arrays', { ...base, user_uuid: userUuid, service_plan_uuids: refPlans, tag_uuids: [], proposal_integrations: [], settings: [], metadata: {}, proposal_values: { pricingGroupValues: {} } }],
  ];
  for (const [label, body] of plan) { if (created) break; created = await tryBody(label, body); }
  return NextResponse.json({ mode: 'APPLIED', created, attempts, custInfo, refInfo, sentLocation: full.company_location_uuid, sentAddress: full.customer_address_uuid });
}
