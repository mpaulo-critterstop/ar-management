// READ-ONLY: a tech's Bouncie GPS day next to the FR route(s) they were on.
// Finds every FR route that day where the tech is the assigned tech OR an additional tech, lists the route's
// appointments (customer, FR check-in/out), and turns the tech's trips into a timeline of drives and stops,
// each stop labeled with the route customer / shop it was parked at. With compare=1 (default) it also does
// the same for the route's assigned tech, so "rode along" vs "drove separately" is visible.
//   /api/debug/gps-day?token=critterstop2026&fr=10948&date=2026-12-07[&compare=0]
//   (or &tech=<Hub techId> / &name=Adrian Leal instead of &fr)
export const maxDuration = 60;
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { FR_OFFICES } from '@/lib/helcimBridge';

const FR = 'https://critterstoppest.fieldroutes.com/api';
const BOUNCIE = 'https://api.bouncie.dev/v1';
const TZ = 'America/Chicago';
const SHOPS = [
  { name: 'Southlake HQ', lat: 32.9244, lng: -97.1252 },
  { name: 'Control Source', lat: 33.0417197, lng: -96.9918763 },
  { name: 'Richardson shop', lat: 32.9581813, lng: -96.7170318 },
];
const hav = (a: number, b: number, c: number, d: number) => {
  const R = 6371000, r = (x: number) => x * Math.PI / 180;
  const x = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
};
const t = (iso: any) => iso ? new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) : null;
const mins = (a: any, b: any) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000);

async function bouncieToken(): Promise<string> {
  const get = (k: string) => prisma.appSetting.findUnique({ where: { key: k } });
  const [tok, exp, ref] = await Promise.all([get('bouncie_access_token'), get('bouncie_token_expires_at'), get('bouncie_refresh_token')]);
  if (!tok || !ref) throw new Error('Bouncie not connected');
  if (exp && new Date(exp.value).getTime() - Date.now() > 5 * 60000) return tok.value;
  const r = await fetch('https://auth.bouncie.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: 'critter-stop-', client_secret: process.env.BOUNCIE_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: ref.value }) });
  if (!r.ok) throw new Error('Bouncie token refresh failed ' + r.status);
  const j = await r.json();
  await Promise.all([
    prisma.appSetting.update({ where: { key: 'bouncie_access_token' }, data: { value: j.access_token } }),
    prisma.appSetting.update({ where: { key: 'bouncie_refresh_token' }, data: { value: j.refresh_token } }),
    prisma.appSetting.update({ where: { key: 'bouncie_token_expires_at' }, data: { value: new Date(Date.now() + (j.expires_in || 3600) * 1000).toISOString() } }),
  ]);
  return j.access_token;
}

async function techDay(tech: any, vehicles: any[], token: string, date: string, places: { label: string; lat: number; lng: number }[]) {
  const devId = tech.bouncieDevice?.deviceId, bName = tech.bouncieDevice?.bouncieName?.toLowerCase();
  const first = tech.name.split(' ')[0].toLowerCase(), last = tech.name.split(' ').pop()!.toLowerCase();
  const v = vehicles.find((x: any) => devId && x.imei === devId)
    || vehicles.find((x: any) => bName && (x.nickName || '').toLowerCase().includes(bName))
    || vehicles.find((x: any) => (x.nickName || '').toLowerCase().includes(last))
    || vehicles.find((x: any) => (x.nickName || '').toLowerCase().includes(first));
  if (!v) return { tech: tech.name, error: 'no Bouncie vehicle matched', mappedDevice: devId || null };
  const start = new Date(`${date}T06:00:00.000Z`), end = new Date(start.getTime() + 24 * 3600000); // Central day
  const u = new URL(`${BOUNCIE}/trips`);
  u.searchParams.set('imei', v.imei); u.searchParams.set('gps-format', 'geojson');
  u.searchParams.set('starts-after', start.toISOString()); u.searchParams.set('ends-before', end.toISOString());
  const r = await fetch(u.toString(), { headers: { Authorization: token } });
  if (!r.ok) return { tech: tech.name, vehicle: v.nickName, error: 'Bouncie trips ' + r.status };
  const trips: any[] = ((await r.json()) || []).sort((a: any, b: any) => +new Date(a.startTime) - +new Date(b.startTime));
  const label = (c: any) => {
    if (!c) return 'unknown';
    const [lng, lat] = c;
    const s = SHOPS.find(s => hav(lat, lng, s.lat, s.lng) <= 300); if (s) return s.name;
    const p = places.map(p => ({ p, d: hav(lat, lng, p.lat, p.lng) })).sort((a, b) => a.d - b.d)[0];
    if (p && p.d <= 250) return `${p.p.label} (${Math.round(p.d)} m)`;
    return `unlisted stop ${lat.toFixed(5)},${lng.toFixed(5)}`;
  };
  const timeline: any[] = [];
  trips.forEach((tr, i) => {
    const co = tr.gps?.coordinates || [];
    timeline.push({ type: 'drive', from: label(co[0]), to: label(co[co.length - 1]), start: t(tr.startTime), end: t(tr.endTime), minutes: mins(tr.startTime, tr.endTime), miles: Number(tr.distance || 0).toFixed(1), idleMin: tr.totalIdleDuration != null ? Math.round(tr.totalIdleDuration / 60) : null });
    const nx = trips[i + 1];
    if (nx) timeline.push({ type: 'stop', at: label(co[co.length - 1]), arrive: t(tr.endTime), leave: t(nx.startTime), minutes: mins(tr.endTime, nx.startTime) });
  });
  return {
    tech: tech.name, vehicle: v.nickName, imei: v.imei, trips: trips.length,
    firstMove: t(trips[0]?.startTime), lastStop: t(trips[trips.length - 1]?.endTime),
    totalMiles: trips.reduce((s, x) => s + Number(x.distance || 0), 0).toFixed(1),
    totalDriveMin: trips.reduce((s, x) => s + mins(x.startTime, x.endTime), 0),
    timeline,
  };
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const date = sp.get('date') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: 'date=YYYY-MM-DD required' }, { status: 400 });
  const frId = sp.get('fr'); const compare = sp.get('compare') !== '0';
  const sel = { id: true, techId: true, name: true, frEmployeeId: true, bouncieDevice: { select: { deviceId: true, bouncieName: true } } };
  const tech: any = frId ? await prisma.technician.findFirst({ where: { frEmployeeId: Number(frId) }, select: sel })
    : sp.get('tech') ? await prisma.technician.findFirst({ where: { techId: sp.get('tech')! }, select: sel })
    : await prisma.technician.findFirst({ where: { name: { contains: sp.get('name') || '~', mode: 'insensitive' } }, select: sel });
  const empId = frId || (tech?.frEmployeeId ? String(tech.frEmployeeId) : null);
  if (!empId) return NextResponse.json({ error: 'tech not found / no FR employee ID', tech });

  try {
    // 1) FR routes that day with this employee on them
    const routes: any[] = []; let officeUsed: string | null = null;
    for (const office of Object.keys(FR_OFFICES)) {
      const cfg = (FR_OFFICES as any)[office]; const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
      const s: any = await fetch(`${FR}/route/search?dateStart=${date}&dateEnd=${date}&${auth}`).then(r => r.json()).catch(() => null);
      const ids: any[] = s?.routeIDs || []; if (!ids.length) continue;
      const g: any = await fetch(`${FR}/route/get?routeIDs=${(ids.length === 1 ? [ids[0], ids[0]] : ids).join(',')}&${auth}`).then(r => r.json()).catch(() => null);
      for (const r of g?.routes || []) {
        const add = r.additionalTechs ? String(r.additionalTechs).split(',').map((x: string) => x.trim()) : [];
        if (String(r.assignedTech) === empId || add.includes(empId)) { routes.push({ ...r, office, _role: String(r.assignedTech) === empId ? 'assigned tech' : 'additional tech', _add: add }); officeUsed = office; }
      }
      if (routes.length) break;
    }
    // 2) Appointments + customers on those routes
    const appts: any[] = [];
    if (routes.length) {
      const cfg = (FR_OFFICES as any)[officeUsed!]; const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;
      const a: any = await fetch(`${FR}/appointment/search?routeIDs=${routes.map(r => r.routeID).join(',')}&dateStart=${date}&dateEnd=${date}&${auth}`).then(r => r.json()).catch(() => null);
      const aIds: any[] = a?.appointmentIDs || [];
      if (aIds.length) {
        const ag: any = await fetch(`${FR}/appointment/get?appointmentIDs=${(aIds.length === 1 ? [aIds[0], aIds[0]] : aIds).join(',')}&${auth}`).then(r => r.json()).catch(() => null);
        const list: any[] = ag?.appointments || [];
        const cIds = [...new Set(list.map(x => String(x.customerID)))];
        const cg: any = cIds.length ? await fetch(`${FR}/customer/get?customerIDs=${(cIds.length === 1 ? [cIds[0], cIds[0]] : cIds).join(',')}&${auth}`).then(r => r.json()).catch(() => null) : null;
        const cm = new Map((cg?.customers || []).map((c: any) => [String(c.customerID), c]));
        for (const x of list) {
          const c: any = cm.get(String(x.customerID));
          appts.push({ appointmentID: x.appointmentID, routeID: x.routeID, customer: c ? `${c.fname || ''} ${c.lname || ''}`.trim() : x.customerID, customerID: x.customerID, serviceType: x.type, status: x.status, frCheckIn: x.checkIn || null, frCheckOut: x.checkOut || null, timeIn: x.timeIn ?? null, timeOut: x.timeOut ?? null, lat: Number(c?.lat), lng: Number(c?.lng), address: c ? `${c.address}, ${c.city}` : null });
        }
      }
    }
    const places = appts.filter(a => a.lat && a.lng).map(a => ({ label: `${a.customer} [appt ${a.appointmentID}]`, lat: a.lat, lng: a.lng }));

    // 3) Bouncie
    const token = await bouncieToken();
    const vr = await fetch(`${BOUNCIE}/vehicles`, { headers: { Authorization: token } });
    const vehicles: any[] = vr.ok ? await vr.json() : [];
    const main = tech ? await techDay(tech, vehicles, token, date, places) : { error: `no Hub technician with FR employee ID ${empId}` };
    let others: any[] = [];
    if (compare) {
      const otherEmp = [...new Set(routes.flatMap(r => [String(r.assignedTech), ...r._add]).filter(x => x && x !== '0' && x !== empId))];
      const ts = await prisma.technician.findMany({ where: { frEmployeeId: { in: otherEmp.map(Number) } }, select: sel });
      for (const o of ts) others.push(await techDay(o, vehicles, token, date, places));
    }
    return NextResponse.json({
      date, frEmployeeId: empId, hubTech: tech ? { techId: tech.techId, name: tech.name } : null,
      routes: routes.map(r => ({ office: r.office, routeID: r.routeID, title: r.title, assignedTech: r.assignedTech, additionalTechs: r._add, thisTechIs: r._role })),
      appointments: appts.map(({ lat, lng, ...rest }) => rest),
      gps: main,
      crewmates: others,
    });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
