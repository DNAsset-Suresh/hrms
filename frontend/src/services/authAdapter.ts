import type { Me, ModulePermissions, PermissionModule, Role } from '../types';
import type { AuthEmployeeSummaryOut, AuthMeOut } from '../types/auth';

const HR_TIER_ROLES: ReadonlySet<string> = new Set([
  'OVERALL_ADMIN',
  'HR_ADMIN',
  'FINANCIAL_ADMIN',
  'LEGAL_ADMIN',
  'CEO',
  'COO',
  'CFO',
  'CTO',
  'CMO',
  'BOARD_CHAIRPERSON',
  'BOARD_MEMBER',
]);

const MANAGER_TIER_ROLES: ReadonlySet<string> = new Set([
  'BRANCH_MANAGER',
  'BRANCH_SUPERVISOR',
  'BRANCH_DEPT_MANAGER',
  'BRANCH_TEAM_LEAD',
  'DEPARTMENT_HEAD',
  'DEPARTMENT_MANAGER',
  'TEAM_LEAD',
  'ASSOCIATE_FINANCE_OFFICER',
  'ASSOCIATE_LEGAL_OFFICER',
]);

const FULL_ACCESS_HR_ROLES: ReadonlySet<string> = new Set(['OVERALL_ADMIN', 'HR_ADMIN']);

const PERMISSION_TO_MODULES: readonly (readonly [string, PermissionModule])[] = [
  ['employee.', 'employees'],
  ['hr.records.', 'employees'],
  ['recruitment.', 'recruitment'],
  ['onboarding.', 'onboarding_offboarding'],
  ['attendance.', 'attendance'],
  ['leave.', 'leave'],
  ['payroll.', 'payroll'],
  ['expense.', 'payroll'],
  ['hr.dashboard.', 'reports_analytics'],
  ['branch.summary.', 'reports_analytics'],
  ['org.performance.', 'reports_analytics'],
  ['security.audit.', 'reports_analytics'],
  ['org.configure', 'hr_settings'],
  ['user.administer', 'hr_settings'],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function mapRolesToUiRole(roles: readonly string[]): Role {
  const normalized = roles.map((r) => r.toUpperCase());
  if (normalized.some((r) => HR_TIER_ROLES.has(r))) return 'hr';
  if (normalized.some((r) => MANAGER_TIER_ROLES.has(r))) return 'manager';
  return 'employee';
}

function deriveModulePermissions(permissions: readonly string[]): ModulePermissions {
  const result: ModulePermissions = {};
  for (const permission of permissions) {
    for (const [prefix, mod] of PERMISSION_TO_MODULES) {
      if (permission.startsWith(prefix)) {
        result[mod] = { ...(result[mod] ?? {}), view: true };
      }
    }
  }
  return result;
}

function mapEmployeeSummary(raw: unknown): Me['employee'] {
  if (!isRecord(raw) || typeof raw['employee_id'] !== 'string') return null;
  const emp = raw as unknown as AuthEmployeeSummaryOut;
  return {
    id: emp.employee_id,
    code: asString(emp.employee_number),
    name: asString(emp.full_name),
    dept: asString(emp.department_name),
    designation: asString(emp.designation_title),
    status: asString(emp.employee_status),
  };
}

/** Extracts `csrf_token` (FastAPI) or `csrfToken` (legacy) safely from an untrusted JSON payload. */
export function extractCsrfToken(raw: unknown): string | null {
  if (!isRecord(raw)) return null;
  const token = raw['csrf_token'] ?? raw['csrfToken'];
  return typeof token === 'string' && token.length > 0 ? token : null;
}

/** Normalizes FastAPI `/api/v1/auth/me` payloads into the typed frontend `Me` context. */
export function normalizeAuthMe(raw: unknown): Me {
  if (!isRecord(raw)) {
    throw new TypeError('Invalid auth payload received from /auth/me.');
  }

  if (typeof raw['user_id'] === 'string' && Array.isArray(raw['roles'])) {
    const auth = raw as unknown as AuthMeOut;
    const roles = asStringArray(auth.roles);
    const permissions = asStringArray(auth.permissions);
    const upperRoles = roles.map((r) => r.toUpperCase());
    const isFullHr = upperRoles.some((r) => FULL_ACCESS_HR_ROLES.has(r));

    return {
      user: {
        id: auth.user_id,
        email: '',
        role: mapRolesToUiRole(roles),
        displayName: asString(auth.display_name, roles[0] ?? auth.user_id),
        permissions,
        modulePermissions: isFullHr ? undefined : deriveModulePermissions(permissions),
        isSuperAdmin: isFullHr,
      },
      employee: mapEmployeeSummary(auth.employee),
      directReports: typeof auth.direct_reports === 'number' ? auth.direct_reports : 0,
      csrfToken: asString(auth.csrf_token),
      companyId: asString(auth.company_id),
      roles,
      allowedClasses: asStringArray(auth.allowed_classes),
      explicitDenies: asStringArray(auth.explicit_denies),
      assignedBranchIds: asStringArray(auth.assigned_branch_ids),
      mfaVerified: Boolean(auth.mfa_verified),
    };
  }

  if (isRecord(raw['user']) && typeof raw['user']['id'] === 'string') {
    return raw as unknown as Me;
  }

  throw new TypeError('Invalid auth payload received from /auth/me.');
}

/** Validates post-login redirect targets to prevent open-redirect attacks. */
export function safeRedirectTarget(rawNext: string | null): string {
  if (!rawNext) return '/';
  const candidate = rawNext.trim();
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.startsWith('/\\')) {
    return '/';
  }
  return candidate;
}
