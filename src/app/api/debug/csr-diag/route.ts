import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  // what's in csr_appointments — is it ALL appointments or only completed/sold? check columns + status
  const cols = await prisma.$queryRawUnsafe<any[]>(`SELECT column_name FROM information_schema.columns WHERE table_name='csr_appointments'`);
  // completed appts that have NO csr_lead credit, by month
  const uncredited = await prisma.$queryRawUnsafe<any[]>(`
    SELECT TO_CHAR(ca."appointmentDate",'YYYY-MM') m,
           COUNT(*) total_appts,
           COUNT(cl."leadId") credited,
           COUNT(*) - COUNT(cl."leadId") uncredited
    FROM "csr_appointments" ca
    LEFT JOIN (SELECT DISTINCT "leadId" FROM "csr_leads") cl ON cl."leadId" = ca.id
    GROUP BY 1 ORDER BY 1`);
  // sample a few uncredited appts to see their status
  const sample = await prisma.$queryRawUnsafe<any[]>(`
    SELECT ca.* FROM "csr_appointments" ca
    LEFT JOIN (SELECT DISTINCT "leadId" FROM "csr_leads") cl ON cl."leadId" = ca.id
    WHERE cl."leadId" IS NULL LIMIT 3`);
  return NextResponse.json({
    csrApptColumns: cols.map((c: any) => c.column_name),
    creditByMonth: uncredited.map((r: any) => ({ month: r.m, totalAppts: Number(r.total_appts), credited: Number(r.credited), uncredited: Number(r.uncredited) })),
    sampleUncredited: sample,
  });
}
