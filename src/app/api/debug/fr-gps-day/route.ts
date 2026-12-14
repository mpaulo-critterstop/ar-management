// READ-ONLY: FieldRoutes mobile-app GPS (employeeLocation) for one or more employees on one day, plus their time
// clock and the appointments on their route(s). Points are grouped into stops (consecutive points within 150 m),
// labeled with the route customer when within 250 m.
//   /api/debug/fr-gps-day?token=critterstop2026&fr=10948&date=2026-12-07[&with=10837][&raw=1]
// FR ignores unknown params silently, so the location search tries several date-filter styles and reports which
// one actually narrowed the results.
export const maxDuration = 120;
import { NextRequest, NextResponse } from 'next/server';
import { FR_OFFICES } from '@/lib/helcimBridge';

const FR = 'https://critterstoppest.fieldroutes.com/api';
const hav = (a: number, b: number, c: number, d: number) => {
  const R = 6371000, r = (x: number) => x * Math.PI / 180;
  const x = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
};
const idp = (a: any[]) => (a.length === 1 ? [a[0], a[0]] : a).join(',');
const j = (u: string) => fetch(u).then(r => r.json()).catch(() => null);

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const date = sp.get('date') || '';
  const main = (sp.get('fr') || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d+$/.test(main)) return NextResponse.json({ error: 'fr=<employeeID>&date=YYYY-MM-DD required' }, { status: 400 });
  const raw = sp.get('raw') === '1';
  const office = sp.get('office') || 'DFW';
  const cfg = (FR_OFFICES as any)[office];
  const auth = `authenticationKey=${cfg.key}&authenticationToken=${cfg.token}`;

  // Route(s) this employee was on + crewmates
  const rs: any = await j(`${FR}/route/search?dateStart=${date}&dateEnd=${date}&${auth}`);
  const rIds: any[] = rs?.routeIDs || [];
  const rg: any = rIds.length ? await j(`${FR}/route/get?routeIDs=${idp(rIds)}&${auth}`) : null;
  const myRoutes = (rg?.routes || []).filter((r: any) => String(r.assignedTech) === main || String(r.additionalTechs || '').split(',').map((x: string) => x.trim()).includes(main));
  const crew = new Set<string>([main]);
  myRoutes.forEach((r: any) => { crew.add(String(r.assignedTech)); String(r.additionalTechs || '').split(',').map((x: string) => x.trim()).filter(Boolean).forEach((x: string) => crew.add(x)); });
  (sp.get('with') || '').split(',').filter(x => /^\d+$/.test(x)).forEach(x => crew.add(x));
  crew.delete('0'); crew.delete('');
  const emps = [...crew];

  // Employee names
  const eg: any = await j(`${FR}/employee/get?employeeIDs=${idp(emps)}&${auth}`);
  const names = new Map<string, string>((eg?.employees || []).map((e: any) => [String(e.employeeID), `${e.fname || ''} ${e.lname || ''}`.trim()]));

  // Appointments on those routes (with check-in/out GPS)
  const places: { label: string; lat: number; lng: number }[] = [];
  const appts: any[] = [];
  if (myRoutes.length) {
    const as: any = await j(`${FR}/appointment/search?routeIDs=${myRoutes.map((r: any) => r.routeID).join(',')}&dateStart=${date}&dateEnd=${date}&${auth}`);
    const aIds: any[] = as?.appointmentIDs || [];
    const ag: any = aIds.length ? await j(`${FR}/appointment/get?appointmentIDs=${idp(aIds)}&${auth}`) : null;
    const list: any[] = ag?.appointments || [];
    const cIds = [...new Set(list.map(a => String(a.customerID)))];
    const cg: any = cIds.length ? await j(`${FR}/customer/get?customerIDs=${idp(cIds)}&${auth}`) : null;
    const cm = new Map<string, any>((cg?.customers || []).map((c: any) => [String(c.customerID), c]));
    for (const a of list) {
      const c = cm.get(String(a.customerID));
      const nm = c ? `${c.fname || ''} ${c.lname || ''}`.trim() : String(a.customerID);
      if (c?.lat) places.push({ label: nm, lat: Number(c.lat), lng: Number(c.lng) });
      appts.push({ appointmentID: a.appointmentID, customer: nm, address: c ? `${c.address}, ${c.city}` : null, type: a.type, status: a.status,
        servicedBy: a.servicedBy, assistedBy: a.assistedBy ?? null, timeIn: a.timeIn, timeOut: a.timeOut, checkIn: a.checkIn, checkOut: a.checkOut,
        latIn: a.latIn ?? null, longIn: a.longIn ?? null, latOut: a.latOut ?? null, longOut: a.longOut ?? null });
    }
  }
  const label = (lat: number, lng: number) => {
    const p = places.map(p => ({ p, d: hav(lat, lng, p.lat, p.lng) })).sort((a, b) => a.d - b.d)[0];
    return p && p.d <= 250 ? `${p.p.label} (${Math.round(p.d)} m)` : `${lat.toFixed(5)},${lng.toFixed(5)}`;
  };

  // Time clock for the day
  const nextDay = new Date(Date.parse(date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const tcs: any = await j(`${FR}/timeClock/search?employeeIDs=${emps.join(',')}&timeIn=${encodeURIComponent(JSON.stringify({ operator: 'BETWEEN', value: [date + ' 00:00:00', date + ' 23:59:59'] }))}&includeData=1&${auth}`);
  const clock: any[] = (tcs?.timeClocks || tcs?.timeClock || []).filter((x: any) => String(x.timeIn || '').startsWith(date))
    .map((x: any) => ({ employee: names.get(String(x.employeeID)) || x.employeeID, timeIn: x.timeIn, timeOut: x.timeOut, category: x.clockCategoryID, paid: x.paid }));

  // GPS points: try date-filter styles, keep the first that actually narrows to this day
  const attempts = [
    { style: 'time BETWEEN', q: `time=${encodeURIComponent(JSON.stringify({ operator: 'BETWEEN', value: [date + ' 00:00:00', date + ' 23:59:59'] }))}` },
    { style: 'dateStart/dateEnd', q: `dateStart=${date}&dateEnd=${date}` },
    { style: 'dateTime BETWEEN', q: `dateTime=${encodeURIComponent(JSON.stringify({ operator: 'BETWEEN', value: [date + ' 00:00:00', nextDay + ' 00:00:00'] }))}` },
  ];
  const perEmp: any[] = [];
  for (const emp of emps) {
    let used: any = null, ids: any[] = []; const tried: any[] = [];
    for (const a of attempts) {
      const s: any = await j(`${FR}/employeeLocation/search?employeeIDs=${emp}&employeeID=${emp}&${a.q}&${auth}`);
      const got: any[] = s?.employeeLocationIDs || s?.locationIDs || s?.ids || [];
      tried.push({ style: a.style, success: s?.success ?? null, count: got.length, error: s?.errorMessage ?? null, ignoredParams: s?.ignoredParams ?? null });
      if (got.length && got.length < 5000) { used = a.style; ids = got; break; }
    }
    // fetch points (chunks of 500), then keep only this calendar date
    const pts: any[] = []; const perEmpGetErr: any = {};
    for (let i = 0; i < ids.length && i < 5000; i += 500) {
      const g: any = await j(`${FR}/employeeLocation/get?locationIDs=${idp(ids.slice(i, i + 500))}&${auth}`);
      if (i === 0) (perEmpGetErr as any).ignored = g?.ignoredParams ?? null;
      const got = g?.employeeLocations || g?.locations || [];
      if (!got.length && g && !pts.length) (perEmpGetErr as any).v = { keys: Object.keys(g).slice(0, 10), error: g.errorMessage ?? null };
      pts.push(...got);
    }
    const sample = pts[0] || null;
    const timeKey = sample ? (['time', 'dateTime', 'dateAdded', 'timestamp'].find(k => sample[k]) || 'time') : 'time';
    const latKey = sample ? (['latitude', 'lat'].find(k => sample[k] != null) || 'latitude') : 'latitude';
    const lngKey = sample ? (['longitude', 'lng', 'long'].find(k => sample[k] != null) || 'longitude') : 'longitude';
    // FR may IGNORE employeeIDs (it did: two employees got identical results), so filter by employee here.
    const allDates = pts.map(p => String(p[timeKey] || '').slice(0, 10)).filter(Boolean).sort();
    const byEmp: Record<string, number> = {};
    pts.forEach(p => { const k = String(p.employeeID); byEmp[k] = (byEmp[k] || 0) + 1; });
    const fetchedDiag = { idsFound: ids.length, recordsFetched: pts.length, dateRange: allDates.length ? [allDates[0], allDates[allDates.length - 1]] : null, employeesInFetched: Object.keys(byEmp).length, thisEmployeeRecords: byEmp[emp] || 0 };
    const day = pts.filter(p => String(p.employeeID) === emp)
      .map(p => ({ t: String(p[timeKey] || ''), lat: Number(p[latKey]), lng: Number(p[lngKey]) }))
      .filter(p => p.t.startsWith(date) && p.lat && p.lng).sort((a, b) => a.t.localeCompare(b.t));
    // group into stops / moves
    const segs: any[] = [];
    for (const p of day) {
      const last = segs[segs.length - 1];
      if (last && hav(last.lat, last.lng, p.lat, p.lng) <= 150) { last.to = p.t; last.points++; }
      else segs.push({ from: p.t, to: p.t, lat: p.lat, lng: p.lng, points: 1 });
    }
    perEmp.push({
      employeeID: emp, name: names.get(emp) || null, onRoute: emp === main ? 'requested' : 'crewmate',
      dateFilterUsed: used, searchAttempts: tried, fetched: { ...fetchedDiag, getError: perEmpGetErr.v ?? null, getIgnoredParams: perEmpGetErr.ignored ?? null }, pointsThatDay: day.length, firstPoint: day[0]?.t || null, lastPoint: day[day.length - 1]?.t || null,
      sampleRecordFields: sample ? Object.keys(sample) : null,
      places: segs.map(s => ({ from: s.from.slice(11, 16), to: s.to.slice(11, 16), at: label(s.lat, s.lng), points: s.points })),
      ...(raw ? { rawPoints: day } : {}),
    });
  }

  return NextResponse.json({
    date, office,
    routes: myRoutes.map((r: any) => ({ routeID: r.routeID, title: r.title, assignedTech: `${names.get(String(r.assignedTech)) || ''} (${r.assignedTech})`, additionalTechs: String(r.additionalTechs || '').split(',').filter(Boolean).map((x: string) => `${names.get(x.trim()) || ''} (${x.trim()})`) })),
    appointments: appts, timeClock: clock, gps: perEmp,
    note: 'Times are as FieldRoutes stores them (office local time). GPS comes from the FR mobile app, so gaps mean the app was not reporting.',
  });
}
