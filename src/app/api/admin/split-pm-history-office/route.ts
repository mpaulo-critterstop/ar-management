// Admin: split a PM's frozen KPI history across two offices at a transfer cutoff, by re-scoping the
// pre-cutoff rows to a distinct "phantom" PM name and adding a roster row for it in the prior office.
//
// Why a phantom NAME (not just a second roster row with the same name): the KPI table (/api/kpi/leads)
// matches each PM's frozen months from kpi_history by scope == pm.name, and derives office from the PM
// roster. Two roster rows both named "Jordan Price" would each pull his ENTIRE history (double-count),
// so the pre-cutoff slice needs its own scope string, and a roster row whose name equals that scope.
//
// Cumulatives/office totals are computed live in /api/kpi/leads from these rows + the roster office map,
// so they recalculate automatically once the re-scope + roster row are in place — nothing stored to fix.
//
// Fully reversible: re-run with from/to swapped (pm=<phantom> ... phantom=<original>) and delete the row.
//
//   PREVIEW: /api/admin/split-pm-history-office?token=critterstop2026&pm=Jordan Price&toOffice=DFW&beforeMonth=2025-12
//   APPLY:   ...&apply=1
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const session = await getServerSession(authOptions);
  const tokenOk = sp.get('token') === 'critterstop2026';
  if (!session && !tokenOk) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session && (session.user as any)?.role !== 'Admin' && !tokenOk) return NextResponse.json({ error: 'Admin only' }, { status: 403 });

  const pm = (sp.get('pm') || '').trim();                 // existing scope / pmName, e.g. "Jordan Price"
  const toOffice = (sp.get('toOffice') || '').trim();     // office the pre-cutoff slice belongs to, e.g. "DFW"
  const beforeMonth = (sp.get('beforeMonth') || '').trim(); // "YYYY-MM"; rows strictly before this move
  const phantom = (sp.get('phantom') || (pm && toOffice ? `${pm} (${toOffice})` : '')).trim();
  const apply = sp.get('apply') === '1';

  if (!pm || !toOffice || !beforeMonth) {
    return NextResponse.json({ error: 'pm, toOffice, and beforeMonth (YYYY-MM) are required' }, { status: 400 });
  }
  if (!/^\d{4}-\d{2}$/.test(beforeMonth)) {
    return NextResponse.json({ error: `beforeMonth must be YYYY-MM, got "${beforeMonth}"` }, { status: 400 });
  }
  const weeklyCutoff = `${beforeMonth}-01`; // weekly periodKey is 'YYYY-MM-DD'; ISO strings sort lexically

  // All of this PM's frozen rows (monthly + weekly), by scope.
  const rows = await prisma.kpiHistory.findMany({ where: { scope: pm } });
  const monthlyMove = rows.filter(h => h.period === 'monthly' && h.periodKey < beforeMonth);
  const weeklyMove = rows.filter(h => h.period === 'weekly' && h.periodKey < weeklyCutoff);
  const monthlyStay = rows.filter(h => h.period === 'monthly' && h.periodKey >= beforeMonth);
  const weeklyStay = rows.filter(h => h.period === 'weekly' && h.periodKey >= weeklyCutoff);

  const pk = (arr: any[]) => arr.map(h => h.periodKey).sort();
  const sumBooked = (arr: any[]) => Number(arr.reduce((s, h) => s + (h.booked || 0), 0).toFixed(2));

  // Current roster office(s) for this name, and whether the phantom already exists.
  const rosterForPm = await prisma.pM.findMany({ where: { name: pm } });
  const phantomRoster = await prisma.pM.findFirst({ where: { name: phantom, office: toOffice } });
  // Collision guard: would any moved row clash with an existing phantom-scope row on (period, periodKey)?
  const existingPhantomRows = await prisma.kpiHistory.findMany({ where: { scope: phantom }, select: { period: true, periodKey: true } });
  const phantomKeys = new Set(existingPhantomRows.map(r => `${r.period}|${r.periodKey}`));
  const collisions = [...monthlyMove, ...weeklyMove].filter(h => phantomKeys.has(`${h.period}|${h.periodKey}`)).map(h => `${h.period}|${h.periodKey}`);

  const summary = {
    pm, phantom, toOffice,
    cutoff: { beforeMonth, weeklyCutoff, rule: `move rows strictly before ${beforeMonth}` },
    currentRosterOfficesForPm: rosterForPm.map(r => r.office),
    phantomRosterExists: !!phantomRoster,
    monthlyToMove: { count: monthlyMove.length, periodKeys: pk(monthlyMove), bookedSum: sumBooked(monthlyMove) },
    weeklyToMove: { count: weeklyMove.length, periodKeyRange: weeklyMove.length ? `${pk(weeklyMove)[0]} … ${pk(weeklyMove).slice(-1)[0]}` : null },
    stayingUnderOriginal: { monthly: monthlyStay.length, monthlyPeriodKeys: pk(monthlyStay), weekly: weeklyStay.length },
    collisions,
  };

  if (collisions.length) {
    return NextResponse.json({ mode: 'BLOCKED', reason: 'Phantom scope already has rows for these period/periodKeys — resolve before applying.', ...summary }, { status: 409 });
  }

  if (!apply) {
    return NextResponse.json({
      mode: 'PREVIEW — no changes made. Add &apply=1 to execute.',
      willDo: [
        `Re-scope ${monthlyMove.length} monthly + ${weeklyMove.length} weekly kpi_history rows from "${pm}" to "${phantom}"`,
        phantomRoster ? `Roster row "${phantom}" (${toOffice}) already exists — leave as is` : `Create roster row "${phantom}" → ${toOffice} (active)`,
        'Cumulatives + office totals recompute automatically in the KPI table.',
      ],
      ...summary,
    });
  }

  // APPLY — re-scope the pre-cutoff rows, then ensure the phantom roster row exists.
  const moveIds = [...monthlyMove, ...weeklyMove].map(h => h.id);
  let rescoped = 0;
  for (let i = 0; i < moveIds.length; i += 200) {
    const res = await prisma.kpiHistory.updateMany({ where: { id: { in: moveIds.slice(i, i + 200) } }, data: { scope: phantom } });
    rescoped += res.count;
  }
  let rosterCreated = false;
  if (!phantomRoster) {
    await prisma.pM.create({ data: { name: phantom, office: toOffice, active: true } });
    rosterCreated = true;
  }

  return NextResponse.json({
    mode: 'APPLIED',
    rescopedRows: rescoped,
    rosterCreated,
    note: 'Reload the KPI/Leads Tracker — ATX "Jordan Price" now excludes the moved months; "' + phantom + '" appears under ' + toOffice + '. Cumulatives recomputed live.',
    ...summary,
  });
}
