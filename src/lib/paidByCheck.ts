// Live "Paid by Check" verification — used at the moment of a PestAI/AR collections send so the flag is
// always fresh (a customer flagged Paid-by-Check an hour ago is honored immediately, not only after a nightly
// sync). FR's customerFlag/search is reliable per single customer (bulk pagination is broken — see
// sync-paid-by-check), so we check one customer at a time, which is exactly the shape needed here.
import { prisma } from '@/lib/prisma';
import { FR_OFFICES } from '@/lib/helcimBridge';

const FR_BASE = 'https://critterstoppest.fieldroutes.com/api';
// All four offices (was DFW-only, so flags were ignored in ATX/OKC/CStat).
const OFFICE_CREDS: Record<string, { key: string; token: string }> = Object.fromEntries(
  Object.entries(FR_OFFICES).map(([o, c]) => [o, { key: c.key, token: c.token }]),
);
// FR flags that mean "do not chase this customer for payment" — their money is coming another way.
//   "Paid by Check"  → check is in transit (mail→deposit lag of days to weeks)
//   "Financing"      → customer financed via Regions Bank / Wisetack; we bill the partner at closeout, not the customer
//   "On-going Project" → job still in progress; don't dun the open balance until it's closed out
// Matching ignores case, spaces and punctuation ("Ongoing Project" = "On-going Project").
// app_settings 'ar_exclusion_flags' (JSON string[]) ADDS to these defaults (it no longer replaces them).
export const DEFAULT_EXCLUSION_FLAGS = ['Paid by Check', 'Financing', 'On-going Project'];
export const normFlag = (s: any) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

async function getExclusionFlags(): Promise<string[]> {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: 'ar_exclusion_flags' } });
    if (row?.value) { const a = JSON.parse(row.value); if (Array.isArray(a) && a.length) return [...new Set([...DEFAULT_EXCLUSION_FLAGS, ...a])]; }
  } catch { /* default */ }
  return DEFAULT_EXCLUSION_FLAGS;
}

// Returns true if the customer is currently flagged "Paid by Check" in FR. Also updates the Hub's
// paidByCheck + excludeFromAutomation so the state persists. On any FR error returns `null` (inconclusive —
// caller should NOT skip on null, i.e. fail-open to sending, since a missed send is less harmful than wrongly
// chasing — but here we actually fail-SAFE: treat inconclusive as "don't block", because the nightly sync +
// the Hub flag already provide a backstop). customerHubId optional (to persist the flag).
// Tri-state flag check: true = an exclusion flag is ON, false = conclusively none, null = FR error (unknown).
// Callers re-checking a customer who is CURRENTLY flagged in the Hub must treat null as "still excluded".
export async function exclusionFlagStatus(office: string, customerExternalId: string | null | undefined, customerHubId?: string | null): Promise<boolean | null> {
  const creds = OFFICE_CREDS[office];
  if (!creds || !customerExternalId) return null;
  const auth = `authenticationKey=${creds.key}&authenticationToken=${creds.token}`;
  try {
    const j = await fetch(`${FR_BASE}/customerFlag/search?${auth}&customerIDs=${customerExternalId}&includeData=1`).then(r => r.json());
    if (j?.success !== true) return null;
    const exclusionFlags = (await getExclusionFlags()).map(normFlag);
    const flagged = (j.customerFlags || []).some((f: any) => exclusionFlags.includes(normFlag(f.flag)) && String(f.flagValue).toLowerCase() === 'on');
    if (customerHubId) {
      const c = await prisma.customer.findUnique({ where: { id: customerHubId }, select: { paidByCheck: true, commercialAccount: true, masterAccountId: true, billToAccountId: true } });
      if (c && c.paidByCheck !== flagged) {
        const otherExclusions = c.commercialAccount || !!c.masterAccountId || !!c.billToAccountId;
        await prisma.customer.update({ where: { id: customerHubId }, data: { paidByCheck: flagged, excludeFromAutomation: otherExclusions || flagged } }).catch(() => {});
      }
    }
    return flagged;
  } catch { return null; }
}

export async function isPaidByCheck(office: string, customerExternalId: string | null | undefined, customerHubId?: string | null): Promise<boolean> {
  const creds = OFFICE_CREDS[office];
  if (!creds || !customerExternalId) return false;
  const auth = `authenticationKey=${creds.key}&authenticationToken=${creds.token}`;
  try {
    const j = await fetch(`${FR_BASE}/customerFlag/search?${auth}&customerIDs=${customerExternalId}&includeData=1`).then(r => r.json());
    if (j?.success !== true) return false; // inconclusive → don't block the send; backstops handle it
    const exclusionFlags = (await getExclusionFlags()).map(normFlag);
    const flagged = (j.customerFlags || []).some((f: any) =>
      exclusionFlags.includes(normFlag(f.flag)) && String(f.flagValue).toLowerCase() === 'on');
    // Persist to the Hub so other surfaces (collections tracker, reports) stay consistent.
    if (customerHubId) {
      const c = await prisma.customer.findUnique({ where: { id: customerHubId }, select: { paidByCheck: true, commercialAccount: true, masterAccountId: true, billToAccountId: true } });
      if (c && c.paidByCheck !== flagged) {
        const otherExclusions = c.commercialAccount || !!c.masterAccountId || !!c.billToAccountId;
        await prisma.customer.update({ where: { id: customerHubId }, data: { paidByCheck: flagged, excludeFromAutomation: otherExclusions || flagged } }).catch(() => {});
      }
    }
    return flagged;
  } catch {
    return false; // FR error → don't block; nightly sync + stored flag are the backstop
  }
}
