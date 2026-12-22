// Estimate Builder: templates and their line items, live from SmarterLaunch (cached 12 h).
//   GET ?list=1                       -> templates offered
//   GET ?uuid=<template>[&refresh=1]  -> plans + items for that template
//   GET ?uuid=<template>&ref=<proposal uuid>  (Admin) -> register a proposal of that template to read its structure from
import { NextRequest, NextResponse } from 'next/server';
import { guardModule } from '@/lib/guard';
import { getTemplate, listTemplates, SlError } from '@/lib/smarterlaunch';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const sp = req.nextUrl.searchParams;
  if (sp.get('list') === '1' || !sp.get('uuid')) return NextResponse.json({ templates: await listTemplates() });
  const isAdmin = ['Admin', 'Manager'].includes(String(gate.user.role));
  const ref = isAdmin ? (sp.get('ref') || '').match(/[0-9a-f-]{36}/i)?.[0] : undefined;
  try {
    const tpl = await getTemplate(sp.get('uuid')!, { refresh: sp.get('refresh') === '1', refProposal: ref });
    return NextResponse.json({ template: tpl });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: e instanceof SlError ? 502 : 500 });
  }
}
