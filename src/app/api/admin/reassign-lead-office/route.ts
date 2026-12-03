// Admin: re-attribute a PM's IMPORTED (csv_) Leads from one office to another, split by a date cutoff.
// Use case: a PM transferred offices (e.g. Jordan Price DFW -> ATX mid-Dec 2025), but the sheet import
// stamped ALL of their historical rows with their CURRENT office. This moves the pre-transfer portion
// back to the office they were actually in, so the Leads Tracker shows the right office per period.
//
// SAFE BY DEFAULT: dry-run preview unless &apply=1. Restricted to imported rows (externalId LIKE 'csv_%')
// unless &importedOnly=0 — the live FR sync keys off numeric appointment IDs and never touches csv_ rows,
// so a re-stamp of imported rows is durable (won't get flipped back on the next sync).
//
//   PREVIEW: /api/admin/reassign-lead-office?token=critterstop2026&pm=Jordan Price&from=ATX&to=DFW&before=2025-12-15
//   APPLY:   ...&apply=1
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

function ym(d: Date | null): string {
  if (!d) return 'no-date';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit' }).format(d);
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const session = await getServerSession(authOptions);
  const tokenOk = sp.get('token') === 'critterstop2026';
  if (!session && !tokenOk) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session && (session.user as any)?.role !== 'Admin' && !tokenOk) return NextResponse.json({ error: 'Admin only' }, { status: 403 });

  const pm = (sp.get('pm') || '').trim();
  const from = (sp.get('from') || '').trim();
  const to = (sp.get('to') || '').trim();
  const before = sp.get('before');           // inspectionDate < before  (exclusive)
  const after = sp.get('after');             // inspectionDate >= after   (inclusive)
  const importedOnly = sp.get('importedOnly') !== '0';
  const apply = sp.get('apply') === '1';

  if (!pm || !from || !to) {
    return NextResponse.json({ error: 'pm, from, and to are required (e.g. pm=Jordan Price&from=ATX&to=DFW&before=2025-12-15)' }, { status: 400 });
  }
  const beforeDate = before ? new Date(before) : null;
  const afterDate = after ? new Date(after) : null;
  if (before && isNaN(beforeDate!.getTime())) return NextResponse.json({ error: `bad before date: ${before}` }, { status: 400 });
  if (after && isNaN(afterDate!.getTime())) return NextResponse.json({ error: `bad after date: ${after}` }, { status: 400 });

  // Pull this PM's leads (case-insensitive name match), imported-only by default.
  const rows = await prisma.lead.findMany({
    where: {
      pmName: { contains: pm, mode: 'insensitive' },
      ...(importedOnly ? { externalId: { startsWith: 'csv_' } } : {}),
    },
    select: { id: true, externalId: true, office: true, pmName: true, inspectionDate: true, amount: true, status: true },
  });

  // Distinct matched names + whole-picture distribution (office x month) so the caller can confirm
  // the transfer boundary before applying.
  const matchedNames = [...new Set(rows.map(r => r.pmName || '(null)'))].sort();
  const dist: Record<string, number> = {};
  for (const r of rows) {
    const k = `${r.office} | ${ym(r.inspectionDate as Date | null)}`;
    dist[k] = (dist[k] || 0) + 1;
  }
  const fullDistribution = Object.fromEntries(Object.entries(dist).sort(([a], [b]) => a.localeCompare(b)));

  // The rows that WOULD move: office=from, matching the date window.
  const targeted = rows.filter(r => {
    if (r.office !== from) return false;
    const d = r.inspectionDate ? new Date(r.inspectionDate) : null;
    if (beforeDate) { if (!d || d >= beforeDate) return false; }
    if (afterDate) { if (!d || d < afterDate) return false; }
    return true;
  });
  const skippedNullDate = rows.filter(r => r.office === from && !r.inspectionDate && (beforeDate || afterDate)).length;

  const targetedByMonth: Record<string, { count: number; amount: number }> = {};
  for (const r of targeted) {
    const k = ym(r.inspectionDate as Date | null);
    if (!targetedByMonth[k]) targetedByMonth[k] = { count: 0, amount: 0 };
    targetedByMonth[k].count += 1;
    targetedByMonth[k].amount += Number(r.amount || 0);
  }

  const summary = {
    pmQuery: pm,
    matchedNames,
    from, to,
    window: { before: before || null, after: after || null },
    importedOnly,
    totalRowsForPm: rows.length,
    fullDistribution,
    targetedCount: targeted.length,
    targetedByMonth: Object.fromEntries(Object.entries(targetedByMonth).sort(([a], [b]) => a.localeCompare(b))),
    skippedNullDate,
    sample: targeted.slice(0, 10).map(r => ({ externalId: r.externalId, inspectionDate: r.inspectionDate, status: r.status, amount: r.amount })),
  };

  if (!apply) {
    return NextResponse.json({ mode: 'PREVIEW — no changes made. Add &apply=1 to move these rows.', ...summary });
  }

  if (targeted.length === 0) {
    return NextResponse.json({ mode: 'APPLIED', updated: 0, note: 'Nothing matched the filter — no rows changed.', ...summary });
  }

  const ids = targeted.map(r => r.id);
  let updated = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const res = await prisma.lead.updateMany({ where: { id: { in: ids.slice(i, i + 200) } }, data: { office: to } });
    updated += res.count;
  }

  return NextResponse.json({ mode: 'APPLIED', updated, movedFrom: from, movedTo: to, ...summary });
}
