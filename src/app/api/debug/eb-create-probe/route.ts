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
  let created = await tryBody('full payload', full);
  // Swap in the template's default plans if they differ
  if (!created && refInfo?.defaultServicePlanUuids?.length) created = await tryBody('service_plan_uuids = template defaults', { ...full, service_plan_uuids: refInfo.defaultServicePlanUuids });
  const drops = ['metadata', 'settings', 'status_uuid', 'description', 'service_plan_uuids', 'proposal_values', 'customer_address_uuid'];
  for (const k of drops) {
    if (created) break;
    const b = { ...full }; delete b[k];
    created = await tryBody(`without ${k}`, b);
  }
  if (!created) {
    const minimal = { title: full.title, company_location_uuid: full.company_location_uuid, customer_uuid: full.customer_uuid, proposal_template_uuid: full.proposal_template_uuid };
    created = await tryBody('minimal (title, location, customer, template)', minimal);
  }
  return NextResponse.json({ mode: 'APPLIED', created, attempts, refInfo, sentLocation: full.company_location_uuid, sentAddress: full.customer_address_uuid });
}
