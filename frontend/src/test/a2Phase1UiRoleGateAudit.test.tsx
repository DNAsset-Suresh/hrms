import { describe, expect, it } from 'vitest';
import { canViewNav } from '../components/layout/navConfig';
import { normalizeAuthMe } from '../services/authAdapter';
import type { AuthMeOut } from '../types/auth';

const BASE_ME: Omit<AuthMeOut, 'roles' | 'permissions' | 'allowed_classes' | 'explicit_denies'> = {
  user_id: '00000000-0000-0000-0000-000000000101',
  company_id: '00000000-0000-0000-0000-000000000001',
  employee_id: null,
  display_name: 'Role Audit Probe',
  assigned_branch_ids: [],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 0,
  csrf_token: 'csrf-a2-1',
  employee: null,
};

function makeMe(
  role: string,
  permissions: readonly string[],
  allowedClasses: readonly string[] = ['PUBLIC_DIRECTORY', 'INTERNAL'],
  explicitDenies: readonly string[] = [],
) {
  return normalizeAuthMe({
    ...BASE_ME,
    roles: [role],
    permissions: [...permissions],
    allowed_classes: [...allowedClasses],
    explicit_denies: [...explicitDenies],
  });
}

describe('Audit A2.1 — Frontend UI Gate Alignment With Backend PDP Restrictions', () => {
  it('revokes isSuperAdmin bypass from OVERALL_ADMIN and blocks HR/Payroll screens in UI navigation', () => {
    const overallAdmin = makeMe('OVERALL_ADMIN', [
      'org.configure',
      'user.administer',
      'role.mapping.manage',
      'policy.test.run',
    ]);
    expect(overallAdmin.user.isSuperAdmin).toBe(false);
    expect(canViewNav(overallAdmin, '/settings')).toBe(true);
    expect(canViewNav(overallAdmin, '/governance')).toBe(true);
    expect(canViewNav(overallAdmin, '/crms-access')).toBe(true);
    expect(canViewNav(overallAdmin, '/audit')).toBe(true);
    expect(canViewNav(overallAdmin, '/org-chart')).toBe(true);
    // Denied HR/Payroll/Approvals routes MUST be hidden in UI navigation
    expect(canViewNav(overallAdmin, '/employees')).toBe(false);
    expect(canViewNav(overallAdmin, '/planning')).toBe(false);
    expect(canViewNav(overallAdmin, '/recruitment')).toBe(false);
    expect(canViewNav(overallAdmin, '/compliance')).toBe(false);
    expect(canViewNav(overallAdmin, '/approvals')).toBe(false);
  });

  it('hides /approvals and /compliance from unauthorized senior roles while preserving valid access', () => {
    const cto = makeMe('CTO', ['it.systems.manage', 'security.audit.view', 'policy.test.run']);
    const board = makeMe('BOARD_MEMBER', ['org.performance.view', 'board.documents.view']);
    const hrAdmin = makeMe(
      'HR_ADMIN',
      ['employee.view', 'leave.approve', 'employee.lifecycle.manage', 'policy.test.run'],
      ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED_MEDICAL'],
    );
    const finAdmin = makeMe(
      'FINANCIAL_ADMIN',
      ['payroll.configure', 'payroll.view', 'payroll.finalize'],
      ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED_PAYROLL'],
    );

    expect(canViewNav(cto, '/approvals')).toBe(false);
    expect(canViewNav(board, '/approvals')).toBe(false);
    expect(canViewNav(hrAdmin, '/approvals')).toBe(true);
    expect(canViewNav(hrAdmin, '/compliance')).toBe(false);
    expect(canViewNav(finAdmin, '/compliance')).toBe(true);
  });
});
