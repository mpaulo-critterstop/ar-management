import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { loadCloseoutFormDates } from '@/lib/closeout';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const custId = sp.get('custId') || '45914';
  const jobs = await prisma.dispatchJob.findMany({ where: { customer: { externalId: custId } }, select: { id: true, status: true, closedOut: true, office: true, hasFAR: true, farDone: true, hasExclusion: true, hasTrapping: true, trapsDone: true } });
  const formDates = await loadCloseoutFormDates(prisma, [custId]);
  const custForms = formDates.get(custId) || [];
  if (sp.get('confirm') === '1') {
    for (const job of jobs) {
      // mirror dispatch/sync: form closes out only if NO FAR + not already closed
      if (custForms.length && !job.hasFAR && !job.closedOut) {
        const latest = custForms.sort((a: Date, b: Date) => b.getTime() - a.getTime())[0];
        await prisma.dispatchJob.update({ where: { id: job.id }, data: { closedOut: true, closedOutDate: latest, status: 'CLOSED', trapsDone: true } });
      }
    }
    const after = await prisma.dispatchJob.findMany({ where: { customer: { externalId: custId } }, select: { status: true, closedOut: true, closedOutDate: true } });
    return NextResponse.json({ custId, applied: true, after });
  }
  return NextResponse.json({ custId, jobs, formDates: custForms, note: 'add &confirm=1 to apply closeout (only if no FAR)' });
}
