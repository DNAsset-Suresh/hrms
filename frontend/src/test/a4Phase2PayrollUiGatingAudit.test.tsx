import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { Compensation } from '../pages/Compensation';
import { Payroll } from '../pages/Payroll';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { renderWithProviders, screen } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const EMP_ID = '00000000-0000-0000-0000-000000000101';

const HR_ADMIN_ME: AuthMeOut = {
  user_id: '00000000-0000-0000-0000-000000000050',
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'HR Admin User',
  roles: ['HR_ADMIN'],
  permissions: ['employee.view', 'employee.lifecycle.manage', 'hr.records.view', 'payslip.self'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: ['RESTRICTED_PAYROLL', 'RESTRICTED_MEDICAL'],
  assigned_branch_ids: [],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 0,
  csrf_token: 'csrf-a4-p2',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'HR-001',
    full_name: 'HR Admin User',
    department_name: 'Human Resources',
    designation_title: 'HR Admin',
    employee_status: 'ACTIVE',
    branch_id: '00000000-0000-0000-0000-000000000011',
  },
};

function AuthShell({ children }: { readonly children: React.ReactNode }) {
  return (
    <AuthProvider>
      <AuthReady>{children}</AuthReady>
    </AuthProvider>
  );
}

function AuthReady({ children }: { readonly children: React.ReactNode }) {
  const { me, loading } = useAuth();
  if (loading || !me) return <div>Loading session…</div>;
  return <>{children}</>;
}

describe('A4 Phase 2 — Payroll & Compensation UI Permission Gating', () => {
  it('hides Payroll Runs & Compensation Structures tabs from HR_ADMIN without payroll.* permissions', async () => {
    let hitRestrictedRuns = false;
    let hitRestrictedSalaries = false;

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ADMIN_ME)),
      http.get('/api/v1/payroll/payslips/me', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/runs', () => {
        hitRestrictedRuns = true;
        return HttpResponse.json({ error: { code: 'RESTRICTED_CLASS', message: 'Forbidden' } }, { status: 403 });
      }),
      http.get('/api/v1/payroll/salaries', () => {
        hitRestrictedSalaries = true;
        return HttpResponse.json({ error: { code: 'RESTRICTED_CLASS', message: 'Forbidden' } }, { status: 403 });
      }),
    );

    renderWithProviders(
      <AuthShell>
        <Payroll />
        <Compensation />
      </AuthShell>,
    );

    expect(await screen.findByText('My Published Payslips')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Payroll Runs & Finalise' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Components & Structures' })).not.toBeInTheDocument();
    expect(hitRestrictedRuns).toBe(false);
    expect(hitRestrictedSalaries).toBe(false);
  });
});
