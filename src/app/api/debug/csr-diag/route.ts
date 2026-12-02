import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('token') !== 'critterstop2026') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  // is uncredited correlated with null groupId?
  const groupIdByMonth = await prisma.$queryRawUnsafe<any[]>(`
    SELECT TO_CHAR("appointmentDate",'YYYY-MM') m,
           COUNT(*) total,
           COUNT("groupId") has_groupid,
           COUNT(*) - COUNT("groupId") null_groupid
    FROM "csr_appointments" GROUP BY 1 ORDER BY 1`);
  // of the UNCREDITED appts, how many have null groupId vs not?
  const uncreditedGroupId = await prisma.$queryRawUnsafe<any[]>(`
    SELECT COUNT(*) FILTER (WHERE ca."groupId" IS NULL) null_gid,
           COUNT(*) FILTER (WHERE ca."groupId" IS NOT NULL) has_gid
    FROM "csr_appointments" ca
    LEFT JOIN (SELECT DISTINCT "leadId" FROM "csr_leads") cl ON cl."leadId" = ca.id
    WHERE cl."leadId" IS NULL`);
  // status breakdown of uncredited
  const uncreditedStatus = await prisma.$queryRawUnsafe<any[]>(`
    SELECT ca.status, COUNT(*) c FROM "csr_appointments" ca
    LEFT JOIN (SELECT DISTINCT "leadId" FROM "csr_leads") cl ON cl."leadId" = ca.id
    WHERE cl."leadId" IS NULL GROUP BY 1 ORDER BY 2 DESC`);
  return NextResponse.json({
    groupIdByMonth: groupIdByMonth.map((r: any) => ({ month: r.m, total: Number(r.total), hasGroupId: Number(r.has_groupid), nullGroupId: Number(r.null_groupid) })),
    uncreditedByGroupId: { nullGroupId: Number(uncreditedGroupId[0]?.null_gid || 0), hasGroupId: Number(uncreditedGroupId[0]?.has_gid || 0) },
    uncreditedByStatus: uncreditedStatus.map((r: any) => ({ status: r.status, count: Number(r.c) })),
  });
}
