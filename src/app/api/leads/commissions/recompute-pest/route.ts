// Authenticated wrapper so the Commissions-tab "Recompute pest" button can trigger the pest-commission
// compute for one month WITHOUT putting the admin token in client code. Session Admin/Manager (or token)
// only; delegates to the proven compute cron server-side. Only writes NON-finalized months (finalized
// months are skipped by the compute — unlock first if you need to refresh a locked month).
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const token = sp.get('token');
  let ok = token === 'critterstop2026' || (!!process.env.CRON_SECRET && token === process.env.CRON_SECRET);
  if (!ok) {
    const session = await getServerSession(authOptions);
    const role = (session?.user as any)?.role;
    ok = !!session && ['Admin', 'Manager'].includes(role);
  }
  if (!ok) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({} as any));
  const year = Number(body.year ?? sp.get('year'));
  const month = Number(body.month ?? sp.get('month'));
  if (!year || !month || month < 1 || month > 12) {
    return NextResponse.json({ error: 'year and month (1-12) are required' }, { status: 400 });
  }
  const mk = `${year}-${String(month).padStart(2, '0')}`;

  // Reuse the existing compute cron (token stays server-side; inline via ?wait=1 so we get the result).
  const base = req.nextUrl.origin;
  const r = await fetch(`${base}/api/cron/pest-commissions-compute?token=critterstop2026&month=${mk}&wait=1`, { cache: 'no-store' });
  const j = await r.json().catch(() => null);
  if (!r.ok) return NextResponse.json({ error: 'compute failed', status: r.status, detail: j }, { status: 502 });
  return NextResponse.json({ success: true, month: mk, compute: j });
}
