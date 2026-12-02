import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  // 1) total csr_leads vs how many have a matching csr_appointment with a date
  const totalLeads = await prisma.csrLead.count();
  const distinctLeadIds = await prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(DISTINCT "leadId") c FROM "csr_leads"`);
  // leads whose leadId has NO row in csr_appointments
  const orphans = await prisma.$queryRawUnsafe<any[]>(`
    SELECT COUNT(DISTINCT cl."leadId") c FROM "csr_leads" cl
    LEFT JOIN "csr_appointments" ca ON ca.id = cl."leadId"
    WHERE ca.id IS NULL`);
  // appts with null appointmentDate
  const nullDates = await prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(*) c FROM "csr_appointments" WHERE "appointmentDate" IS NULL`);
  // coverage by month: csr_appointments grouped by month
  const byMonth = await prisma.$queryRawUnsafe<any[]>(`
    SELECT TO_CHAR("appointmentDate", 'YYYY-MM') m, COUNT(*) appts
    FROM "csr_appointments" WHERE "appointmentDate" IS NOT NULL
    GROUP BY 1 ORDER BY 1`);
  return NextResponse.json({
    totalCsrLeadRecords: totalLeads,
    distinctLeadIds: Number(distinctLeadIds[0]?.c || 0),
    leadIdsWithNoAppointment: Number(orphans[0]?.c || 0),
    apptsWithNullDate: Number(nullDates[0]?.c || 0),
    appointmentsByMonth: byMonth.map((r: any) => ({ month: r.m, appts: Number(r.appts) })),
  });
}
