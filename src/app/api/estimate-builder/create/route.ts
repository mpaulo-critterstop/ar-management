// Estimate Builder: create (or update) the DRAFT proposal in SmarterLaunch.
// The Hub sends only quantities / yes-no values for template line items; SmarterLaunch prices them from the template.
//   POST { appointmentID, office, frCustomerId, customerName, templateUuid, values: {groupUuid: number|true},
//          options: [groupUuid], custom: [{name, price}], notes, review: [text], elapsedSec, newDraft? }
import { NextRequest, NextResponse } from 'next/server';
import { guardModule } from '@/lib/guard';
import { sl, SlError, getTemplate, findSlCustomer, getSetting, setSetting, slUserFor, knownSlUsers, slTagMap, separatePlanFilter } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const b = await req.json().catch(() => ({}));
  const apptId = String(b.appointmentID || '');
  if (!/^\d+$/.test(apptId) || !/^\d+$/.test(String(b.frCustomerId || '')) || !b.templateUuid)
    return NextResponse.json({ error: 'appointmentID, frCustomerId and templateUuid are required' }, { status: 400 });

  try {
    const full = await getTemplate(b.templateUuid);
    const isSep = await separatePlanFilter(full.name);
    const sepPlanUuids = new Set(full.plans.filter(p => isSep(p.name)).map(p => p.uuid));
    const tpl = { ...full, plans: full.plans.filter(p => !sepPlanUuids.has(p.uuid)), planUuids: full.planUuids.filter(u => !sepPlanUuids.has(u)) };
    const valid = new Map<string, any>();
    for (const p of tpl.plans) for (const it of p.items) valid.set(it.uuid, it);

    const { match } = await findSlCustomer(String(b.frCustomerId), String(b.customerName || ''));
    if (!match) return NextResponse.json({ error: 'This customer was not found in SmarterLaunch. Create them in SL (or sync from FieldRoutes), then try again.', code: 'NO_SL_CUSTOMER' }, { status: 404 });
    // "Prepared by" — SL requires a user on API-created proposals, and it's who gets PM credit.
    const pmName = String(b.pm || gate.user.pmName || '').trim();
    const manualUser = (await getSetting<Record<string, string>>('eb_sl_users_manual')) || {};
    const known = await knownSlUsers();
    const picked = known.find(u => u.uuid === b.preparedByUuid);
    const prep = picked ? { uuid: picked.uuid, tried: ['picked'] }
      : manualUser[pmName.toLowerCase()] ? { uuid: manualUser[pmName.toLowerCase()], tried: ['set by hand'] } : await slUserFor(pmName);
    const preparedByName = picked?.name || pmName;
    if (!prep.uuid) return NextResponse.json({ error: `Couldn't find ${pmName || 'this PM'} as a SmarterLaunch user (needed for "Prepared by"). Searched: ${prep.tried.join(' · ')}`, code: 'NO_SL_USER', pm: pmName }, { status: 400 });
    const locationUuid = match.locationUuid || tpl.companyLocationUuid || (await getSetting<string>(`sl_location_${b.office}`));
    if (!locationUuid) return NextResponse.json({ error: `No SmarterLaunch location for ${b.office}. An admin must set sl_location_${b.office}.` }, { status: 400 });

    // How SmarterLaunch stores customer choices (confirmed by diffing a proposal edited in the SL app):
    //   lockedPricingGroups       = REQUIRED items (customer can't remove)
    //   recommendedPricingGroups  = OPTIONS (included and priced, but the customer can toggle them off)
    //   customerUnselectedPrices  = everything NOT included (if left empty on create, SL unselects every item -> $0)
    // Guarantee tiers stay unselected for the customer to pick, as SL does.
    const options = new Set<string>((b.options || []).filter((u: string) => valid.has(u)));
    const pgv: Record<string, any> = {};
    for (const p of tpl.plans) for (const it of p.items) pgv[it.uuid] = it.isGuarantee ? (it.defaultValue ?? true) : 0;
    const sentItems: string[] = [], optionNames: string[] = [];
    const locked: string[] = [], recommended: string[] = [];
    for (const [uuid, raw] of Object.entries(b.values || {})) {
      const it = valid.get(uuid); if (!it || it.isGuarantee) continue;
      const v = it.kind === 'check' ? (raw ? true : 0) : Math.max(0, Number(raw) || 0);
      pgv[uuid] = v;
      if (!v) continue;
      sentItems.push(it.name);
      if (options.has(uuid)) { recommended.push(uuid); optionNames.push(it.name); } else locked.push(uuid);
    }
    const included = new Set([...locked, ...recommended]);
    const unselected = [...valid.keys()].filter(u => !included.has(u));
    const proposalValues: any = {
      pricingGroupValues: pgv,
      lockedPricingGroups: locked,
      recommendedPricingGroups: recommended,
      customerUnselectedPrices: unselected,
    };
    const optionMode = 'recommended';

    const custom = (b.custom || []).filter((c: any) => c?.name).slice(0, 30);
    const lines = [
      `Built in the Critter Stop Hub Estimate Builder by ${gate.user.pmName || (gate.user as any).name || 'PM'}.`,
      custom.length ? `CUSTOM ITEMS (add in SL with price): ${custom.map((c: any) => `${c.name}${c.price ? ` — $${c.price}` : ' — price needed'}`).join('; ')}` : '',
      (b.review || []).length ? `NEEDS REVIEW: ${(b.review || []).slice(0, 20).join('; ')}` : '',
      b.notes ? `PM NOTES: ${String(b.notes).slice(0, 2000)}` : '',
    ].filter(Boolean);
    const description = lines.join('\n');

    // Tags (home stories / roof difficulty): only uuids we know are real SL tags
    const { map: tagMap } = await slTagMap();
    const knownTags = new Set(Object.values(tagMap));
    const tagUuids: string[] = (Array.isArray(b.tagUuids) ? b.tagUuids : []).filter((u: string) => knownTags.has(u));

    const draftKey = `eb_draft_${apptId}_${tpl.uuid}`;
    const legacy = await getSetting<any>(`eb_draft_${apptId}`);
    const prior = (await getSetting<any>(draftKey)) || (legacy && (!legacy.templateUuid || legacy.templateUuid === tpl.uuid) && legacy.template === tpl.name ? legacy : null);
    let proposalUuid: string | null = null, action = 'created';
    if (prior?.proposalUuid && !b.newDraft) {
      try {
        await sl('PATCH', `/proposals/${prior.proposalUuid}`, { description, proposal_values: proposalValues, tag_uuids: tagUuids, settings: { is_allow_customer_toggle_price: true } });
        proposalUuid = prior.proposalUuid; action = 'updated';
      } catch (e: any) { if (e?.status === 429) throw e; /* fall through to a new draft */ }
    }
    if (!proposalUuid) {
      const body = {
        title: `${b.customerName || match.name} — ${tpl.name}`,
        description,
        company_location_uuid: locationUuid,
        customer_uuid: match.customerUuid,
        ...(match.addressUuid ? { customer_address_uuid: match.addressUuid } : {}),
        user_uuid: prep.uuid,
        proposal_template_uuid: tpl.uuid,
        service_plan_uuids: tpl.planUuids,
        status_uuid: '',
        proposal_values: proposalValues,
        // "Allow customer to toggle pricing options" (template default is off) so Recommended items can be removed by the customer
        settings: { is_allow_customer_toggle_price: true },
        tag_uuids: tagUuids,
        metadata: { source: 'critterstop_hub_estimate_builder', fr_appointment_id: apptId, fr_customer_id: String(b.frCustomerId) },
      };
      const j = await sl('POST', '/proposals', body);
      proposalUuid = j?.data?.uuid || j?.uuid || null;
      if (!proposalUuid) return NextResponse.json({ error: 'SmarterLaunch did not return the new proposal', sl: j }, { status: 502 });
    }
    const urlTpl = (await getSetting<string>('sl_app_proposal_url')) || 'https://app.smarterlaunch.com/dashboard/proposals/{uuid}/edit';
    const url = urlTpl.replace('{uuid}', proposalUuid);
    const record = {
      proposalUuid, url, templateUuid: tpl.uuid, at: new Date().toISOString(), by: gate.user.pmName || gate.user.id, office: b.office,
      frCustomerId: String(b.frCustomerId), template: tpl.name, preparedBy: preparedByName, items: sentItems.length, options: optionNames.length,
      custom: custom.length, tags: tagUuids.length, elapsedSec: Number(b.elapsedSec) || null, action,
    };
    await setSetting(draftKey, record);
    await setSetting(`eb_draft_${apptId}`, record); // latest draft for this inspection (list status)
    return NextResponse.json({ ok: true, ...record, optionMode, review: b.review || [] });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e), sl: e instanceof SlError ? e.body : undefined }, { status: e instanceof SlError ? 502 : 500 });
  }
}
