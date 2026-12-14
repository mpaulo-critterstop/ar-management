// src/app/api/cron/ar-followup/route.ts
// Daily cron: sends overdue wildlife invoices to GHL AR Collections pipeline

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { SQL_DUE_DATE_CT, centralDateMinus, enrollGraceDays } from '@/lib/arDates';
import { exclusionFlagStatus } from '@/lib/paidByCheck';

const AR_WEBHOOK = 'https://services.leadconnectorhq.com/hooks/nvZiDkSBMzQZKMaAY2a4/webhook-trigger/804c863a-a07d-4e18-804d-ab399061cdf9';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  if (searchParams.get('token') !== 'critterstop2026' && searchParams.get('token') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const dry = searchParams.get('dry') === 'true';
  const office = searchParams.get('office') || undefined;
  const limit = parseInt(searchParams.get('limit') || '100');
  const singleInvoiceId = searchParams.get('invoiceId') || undefined;

  const WILDLIFE_INVOICE_IDS = [553, 716, 720, 501, 674, 479, 541, 542, 624, 510];

  const now = new Date();

  // Find overdue wildlife invoices:
  // - due date is set and has passed
  // - not fully paid (paid < amount)
  // - amount > 0
  // - wildlife service type only
  // - 2026 invoices only
  const officeFilter = office ? `AND i.office = '${office}'` : '';
  const invoiceIdFilter = singleInvoiceId ? `AND i."externalId" = '${singleInvoiceId}'` : '';

  const graceDays = await enrollGraceDays();
  const enrollCutoff = centralDateMinus(graceDays); // enroll invoices due on/before this Central date
  const invoices = await prisma.$queryRawUnsafe(`
    SELECT i.*, 
      c.name as "customerName", c.phone, c.email, c."serviceAddr", c."externalId" as "customerExternalId", c."paidByCheck" as "custFlagged"
    FROM invoices i
    JOIN customers c ON c.id = i."customerId"
    WHERE i.status = 'OVERDUE'
      AND i."serviceId" IN (553, 716, 720, 501, 674, 479, 541, 542, 624, 510)
      AND i.date >= '2026-01-01'
      AND i."arFollowupSent" = false
      AND i.paid < i.amount
      AND (c."excludeFromAutomation" = false
           -- excluded ONLY by an AR flag (Paid by Check / Financing / On-going Project): re-checked live below,
           -- so the day the flag is removed in FR they enroll, instead of waiting for the rolling flag sync.
           OR (c."paidByCheck" = true AND c."commercialAccount" = false AND c."masterAccountId" IS NULL AND c."billToAccountId" IS NULL))
      -- Grace period: due 12/14 is not enrolled until 12/16 (default 2 days, Central dates)
      AND ${SQL_DUE_DATE_CT} <= '${enrollCutoff}'::date
      ${officeFilter}
      ${invoiceIdFilter}
    ORDER BY i.due ASC
    LIMIT ${limit}
  `) as any[];


  // paid < amount already filtered at DB level
  const overdueInvoices = invoices;

  const results: any[] = [];
  let sent = 0;
  let failed = 0;

  let skippedPaidByCheck = 0;
  for (const inv of overdueInvoices) {
    // Fresh "Paid by Check" check at send time — their check is in transit, don't chase them. Honored
    // immediately (not only after the nightly sync).
    // Live flag check. true = still flagged -> skip. null (FR error) -> skip ONLY if the Hub has them flagged
    // (fail closed for flagged customers; unflagged customers aren't blocked by an FR hiccup, as before).
    const flagStatus = await exclusionFlagStatus(inv.office, inv.customerExternalId, inv.customerId);
    if (flagStatus === true || (flagStatus === null && inv.custFlagged)) {
      skippedPaidByCheck++;
      results.push({ invoiceId: inv.externalId, customer: inv.customerName, status: 'skipped_paid_by_check' });
      continue;
    }
    const nameParts = (inv.customerName || '').trim().split(' ');
    const fname = nameParts[0] || '';
    const lname = nameParts.slice(1).join(' ') || '';
    const amountDue = Number(inv.amount || 0) - Number(inv.paid || 0);

    const payload = {
      fname,
      lname,
      phone1:        (inv.phone || '').replace(/\D/g, ''),
      email:         inv.email || '',
      address:       inv.serviceAddr || '',
      invoiceNumber: inv.externalId || inv.id,
      invoiceAmount: Number(inv.amount || 0).toFixed(2),
      amountDue:     amountDue.toFixed(2),
      dueDate:       inv.due ? new Date(inv.due).toISOString().split('T')[0] : '',
      officeName:    inv.office || '',
      salesRep:      '',
      customerID:    inv.customerExternalId || inv.customerId,
    };

    if (dry) {
      results.push({ invoiceId: inv.externalId, customer: inv.customerName, amountDue: amountDue.toFixed(2), dueDate: payload.dueDate, status: 'would_send' });
      continue;
    }

    try {
      const res = await fetch(AR_WEBHOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const resText = await res.text();

      if (res.ok) {
        await prisma.invoice.update({
          where: { id: inv.id },
          data: { arFollowupSent: true, arFollowupSentAt: new Date(), arEnrolledPaid: Number(inv.paid || 0) },
        });
        results.push({ invoiceId: inv.externalId, customer: inv.customerName, amountDue: amountDue.toFixed(2), status: 'sent', httpStatus: res.status, response: resText });
        sent++;
      } else {
        results.push({ invoiceId: inv.externalId, customer: inv.customerName, amountDue: amountDue.toFixed(2), status: 'failed', httpStatus: res.status, response: resText });
        failed++;
      }
    } catch (e: any) {
      results.push({ invoiceId: inv.externalId, customer: inv.customerName, status: 'error', error: e.message });
      failed++;
    }

    await new Promise(r => setTimeout(r, 1000));
  }

  return NextResponse.json({ dryRun: dry, total: overdueInvoices.length, sent, failed, skippedPaidByCheck, results });
}
