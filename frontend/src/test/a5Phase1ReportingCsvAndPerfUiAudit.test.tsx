import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { Performance } from '../pages/Performance';
import { TeamReports } from '../pages/TeamReports';
import { sanitizeCsvCell } from '../services/format';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { renderWithProviders, screen, userEvent } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const EMP_ID = '00000000-0000-0000-0000-000000000101';

const CFO_ME: AuthMeOut = {
  user_id: '00000000-0000-0000-0000-000000000040',
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'CFO User',
  roles: ['CFO'],
  permissions: ['payroll.view', 'payroll.finalize', 'payroll.cost.view', 'branch.accounts.view'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED_PAYROLL'],
  explicit_denies: [],
  assigned_branch_ids: [],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 0,
  csrf_token: 'csrf-a5-p1',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'CFO-001',
    full_name: 'CFO User',
    department_name: 'Finance',
    designation_title: 'CFO',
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

describe('A5 Phase 1 — CSV Formula Sanitization & Performance Permission Gating', () => {
  it('neutralizes spreadsheet formula prefixes across CSV export cells', () => {
    expect(sanitizeCsvCell('=HYPERLINK("http://evil")')).toBe("'=HYPERLINK(\"http://evil\")");
    expect(sanitizeCsvCell('+1+1')).toBe("'+1+1");
    expect(sanitizeCsvCell('-cmd')).toBe("'-cmd");
    expect(sanitizeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCsvCell('\tevil')).toBe("'\tevil");
    expect(sanitizeCsvCell('Normal Name')).toBe('Normal Name');
  });

  it('hides KPI/Goal management forms from CFO lacking performance/kpi management permissions', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(CFO_ME)),
      http.get('/api/v1/performance/reviews', () => HttpResponse.json([])),
      http.get('/api/v1/performance/kpis', () => HttpResponse.json([])),
      http.get('/api/v1/performance/sops/pending', () => HttpResponse.json([])),
      http.get('/api/v1/org/branches', () => HttpResponse.json([])),
      http.get('/api/v1/org/departments', () => HttpResponse.json([])),
      http.get('/api/v1/employees', () => HttpResponse.json([])),
      http.get('/api/v1/attendance/records', () => HttpResponse.json([])),
      http.get('/api/v1/attendance/regularisations', () => HttpResponse.json([])),
      http.get('/api/v1/leave/requests', () => HttpResponse.json([])),
    );

    renderWithProviders(
      <AuthShell>
        <Performance />
        <TeamReports />
      </AuthShell>,
    );

    expect(await screen.findByRole('tab', { name: 'KPIs & SOPs' })).toBeInTheDocument();
    expect(screen.queryByText(/Initiate Dual-Reporting Review Cycle/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'KPIs & SOPs' }));
    expect(screen.queryByRole('button', { name: /Publish KPI/i })).not.toBeInTheDocument();
  });
});
