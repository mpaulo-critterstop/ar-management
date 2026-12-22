// Estimate Builder: templates and their line items, live from SmarterLaunch (cached 12 h).
//   GET ?list=1                       -> templates offered
//   GET ?uuid=<template>[&refresh=1]  -> plans + items for that template
//   GET ?uuid=<template>&ref=<proposal uuid>  (Admin) -> register a proposal of that template to read its structure from
import { NextRequest, NextResponse } from 'next/server';
import { guardModule } from '@/lib/guard';
import { getTemplate, listTemplates, SlError, sl, addTemplate, resetTemplates, setSetting, getSetting, separatePlanFilter, isForeverHome } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const sp = req.nextUrl.searchParams;
  const isAdmin = ['Admin', 'Manager'].includes(String(gate.user.role));
  // Admin: start the list over (company-wide Permanent Rodent Solution + Forever Home Protection only)
  if (isAdmin && sp.get('resetTemplates') === '1') { await resetTemplates(); return NextResponse.json({ reset: true, templates: await listTemplates() }); }
  // Admin: add a template from any proposal made from it (SL has no template list endpoint)
  const addFrom = isAdmin ? (sp.get('addFrom') || '').match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0] : undefined;
  if (addFrom) {
    try {
      const d = (await sl('GET', `/proposals/${addFrom}`))?.data || {};
      const pt = d.proposal_template || {};
      const tplUuid = pt.uuid || d.proposal_template_uuid;
      if (!tplUuid) return NextResponse.json({ error: 'That proposal has no template' }, { status: 400 });
      const name = (sp.get('name') || '').trim() || String(pt.title || pt.name || 'Template').replace(/^Critter Stop\s*-\s*/i, '').trim();
      await addTemplate(tplUuid, name, (sp.get('office') || '').trim() || null);
      await setSetting(`eb_tpl_ref_${tplUuid}`, addFrom);
      await setSetting(`eb_tpl_cache_v3_${tplUuid}`, { at: 0 });
      return NextResponse.json({ added: { uuid: tplUuid, name }, templates: await listTemplates() });
    } catch (e: any) { return NextResponse.json({ error: String(e?.message || e) }, { status: 502 }); }
  }
  // Admin: add a template straight from its SL link/uuid (name + office given, since SL can't read templates)
  const addTpl = isAdmin ? (sp.get('addTemplate') || '').match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0] : undefined;
  if (addTpl) {
    const name = (sp.get('name') || '').trim() || `Template ${addTpl.slice(0, 8)}`;
    const office = (sp.get('office') || '').trim() || null;
    await addTemplate(addTpl, name, office);
    return NextResponse.json({ added: { uuid: addTpl, name, office }, templates: await listTemplates(),
      note: 'Line items are learned from a proposal made from this template: one is found automatically when available, otherwise paste one in the builder.' });
  }
  if (sp.get('list') === '1' || !sp.get('uuid')) {
    const templates = await listTemplates();
    return NextResponse.json({ templates, foreverHome: templates.find(t => isForeverHome(t.name) && !t.office) || templates.find(t => isForeverHome(t.name)) || null });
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
