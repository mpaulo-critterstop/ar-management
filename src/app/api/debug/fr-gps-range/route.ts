// READ-ONLY: FieldRoutes mobile-app GPS (employeeLocation) for ONE employee across a date range, day by day,
// next to the route(s)/appointments they were on. ALL TIMES IN CENTRAL.
//   FR stores employeeLocation.time and appointment checkIn/checkOut in PACIFIC (2 h behind Central) — converted
//   here. appointment timeIn/timeOut are already Central.
//   employeeLocation/search filters by `employeeID` (singular); `employeeIDs` is ignored.
//   /api/debug/fr-gps-range?token=critterstop2026&fr=10821&start=2026-12-07&end=2026-12-13
export const maxDuration = 300;
import { NextRequest, NextResponse } from 'next/server';
import { FR_OFFICES } from '@/lib/helcimBridge';

const FR = 'https://critterstoppest.fieldroutes.com/api';
const hav = (a: number, b: number, c: number, d: number) => {
  const R = 6371000, r = (x: number) => x * Math.PI / 180;
  const x = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
};
const idp = (a: any[]) => (a.length === 1 ? [a[0], a[0]] : a).join(',');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const j = async (u: string) => { await sleep(350); return fetch(u).then(r => r.json()).catch(() => null); };
const SHOPS = [
  { name: 'Southlake HQ', lat: 32.9244, lng: -97.1252 },
  { name: 'Haltom City shop?', lat: 32.7972, lng: -97.2488 },
  { name: 'Richardson shop', lat: 32.9581813, lng: -96.7170318 },
  { name: 'Control Source', lat: 33.0417197, lng: -96.9918763 },
];
/** FR Pacific 'YYYY-MM-DD HH:MM:SS' -> Central 'YYYY-MM-DD HH:MM' (+2 h, Dec–Mar and Mar–Nov alike: both zones shift together). */
const pacToCentral = (s: any) => {
  if (!s || String(s).startsWith('0000')) return null;
  const d = new Date(String(s).replace(' ', 'T') + 'Z'); d.setUTCHours(d.getUTCHours() + 2);
  return d.toISOString().slice(0, 16).replace('T', ' ');
};
const hm = (s: string | null) => s ? s.slice(11, 16) : null;
const to12 = (s: string | null) => { if (!s) return null; const [h, m] = s.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const emp = (sp.get('fr') || '').trim(), start = sp.get('start') || '', end = sp.get('end') || start;
  if (!/^\d+$/.test(emp) || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return NextResponse.json({ error: 'fr, start, end (YYYY-MM-DD) required' }, { status: 400 });
  if ((Date.parse(end) - Date.parse(start)) / 86400000 > 14) return NextResponse.json({ error: 'max 15 days' }, { status: 400 });
  const cfg = (FR_OFFICES as any)[sp.get('office') || 'DFW'];
  const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;

  const days: string[] = [];
  for (let d = new Date(start + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));

  // Employee name
  const eg: any = await j(`${FR}/employee/get?employeeIDs=${emp},${emp}&${auth}`);
  const names = new Map<string, string>();
  const nameOf = async (ids: string[]) => {
    const miss = ids.filter(i => i && i !== '0' && !names.has(i));
    if (miss.length) { const g: any = await j(`${FR}/employee/get?employeeIDs=${idp(miss)}&${auth}`); (g?.employees || []).forEach((e: any) => names.set(String(e.employeeID), `${e.fname || ''} ${e.lname || ''}`.trim())); }
  };
  (eg?.employees || []).forEach((e: any) => names.set(String(e.employeeID), `${e.fname || ''} ${e.lname || ''}`.trim()));

  // Routes across the range that include this employee
  const rs: any = await j(`${FR}/route/search?dateStart=${start}&dateEnd=${end}&${auth}`);
  const rIds: any[] = rs?.routeIDs || [];
  const routes: any[] = [];
  for (let i = 0; i < rIds.length; i += 200) {
    const g: any = await j(`${FR}/route/get?routeIDs=${idp(rIds.slice(i, i + 200))}&${auth}`);
    for (const r of g?.routes || []) {
      const add = String(r.additionalTechs || '').split(',').map((x: string) => x.trim()).filter(Boolean);
      if (String(r.assignedTech) === emp || add.includes(emp)) routes.push({ ...r, _add: add });
    }
  }
  await nameOf([...new Set(routes.flatMap(r => [String(r.assignedTech), ...r._add]))]);

  // Appointments on those routes
  const appts: any[] = []; const places: { label: string; lat: number; lng: number }[] = [];
  if (routes.length) {
    // Per route (a multi-route search only returned Tuesday's appointments for Amador's week).
    const aSet = new Set<string>();
    for (const r of routes) {
      const d = String(r.date).slice(0, 10);
      const as: any = await j(`${FR}/appointment/search?routeIDs=${r.routeID}&dateStart=${d}&dateEnd=${d}&${auth}`);
      (as?.appointmentIDs || []).forEach((x: any) => aSet.add(String(x)));
      // FR may ignore routeIDs: also take the day's appointments serviced by this employee or a crewmate
      if (!(as?.appointmentIDs || []).length) {
        const crew = [String(r.assignedTech), ...r._add];
        for (const e of crew) { const b: any = await j(`${FR}/appointment/search?servicedBy=${e}&dateStart=${d}&dateEnd=${d}&${auth}`); (b?.appointmentIDs || []).forEach((x: any) => aSet.add(String(x))); }
      }
    }
    const aIds: any[] = [...aSet];
    const list: any[] = [];
    for (let i = 0; i < aIds.length; i += 200) { const g: any = await j(`${FR}/appointment/get?appointmentIDs=${idp(aIds.slice(i, i + 200))}&${auth}`); list.push(...(g?.appointments || [])); }
    const cIds = [...new Set(list.map(a => String(a.customerID)))];
    const cm = new Map<string, any>();
    for (let i = 0; i < cIds.length; i += 200) { const g: any = await j(`${FR}/customer/get?customerIDs=${idp(cIds.slice(i, i + 200))}&${auth}`); (g?.customers || []).forEach((c: any) => cm.set(String(c.customerID), c)); }
    const routeIdSet = new Set(routes.map(r => String(r.routeID)));
    for (const a of list) {
      const c = cm.get(String(a.customerID));
      (a as any)._onRoute = routeIdSet.has(String(a.routeID));
      const nm = c ? `${c.fname || ''} ${c.lname || ''}`.trim() || c.companyName : String(a.customerID);
      const clat = Number(c?.lat), clng = Number(c?.lng);
      if (clat) places.push({ label: nm, lat: clat, lng: clng });
      const dIn = a.latIn && clat ? Math.round(hav(Number(a.latIn), Number(a.longIn), clat, clng)) : null;
      const dOut = a.latOut && clat ? Math.round(hav(Number(a.latOut), Number(a.longOut), clat, clng)) : null;
      appts.push({ date: String(a.date).slice(0, 10), routeID: a.routeID, appointmentID: a.appointmentID, customer: nm, address: c ? `${c.address}, ${c.city}` : null, type: a.type, status: a.status,
        timeIn: to12(hm(a.timeIn)), timeOut: to12(hm(a.timeOut)),
        appCheckIn: to12(hm(pacToCentral(a.checkIn))), appCheckOut: to12(hm(pacToCentral(a.checkOut))),
        checkInMetersFromHouse: dIn, checkOutMetersFromHouse: dOut, servicedBy: names.get(String(a.servicedBy)) || a.servicedBy, onThisRoute: (a as any)._onRoute });
    }
  }
  const label = (lat: number, lng: number) => {
    const s = SHOPS.find(s => hav(lat, lng, s.lat, s.lng) <= 300); if (s) return s.name;
    const p = places.map(p => ({ p, d: hav(lat, lng, p.lat, p.lng) })).sort((a, b) => a.d - b.d)[0];
    return p && p.d <= 250 ? `${p.p.label} (${Math.round(p.d)} m)` : `${lat.toFixed(4)},${lng.toFixed(4)}`;
  };

  // GPS: Pacific window covering the Central range
  const prev = new Date(Date.parse(start + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  const filt = encodeURIComponent(JSON.stringify({ operator: 'BETWEEN', value: [`${prev} 22:00:00`, `${end} 21:59:59`] }));
  const ls: any = await j(`${FR}/employeeLocation/search?employeeID=${emp}&time=${filt}&${auth}`);
  const lIds: any[] = ls?.employeeLocationIDs || ls?.locationIDs || [];
  const pts: any[] = [];
  for (let i = 0; i < lIds.length && i < 6000; i += 500) { const g: any = await j(`${FR}/employeeLocation/get?locationIDs=${idp(lIds.slice(i, i + 500))}&${auth}`); pts.push(...(g?.employeeLocations || g?.locations || [])); }
  const mine = pts.filter(p => String(p.employeeID) === emp)
    .map(p => ({ c: pacToCentral(p.time)!, lat: Number(p.latitude), lng: Number(p.longitude) }))
    .filter(p => p.c && p.lat && p.lng).sort((a, b) => a.c.localeCompare(b.c));

  const out = days.map(day => {
    const dp = mine.filter(p => p.c.startsWith(day));
    const segs: any[] = [];
    for (const p of dp) {
      const last = segs[segs.length - 1];
      if (last && hav(last.lat, last.lng, p.lat, p.lng) <= 150) { last.to = p.c; last.points++; last.times.push(p.c); }
      else segs.push({ from: p.c, to: p.c, lat: p.lat, lng: p.lng, points: 1, times: [p.c] });
    }
    const dayRoutes = routes.filter(r => String(r.date).slice(0, 10) === day);
    return {
      date: day, weekday: new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
      routes: dayRoutes.map(r => ({ routeID: r.routeID, title: r.title, role: String(r.assignedTech) === emp ? 'assigned tech' : 'additional tech', assignedTech: names.get(String(r.assignedTech)) || r.assignedTech, crew: r._add.map((x: string) => names.get(x) || x) })),
      appointments: appts.filter(a => a.date === day).map(({ date, ...a }) => a),
      gpsPoints: dp.length, firstPoint: to12(hm(dp[0]?.c || null)), lastPoint: to12(hm(dp[dp.length - 1]?.c || null)),
      gps: segs.map(s => ({ from: to12(hm(s.from)), to: to12(hm(s.to)), at: label(s.lat, s.lng), points: s.points, ...(s.points > 1 ? { pointTimes: s.times.map((t: string) => to12(hm(t))) } : {}) })),
    };
  });

  return NextResponse.json({
    employee: `${names.get(emp) || ''} (${emp})`, range: `${start} → ${end}`, timesAre: 'Central',
    totals: { daysOnARoute: out.filter(d => d.routes.length).length, appointments: appts.length, gpsPoints: mine.length },
    days: out,
    note: 'GPS is from the FR mobile app and only logs while the app is active; a gap is not proof of absence. checkInMetersFromHouse = how far the phone was from the customer when the app checked in/out.',
  });
}
