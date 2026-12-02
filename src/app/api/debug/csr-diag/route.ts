import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  // current totals (to compare across calls = is it growing?)
  const leadCount = await prisma.csrLead.count();
  const distinct = await prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(DISTINCT "leadId") c FROM "csr_leads"`);
  const apptTotal = await prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(*) c FROM "csr_appointments"`);
  const uncredited = await prisma.$queryRawUnsafe<any[]>(`
    SELECT COUNT(*) c FROM "csr_appointments" ca
    LEFT JOIN (SELECT DISTINCT "leadId" FROM "csr_leads") cl ON cl."leadId" = ca.id
    WHERE cl."leadId" IS NULL`);
  // is there a backfill status / recent csr_lead createdAt (sign of active progress)?
  const recentCreated = await prisma.$queryRawUnsafe<any[]>(`
    SELECT TO_CHAR("createdAt",'YYYY-MM-DD HH24:MI') t, COUNT(*) c FROM "csr_leads"
    WHERE "createdAt" > NOW() - INTERVAL '30 minutes' GROUP BY 1 ORDER BY 1 DESC LIMIT 10`);
  return NextResponse.json({
    now: new Date().toISOString(),
    csrLeadRecords: leadCount,
    distinctCreditedLeadIds: Number(distinct[0]?.c || 0),
    totalAppointments: Number(apptTotal[0]?.c || 0),
    uncreditedAppointments: Number(uncredited[0]?.c || 0),
    csrLeadsCreatedLast30min: recentCreated.map((r: any) => ({ time: r.t, count: Number(r.c) })),
  });
}
