// Shared access-control logic (feature #5). Used server-side (API gating) and client-side (nav hiding).
// Broad tiers via `role`; fine-grained via `modules` allowlist + `permissions` sub-flags + identity links.

export const ALL_MODULES = ['ar', 'dispatch', 'leads', 'csr', 'field-performance', 'dialpad', 'kpi', 'pest-sales', 'pest-inspections', 'lsa-leads', 'csr-pest-sales', 'cancellations', 'service-pool', 'exclusion-scheduling', 'reports', 'report-insulation', 'report-ar-benchmark', 'payroll', 'helcim', 'estimate-builder'] as const;

// Friendly labels for the module toggles in user settings (falls back to the raw key if not listed).
export const MODULE_LABELS: Record<string, string> = {
  ar: 'Accounts Receivable', dispatch: 'Dispatcher', leads: 'Leads Tracker', csr: 'CSR Leads Tracker',
  'field-performance': 'Field Performance', dialpad: 'Dialpad Analytics', kpi: 'KPI',
  'pest-sales': 'Pest Control Sales', 'pest-inspections': 'Pest Inspection Tracker',
  'lsa-leads': 'LSA Leads', 'csr-pest-sales': 'CSR Pest Sales', cancellations: 'Pest Cancellations',
  'service-pool': 'Pest Control Job Pool', 'exclusion-scheduling': 'Exclusion Scheduling', reports: 'Reports (section)',
  'report-insulation': 'Report: Insulation Revenue', 'report-ar-benchmark': 'Report: AR Benchmark',
  payroll: 'Payroll', helcim: 'Stax Payments', 'estimate-builder': 'Estimate Builder',
};
export type ModuleKey = typeof ALL_MODULES[number];

// Roles that see every MODULE regardless of the allowlist. Admin and Manager both get all modules;
// the Users admin page is separately gated to Admin-only (see /admin/users), so Managers still can't
// manage users. Keeping Manager here means new modules are visible to managers automatically — no need
// to update a hardcoded list each time a module is added.
const FULL_ACCESS_ROLES = ['Admin', 'Manager'];

export interface AccessUser {
  role?: string;
  modules?: string[];
  permissions?: any; // { hidePmKpis?, ownDataOnly?, isTeamLeader? }
  pmName?: string | null;
  techId?: string | null;
}

// Modules restricted to Admin only (even Managers, who otherwise have full access, are excluded).
// Payroll is locked down while in development — contains salaries/raises/PTO, admin-only for now.
// Stax Payments (helcim) is open to Admin + Manager (removed from admin-only) now that it's live.
const ADMIN_ONLY_MODULES: ModuleKey[] = ['payroll'];

// Does this user have access to a given module?
export function canAccessModule(user: AccessUser | null | undefined, moduleKey: ModuleKey): boolean {
  if (!user) return false;
  // Admin-only modules: only the Admin role, regardless of full-access status.
  if (ADMIN_ONLY_MODULES.includes(moduleKey)) return user.role === 'Admin';
  if (user.role && FULL_ACCESS_ROLES.includes(user.role)) return true;
  // If no allowlist is set at all, fall back to role-based legacy behavior (don't lock out existing users).
  if (!user.modules || user.modules.length === 0) return legacyRoleAccess(user.role, moduleKey);
  // The Reports section is visible if the user has the section OR any individual report under it.
  if (moduleKey === 'reports') return user.modules.some(m => m === 'reports' || m.startsWith('report-'));
  return user.modules.includes(moduleKey);
}

// Legacy/default fallback: users with no `modules` set get default access by role label.
function legacyRoleAccess(role: string | undefined, moduleKey: ModuleKey): boolean {
  if (!role) return false;
  if (FULL_ACCESS_ROLES.includes(role)) return true;
  // Default module access per role when no explicit allowlist is set.
  const map: Record<string, ModuleKey[]> = {
    Manager: ['ar', 'dispatch', 'leads', 'csr', 'field-performance', 'dialpad', 'kpi'],
    'Accounts Receivable': ['ar', 'kpi'],
    Dispatch: ['dispatch'],
    CSR: ['csr', 'dialpad'],
    'Project Manager': ['leads', 'estimate-builder'],
    Technician: ['field-performance'],
  };
  return (map[role] || []).includes(moduleKey);
}

// Sub-flag helpers
export function perm(user: AccessUser | null | undefined, flag: 'hidePmKpis' | 'hideCommissions' | 'ownDataOnly' | 'isTeamLeader' | 'canRefund'): boolean {
  return !!(user?.permissions && user.permissions[flag]);
}

// Row-level: should this user's view be restricted to only their own data?
export function isOwnDataOnly(user: AccessUser | null | undefined): boolean {
  if (!user) return true;
  if (user.role && FULL_ACCESS_ROLES.includes(user.role)) return false;
  return perm(user, 'ownDataOnly');
}

// Stax Payments refunds: Admin + Manager can always refund. Other users (who have the module) can refund ONLY
// if granted the per-user `canRefund` flag — so specific trusted CSRs can be given refund rights individually.
export function canRefund(user: AccessUser | null | undefined): boolean {
  if (!user) return false;
  if (user.role && FULL_ACCESS_ROLES.includes(user.role)) return true; // Admin + Manager always
  return !!(user.permissions && user.permissions.canRefund);
}
