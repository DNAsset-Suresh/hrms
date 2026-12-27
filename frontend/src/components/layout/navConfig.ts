import type { Me, PermissionModule, Role } from '../../types';

const ALL: readonly Role[] = ['hr', 'manager', 'employee'];
const MG: readonly Role[] = ['hr', 'manager'];
const HR: readonly Role[] = ['hr'];

export const ROUTE_PERM: Partial<Record<string, PermissionModule>> = {
  '/employees': 'employees',
  '/employees/profiles': 'employees',
  '/planning': 'employees',
  '/recruitment': 'recruitment',
  '/onboarding': 'onboarding_offboarding',
  '/offboarding': 'onboarding_offboarding',
  '/attendance': 'attendance',
  '/work-locations': 'hr_settings',
  '/leave': 'leave',
  '/payroll': 'payroll',
  '/compliance': 'payroll',
  '/compensation': 'payroll',
  '/tasks': 'tasks',
  '/work-reports': 'tasks',
  '/analytics': 'reports_analytics',
  '/team-reports': 'reports_analytics',
  '/audit': 'reports_analytics',
  '/cases': 'helpdesk',
  '/settings': 'hr_settings',
};

export type NavEntry =
  | readonly [heading: string]
  | readonly [path: string, label: string, roles: readonly Role[], needsEmployee?: boolean];

/** Navigation links map to backend routes. API PDP policies enforce final access on every call. */
export const NAV: readonly NavEntry[] = [
  ['Overview'],
  ['/', 'Dashboard', ALL],
  ['/me', 'My workspace', ALL, true],
  ['/ai-assistant', 'AI Assistant', ALL],
  ['/org-chart', 'Org Chart', ALL],
  ['/approvals', 'Approvals', HR],
  ['/interviews', 'Interviews', ['manager']],
  ['Work Management'],
  ['/tasks', 'Tasks', ALL],
  ['/work-reports', 'Work Progress', ALL],
  ['Reports & Analytics'],
  ['/team-reports', 'Team reports', MG],
  ['/analytics', 'Analytics', HR],
  ['Talent'],
  ['/planning', 'Workforce planning', HR],
  ['/recruitment', 'Recruitment', HR],
  ['/onboarding', 'Onboarding', ALL],
  ['/employees/profiles', 'Employee profiles', ALL],
  ['Workforce Management'],
  ['/attendance', 'Attendance', ALL],
  ['/work-locations', 'Work locations', HR],
  ['/leave', 'Leave', ALL],
  ['Pay'],
  ['/payroll', 'Payroll', ALL],
  ['/compliance', 'Statutory compliance', HR],
  ['/compensation', 'Compensation & benefits', ALL],
  ['/expenses', 'Expenses', ALL],
  ['Growth'],
  ['/performance', 'Performance', ALL],
  ['/learning', 'Learning', ALL],
  ['Workplace'],
  ['/cases', 'Helpdesk & cases', ALL],
  ['/assets', 'Assets', ALL],
  ['/offboarding', 'Offboarding', ALL],
  ['System'],
  ['/governance', 'Policy Governance', HR],
  ['/crms-access', 'CRMS Personas & Franchises', HR],
  ['/audit', 'Audit log', HR],
  ['/settings', 'Settings', HR],
];

export interface VisibleNavItem {
  readonly path: string;
  readonly label: string;
  readonly displayLabel: string;
}

export interface VisibleNavGroup {
  readonly heading: string;
  readonly items: VisibleNavItem[];
}

export type Theme = 'light' | 'dark';

const STRICT_PERMISSION_ROUTES: Readonly<Record<string, readonly string[]>> = {
  '/approvals': [
    'leave.approve',
    'attendance.exception.review',
    'employee.lifecycle.manage',
    'employee.change.approve',
    'talent.requisition.approve',
    'lifecycle.approve',
  ],
  '/compliance': ['payroll.configure', 'payroll.view', 'payroll.finalize'],
};

const ROUTE_PERMISSIONS_ANY: Readonly<Record<string, readonly string[]>> = {
  '/settings': ['org.configure', 'org.department.manage', 'org.designation.manage', 'org.position.manage', 'user.administer'],
  '/governance': ['policy.test.run', 'role.mapping.manage', 'security.audit.view'],
  '/crms-access': ['user.administer', 'role.mapping.manage'],
  '/audit': ['policy.test.run', 'security.audit.view', 'org.performance.view', 'hr.dashboard.view'],
};

const ROUTE_DENIED_IF_CLASS: Readonly<Record<string, string>> = {
  '/compliance': 'RESTRICTED_PAYROLL',
  '/employees': 'CONFIDENTIAL',
  '/employees/profiles': 'CONFIDENTIAL',
};

export function canViewNav(me: Me, path: string): boolean {
  const navItem = NAV.find((entry) => entry[0] === path);
  const allowedRoles = navItem && navItem.length > 1 ? navItem[2] : undefined;
  if (allowedRoles && !allowedRoles.includes(me.user.role)) {
    return false;
  }
  const blockedClass = ROUTE_DENIED_IF_CLASS[path];
  if (blockedClass && me.explicitDenies?.includes(blockedClass)) {
    return false;
  }
  const strictPerms = STRICT_PERMISSION_ROUTES[path];
  if (strictPerms) {
    return strictPerms.some((perm) => me.user.permissions.includes(perm));
  }
  if (me.user.role !== 'hr' || me.user.isSuperAdmin || !me.user.modulePermissions) {
    return true;
  }
  const requiredPerms = ROUTE_PERMISSIONS_ANY[path];
  if (requiredPerms) {
    return requiredPerms.some((perm) => me.user.permissions.includes(perm));
  }
  const mod = ROUTE_PERM[path];
  if (!mod) return true;
  return Boolean(me.user.modulePermissions[mod]?.view);
}

export function buildVisibleNavGroups(me: Me): VisibleNavGroup[] {
  const role = me.user.role;
  const groups: VisibleNavGroup[] = [];
  for (const entry of NAV) {
    if (entry.length === 1) {
      groups.push({ heading: entry[0], items: [] });
      continue;
    }
    const [path, label, roles, needsEmp] = entry;
    if (!roles.includes(role) || (needsEmp && !me.employee) || !canViewNav(me, path)) {
      continue;
    }
    const displayLabel = path === '/onboarding' && role === 'employee' ? 'Joining Checklist' : label;
    if (groups.length === 0) {
      groups.push({ heading: '', items: [] });
    }
    const lastGroup = groups[groups.length - 1];
    if (lastGroup) {
      lastGroup.items.push({ path, label, displayLabel });
    }
  }
  return groups.filter((group) => group.items.length > 0);
}

export function resolveInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem('hrms-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Preference storage may be blocked in restricted browser contexts.
  }
  return 'dark';
}

export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme);
}

export function timeOfDayGreeting(): string {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good Morning';
  if (hr < 17) return 'Good Afternoon';
  return 'Good Evening';
}
