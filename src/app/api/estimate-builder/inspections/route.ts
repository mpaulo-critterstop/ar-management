// Estimate Builder: the signed-in PM's wildlife inspection appointments for a day, live from FieldRoutes.
//   GET /api/estimate-builder/inspections?date=YYYY-MM-DD[&pm=<hub user id>]   (pm: Admin/Manager only)
import { NextRequest, NextResponse } from 'next/server';
import { guardModule } from '@/lib/guard';
import { prisma } from '@/lib/prisma';
import { FR_OFFICES } from '@/lib/helcimBridge';
import { getSetting, setSetting } from '@/lib/smarterlaunch';
import { centralDateStr } from '@/lib/arDates';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const FR = 'https://critterstoppest.fieldroutes.com/api';
// Same wildlife-inspection appointment types the Leads sync uses.
const WILDLIFE_INSPECTION_IDS = new Set(['645', '1037', '884', '722', '544', '619']);
const idp = (a: any[]) => (a.length === 1 ? [a[0], a[0]] : a).join(',');
const get = (u: string) => fetch(u, { cache: 'no-store' }).then(r => r.json()).catch(() => null);
const to12 = (t: string | null | undefined) => {
  if (!t) return null; const [h, m] = String(t).split(':').map(Number);
  if (isNaN(h)) return null; return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

export async function GET(req: NextRequest) {
  const gate = await guardModule('estimate-builder');
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const sp = req.nextUrl.searchParams;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('date') || '') ? sp.get('date')! : centralDateStr();
  const isLead = ['Admin', 'Manager'].includes(String(gate.user.role));

  // Whose inspections: the signed-in user, or (leaders) a PM picked from the PM roster (Leads Tracker PMs).
  const me = await prisma.user.findUnique({ where: { id: gate.user.id }, select: { name: true, pmName: true, frEmployeeIds: true } });
  const roster = await prisma.pM.findMany({ where: { active: true }, select: { name: true }, orderBy: { name: 'asc' } }).catch(() => [] as { name: string }[]);
  const pms = isLead ? [...new Set(roster.map(p => p.name))].map(n => ({ id: n, name: n })) : [];
  const pickedName = isLead && sp.get('pm') ? sp.get('pm')! : null;
  const pmLabel = pickedName || me?.pmName || me?.name || '';
  const empIds = new Set<string>();
  if (pickedName) {
    const u = await prisma.user.findFirst({ where: { pmName: pickedName }, select: { frEmployeeIds: true } });
    (u?.frEmployeeIds || []).forEach(x => empIds.add(String(x)));
    (await frIdsForName(pickedName)).forEach(x => empIds.add(x));
  } else {
    (me?.frEmployeeIds || []).forEach(x => empIds.add(String(x)));
    if (!empIds.size && me?.pmName) (await frIdsForName(me.pmName)).forEach(x => empIds.add(x));
  }
  if (!empIds.size) {
    return NextResponse.json({ date, pm: pmLabel, pms, appointments: [],
      warning: pickedName ? `Couldn't find ${pickedName} as an active FieldRoutes employee.` : 'Your Hub login is not linked to a PM or FieldRoutes employee yet. Ask an admin to set your PM name in Users.' });
  }

  const out: any[] = [];
  const errors: string[] = [];
  await Promise.all(Object.entries(FR_OFFICES).map(async ([office, cfg]) => {
    if (!cfg.key) return;
    const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
    try {
      // Routes that day where this PM is the tech or an additional tech
      const rs: any = await get(`${FR}/route/search?dateStart=${date}&dateEnd=${date}&officeIDs=${cfg.officeId}&${auth}`);
      const myRoutes = new Set<string>();
      const rIds: any[] = rs?.routeIDs || [];
      for (let i = 0; i < rIds.length; i += 200) {
        const g: any = await get(`${FR}/route/get?routeIDs=${idp(rIds.slice(i, i + 200))}&${auth}`);
        for (const r of g?.routes || []) {
          const crew = [String(r.assignedTech), ...String(r.additionalTechs || '').split(',').map((x: string) => x.trim())];
          if (crew.some(c => empIds.has(c))) myRoutes.add(String(r.routeID));
        }
      }
      const as: any = await get(`${FR}/appointment/search?dateStart=${date}&dateEnd=${date}&officeIDs=${cfg.officeId}&${auth}`);
      const aIds: any[] = as?.appointmentIDs || [];
      const appts: any[] = [];
      for (let i = 0; i < aIds.length; i += 500) {
        const g: any = await get(`${FR}/appointment/get?appointmentIDs=${idp(aIds.slice(i, i + 500))}&${auth}`);
        appts.push(...(g?.appointments || []));
      }
      const mine = appts.filter(a =>
        WILDLIFE_INSPECTION_IDS.has(String(a.type)) && String(a.status) !== '-1' && String(a.date).slice(0, 10) === date &&
        (myRoutes.has(String(a.routeID)) || empIds.has(String(a.servicedBy)) || empIds.has(String(a.employeeID))));
      if (!mine.length) return;
      const cIds = [...new Set(mine.map(a => String(a.customerID)))];
      const cm = new Map<string, any>();
      for (let i = 0; i < cIds.length; i += 200) {
        const g: any = await get(`${FR}/customer/get?customerIDs=${idp(cIds.slice(i, i + 200))}&${auth}`);
        (g?.customers || []).forEach((c: any) => cm.set(String(c.customerID), c));
      }
      for (const a of mine) {
        const c = cm.get(String(a.customerID)) || {};
        const draft = await getSetting<any>(`eb_draft_${a.appointmentID}`);
        out.push({
          office, pm: pmLabel, appointmentID: String(a.appointmentID), frCustomerId: String(a.customerID),
          name: `${c.fname || ''} ${c.lname || ''}`.trim() || c.companyName || `Customer ${a.customerID}`,
          address: [c.address, c.city].filter(Boolean).join(', '), email: c.email || null,
          start: a.start || null, time: to12(a.start) || 'Anytime', typeName: a.serviceType || a.type,
          status: String(a.status) === '1' ? 'completed' : 'scheduled',
          draft: draft ? { proposalUuid: draft.proposalUuid, at: draft.at, url: `https://app.smarterlaunch.com/dashboard/proposals/${draft.proposalUuid}/edit`, template: draft.template } : null,
        });
      }
    } catch (e: any) { errors.push(`${office}: ${e?.message || e}`); }
  }));
  out.sort((a, b) => String(a.start || '99').localeCompare(String(b.start || '99')));
  return NextResponse.json({ date, pm: pmLabel, pms, appointments: out, errors: errors.length ? errors : undefined });
}

/** FieldRoutes employee IDs (all offices) whose name matches a PM name. Cached 7 days. */
async function frIdsForName(name: string): Promise<string[]> {
  const key = `eb_fr_emp_${name.toLowerCase().replace(/\s+/g, '_')}`;
  const c = await getSetting<{ at: number; ids: string[] }>(key);
  if (c && Date.now() - c.at < 7 * 86400_000) return c.ids;
  const want = name.toLowerCase().trim();
  const wantLast = want.split(/\s+/).pop() || '';
  const wantFirst = want.split(/\s+/)[0] || '';
  const ids: string[] = [];
  await Promise.all(Object.values(FR_OFFICES).map(async cfg => {
    if (!cfg.key) return;
    const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
    const s: any = await get(`${FR}/employee/search?active=1&officeIDs=${cfg.officeId}&${auth}`);
    const eIds: any[] = s?.employeeIDs || [];
    for (let i = 0; i < eIds.length; i += 200) {
      const g: any = await get(`${FR}/employee/get?employeeIDs=${idp(eIds.slice(i, i + 200))}&${auth}`);
      for (const e of g?.employees || []) {
        const full = `${e.fname || ''} ${e.lname || ''}`.toLowerCase().trim();
        const ln = String(e.lname || '').toLowerCase().trim(), fn = String(e.fname || '').toLowerCase().trim();
        if (full === want || (ln === wantLast && fn.startsWith(wantFirst.slice(0, 3)))) ids.push(String(e.employeeID));
      }
    }
  }));
  const uniq = [...new Set(ids)];
  if (uniq.length) await setSetting(key, { at: Date.now(), ids: uniq });
  return uniq;
}
