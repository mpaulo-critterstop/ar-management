// READ-ONLY-SAFE: checks whether our SmarterLaunch API key can WRITE, without changing anything.
//   1) GETs /app-data (key / company info, if exposed).
//   2) Sends PATCH and PUT to a proposal UUID that does not exist (all zeros), with an empty body.
//      An API normally checks permission before looking the record up, so:
//        401/403            -> the key is NOT allowed to write
//        404 / 422 / 400    -> the key passed the permission check (write allowed); nothing exists to change
//        405                -> that method isn't offered on that path
//   3) Optional (&post=1): POST /proposals with an empty body, which should fail validation (422) and create nothing.
//   GET /api/debug/sl-write-check?token=critterstop2026[&post=1]
import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SL = 'https://api.smarterlaunch.com/api/v1';
const FAKE = '00000000-0000-0000-0000-000000000000';

async function call(method: string, path: string, key: string, body?: any) {
  try {
    const r = await fetch(`${SL}${path}`, {
      method,
      headers: { 'X-API-Key': key, Authorization: `Bearer ${key}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
    const msg = json?.message || json?.error || json?.errors || (json ? undefined : text.slice(0, 300));
    return { method, path, status: r.status, message: msg, ...(json && !msg ? { body: JSON.stringify(json).slice(0, 600) } : {}) };
  } catch (e: any) {
    return { method, path, status: 0, message: String(e?.message || e) };
  }
}

const verdict = (s: number) =>
  s === 401 || s === 403 ? 'NO write permission'
  : s === 404 || s === 422 || s === 400 || (s >= 200 && s < 300) ? 'write permission OK (passed auth)'
  : s === 405 ? 'method not offered on this path'
  : 'unclear';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const KEY = process.env.SMARTERLAUNCH_API_KEY;
  if (!KEY) return NextResponse.json({ error: 'SMARTERLAUNCH_API_KEY not set' }, { status: 400 });

  const appData = await call('GET', '/app-data', KEY);
  const readCheck = await call('GET', '/proposals?page=1&page_size=1', KEY);
  const writes = [
    await call('PATCH', `/proposals/${FAKE}`, KEY, {}),
    await call('PUT', `/proposals/${FAKE}`, KEY, {}),
    await call('PATCH', `/customers/${FAKE}`, KEY, {}),
  ];
  if (sp.get('post') === '1') writes.push(await call('POST', '/proposals', KEY, {}));

  return NextResponse.json({
    keySuffix: '…' + KEY.slice(-4),
    read: { appData, proposalsList: readCheck },
    writeChecks: writes.map(w => ({ ...w, verdict: verdict(w.status) })),
    note: 'Nothing was changed: the PATCH/PUT targets a record that does not exist and the bodies are empty.',
  });
}
