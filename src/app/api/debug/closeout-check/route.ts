import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { loadCloseoutFormDates } from '@/lib/closeout';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const custId = req.nextUrl.searchParams.get('custId') || '45914';
  const job = await prisma.dispatchJob.findMany({ where: { customer: { externalId: custId } }, select: { id: true, status: true, closedOut: true, closedOutDate: true, office: true, trapsDone: true } });
  const cached = await prisma.closeoutForm.findMany({ where: { customerId: custId } });
  const formDates = await loadCloseoutFormDates(prisma, [custId]);
  return NextResponse.json({ custId, dispatchJobs: job, cachedForms: cached.map(c=>({formId:c.formId,dateAdded:c.dateAdded})), loadedFormDates: Array.from(formDates.entries()) });
}
