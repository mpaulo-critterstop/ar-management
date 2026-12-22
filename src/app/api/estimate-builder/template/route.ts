// Estimate Builder: templates and their line items, live from SmarterLaunch (cached 12 h).
//   GET ?list=1                       -> templates offered
//   GET ?uuid=<template>[&refresh=1]  -> plans + items for that template
//   GET ?uuid=<template>&ref=<proposal uuid>  (Admin) -> register a proposal of that template to read its structure from
import { NextRequest, NextResponse } from 'next/server';
import { guardModule } from '@/lib/guard';
import { getTemplate, listTemplates, SlError, sl, addTemplate, setSetting, getSetting, separatePlanFilter, isForeverHome } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const sp = req.nextUrl.searchParams;
  const isAdmin = ['Admin', 'Manager'].includes(String(gate.user.role));
  // Admin: add a template from any proposal made from it (SL has no template list endpoint)
  const addFrom = isAdmin ? (sp.get('addFrom') || '').match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0] : undefined;
  if (addFrom) {
    try {
      const d = (await sl('GET', `/proposals/${addFrom}`))?.data || {};
      const pt = d.proposal_template || {};
      const tplUuid = pt.uuid || d.proposal_template_uuid;
      if (!tplUuid) return NextResponse.json({ error: 'That proposal has no template' }, { status: 400 });
      const name = String(pt.title || pt.name || 'Template').replace(/^Critter Stop\s*-\s*/i, '').trim();
      await addTemplate(tplUuid, name);
      if (!(await getSetting(`eb_tpl_ref_${tplUuid}`))) await setSetting(`eb_tpl_ref_${tplUuid}`, addFrom);
      return NextResponse.json({ added: { uuid: tplUuid, name }, templates: await listTemplates() });
    } catch (e: any) { return NextResponse.json({ error: String(e?.message || e) }, { status: 502 }); }
  }
  if (sp.get('list') === '1' || !sp.get('uuid')) {
    const templates = await listTemplates();
    return NextResponse.json({ templates, foreverHome: templates.find(t => isForeverHome(t.name)) || null });
  }
  const ref = isAdmin ? (sp.get('ref') || '').match(/[0-9a-f-]{36}/i)?.[0] : undefined;
  try {
    const tpl = await getTemplate(sp.get('uuid')!, { refresh: sp.get('refresh') === '1', refProposal: ref });
    // Rodent Bundle / The Defender / The Shield are sold on their own Forever Home Protection proposal
    const isSep = await separatePlanFilter(tpl.name);
    const separated = tpl.plans.filter(p => isSep(p.name)).map(p => p.name);
    const shown = { ...tpl, plans: tpl.plans.filter(p => !isSep(p.name)) };
    return NextResponse.json({ template: shown, separatedPlans: separated });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: e instanceof SlError ? 502 : 500 });
  }
}
