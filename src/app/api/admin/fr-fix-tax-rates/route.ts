// Admin: BATCH fix customers whose FR taxRate was entered as a percent (8.25 = 825%) instead of a decimal.
// Someone changed the default from 0.0825 to 8.25, so every customer created after that got 825%.
// Rules (safe by design):
//   • only touches a customer whose taxRate > 1; sets it to `rate` (default 0.0825); verifies by re-read
//   • invoices with taxRate > 1: UNPAID (balance > 0) or $0 total -> fixed + verified;
//     PAID invoices with taxRate > 1 are NOT changed, only reported (tax may already have been collected)
//   • runs in the background (waitUntil); results saved and shown by &status=1
//
//   DRY RUN: /api/admin/fr-fix-tax-rates?token=critterstop2026&ids=53740,53744,...            (read-only)
//   APPLY:   /api/admin/fr-fix-tax-rates?token=critterstop2026&ids=53740,53744,...&confirm=1
//   STATUS:  /api/admin/fr-fix-tax-rates?token=critterstop2026&status=1
import { NextRequest, NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { prisma } from '@/lib/prisma';
import { FR_OFFICES } from '@/lib/helcimBridge';

export const dynamic = 'force-dynamic';
export const maxDuration = 800;
const FR = 'https://critterstoppest.fieldroutes.com/api';
const KEY = 'fr_tax_fix_last';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function fr(url: string, init?: RequestInit) {
  for (let i = 0; i < 3; i++) {
    await sleep(1100); // FR ~60/min
    try { const r = await fetch(url, init); const j: any = await r.json(); if (j?.success === false && /limit/i.test(String(j?.errorMessage))) { await sleep(15000); continue; } return j; }
    catch { await sleep(3000); }
  }
  return null;
}
const save = async (v: any) => { const s = JSON.stringify(v); await prisma.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: s }, update: { value: s } }).catch(() => {}); };

async function run(ids: string[], rate: number, apply: boolean) {
  const startedAt = new Date().toISOString();
  const out: any = { mode: apply ? 'APPLY' : 'DRY RUN', rate, startedAt, running: true, requested: ids.length, customers: [] as any[], paidInvoicesNotChanged: [] as any[], notFound: [] as string[] };
  await save(out);
  const found = new Set<string>();
  for (const office of Object.keys(FR_OFFICES)) {
    const cfg = (FR_OFFICES as any)[office]; if (!cfg?.key) continue;
    const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
    const want = ids.filter(i => !found.has(i)); if (!want.length) break;
    const idp = (a: string[]) => (a.length === 1 ? [a[0], a[0]] : a).join(',');
    const cj = await fr(`${FR}/customer/get?customerIDs=${idp(want)}&${auth}`);
    const custs: any[] = (cj?.customers || []).filter((c: any) => want.includes(String(c.customerID)) && String(c.officeID) === String(cfg.officeId));
    if (!custs.length) continue;
    custs.forEach(c => found.add(String(c.customerID)));
    const cids = custs.map(c => String(c.customerID));
    // invoices for all of them in one search + batched gets
    const ts = await fr(`${FR}/ticket/search?customerIDs=${cids.join(',')}&${auth}`);
    const tIds: string[] = (ts?.ticketIDs || []).map(String);
    const tickets: any[] = [];
    for (let i = 0; i < tIds.length; i += 100) {
      const g = await fr(`${FR}/ticket/get?ticketIDs=${idp(tIds.slice(i, i + 100))}&${auth}`);
      tickets.push(...(g?.tickets || []));
    }
    for (const c of custs) {
      const cid = String(c.customerID);
      const row: any = { office, customerID: cid, name: `${c.fname || ''} ${c.lname || ''}`.trim() || c.companyName, before: c.taxRate };
      const bad = tickets.filter(t => String(t.customerID) === cid && Number(t.taxRate) > 1);
      const fixable = bad.filter(t => Number(t.balance) > 0 || Number(t.total) === 0);
      const paid = bad.filter(t => !(Number(t.balance) > 0 || Number(t.total) === 0));
      paid.forEach(t => out.paidInvoicesNotChanged.push({ office, customerID: cid, ticketID: t.ticketID, taxRate: t.taxRate, subTotal: t.subTotal, taxAmount: t.taxAmount, total: t.total, balance: t.balance }));
      row.invoices = fixable.map(t => ({ ticketID: String(t.ticketID), before: t.taxRate, subTotal: t.subTotal, taxAmountBefore: t.taxAmount, totalBefore: t.total, balanceBefore: t.balance }));
      if (Number(c.taxRate) <= 1) row.action = 'skip — rate already a decimal';
      else row.action = apply ? 'fix' : 'would fix';
      if (apply && Number(c.taxRate) > 1) {
        const u = await fr(`${FR}/customer/update?${auth}&customerID=${cid}&taxRate=${rate}`, { method: 'POST' });
        const a = await fr(`${FR}/customer/get?customerIDs=${cid},${cid}&${auth}`);
        const after = (a?.customers || []).find((x: any) => String(x.customerID) === cid);
        row.after = after?.taxRate; row.verified = !!after && Math.abs(Number(after.taxRate) - rate) < 1e-6;
        if (!row.verified) row.frError = u?.errorMessage || null;
      }
      if (apply) {
        for (const inv of row.invoices) {
          const u = await fr(`${FR}/ticket/update?${auth}&ticketID=${inv.ticketID}&taxRate=${rate}`, { method: 'POST' });
          const g = await fr(`${FR}/ticket/get?ticketIDs=${inv.ticketID},${inv.ticketID}&${auth}`);
          const t = (g?.tickets || []).find((x: any) => String(x.ticketID) === inv.ticketID);
          inv.after = t?.taxRate; inv.verified = !!t && Math.abs(Number(t.taxRate) - rate) < 1e-6;
          inv.taxAmountAfter = t?.taxAmount; inv.totalAfter = t?.total; inv.balanceAfter = t?.balance;
          if (!inv.verified) inv.frError = u?.errorMessage || null;
        }
      }
      out.customers.push(row);
      await save(out);
    }
  }
  out.notFound = ids.filter(i => !found.has(i));
  const cs = out.customers;
  out.summary = {
    customersFound: cs.length, notFound: out.notFound.length,
    customersWithBadRate: cs.filter((r: any) => Number(r.before) > 1).length,
    customersFixedVerified: cs.filter((r: any) => r.verified).length,
    customersFailed: apply ? cs.filter((r: any) => Number(r.before) > 1 && !r.verified).length : null,
    invoicesToFix: cs.reduce((s: number, r: any) => s + r.invoices.length, 0),
    invoicesFixedVerified: cs.reduce((s: number, r: any) => s + r.invoices.filter((i: any) => i.verified).length, 0),
    paidInvoicesWithBadRate_notChanged: out.paidInvoicesNotChanged.length,
  };
  out.running = false; out.finishedAt = new Date().toISOString();
  await save(out);
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (sp.get('status') === '1') {
    const s = await prisma.appSetting.findUnique({ where: { key: KEY } }).catch(() => null);
    return NextResponse.json(s ? JSON.parse(s.value) : { none: true });
  }
  const ids = [...new Set((sp.get('ids') || '').split(/[\s,]+/).filter(x => /^\d+$/.test(x)))];
  const rate = sp.get('rate') ? parseFloat(sp.get('rate')!) : 0.0825;
  if (!ids.length) return NextResponse.json({ error: 'ids required (comma-separated FR customer IDs)' }, { status: 400 });
  if (!(rate >= 0 && rate < 0.2)) return NextResponse.json({ error: 'rate must be a decimal (0.0825 = 8.25%)' }, { status: 400 });
  const prev = await prisma.appSetting.findUnique({ where: { key: KEY } }).catch(() => null);
  if (prev && JSON.parse(prev.value)?.running && Date.now() - Date.parse(JSON.parse(prev.value).startedAt) < 15 * 60000) return NextResponse.json({ error: 'a run is already in progress — check &status=1' }, { status: 409 });
  const apply = sp.get('confirm') === '1';
  waitUntil(run(ids, rate, apply));
  return NextResponse.json({ started: true, mode: apply ? 'APPLY' : 'DRY RUN', customers: ids.length, rate, status: '/api/admin/fr-fix-tax-rates?token=critterstop2026&status=1' });
}
