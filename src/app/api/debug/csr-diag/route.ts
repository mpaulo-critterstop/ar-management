import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const byMonth = await prisma.$queryRawUnsafe<any[]>(`
    SELECT TO_CHAR(ca."appointmentDate",'YYYY-MM') m, COUNT(*) total,
           COUNT(cl."leadId") credited, COUNT(*) - COUNT(cl."leadId") uncredited
    FROM "csr_appointments" ca
    LEFT JOIN (SELECT DISTINCT "leadId" FROM "csr_leads") cl ON cl."leadId" = ca.id
    GROUP BY 1 ORDER BY 1`);
  return NextResponse.json({ creditByMonth: byMonth.map((r:any)=>({ month:r.m, total:Number(r.total), credited:Number(r.credited), uncredited:Number(r.uncredited) })) });
}
