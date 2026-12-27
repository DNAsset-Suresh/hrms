import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { App } from '../App';
import { AuthProvider } from '../hooks/auth';
import { createAppQueryClient } from '../lib/queryClient';
import { ApiError } from '../services/api';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const USER_ID = '00000000-0000-0000-0000-000000000099';

const HR_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: [
    'org.configure',
    'employee.view',
    'attendance.view',
    'leave.approve',
    'employee.change.approve',
    'talent.requisition.approve',
    'lifecycle.approve',
    'governance.manage',
    'performance.view',
    'report.view',
    'onboarding.manage',
  ],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 1,
  csrf_token: 'csrf-d3-3',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'EMP-101',
    full_name: 'Meera Iyer',
    department_name: 'Human Resources',
    designation_title: 'HR Lead',
    employee_status: 'ACTIVE',
    branch_id: BRANCH_ID,
  },
};

describe('D3 Phase 3 — QueryClient Tuning, Vendor Chunking & App Route-Shell E2E', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('configures shared production vs test QueryClient defaults deterministically', () => {
    const prodClient = createAppQueryClient('production');
    const prodDefaults = prodClient.getDefaultOptions().queries;
    expect(prodDefaults?.staleTime).toBe(30_000);
    expect(prodDefaults?.gcTime).toBe(300_000);
    expect(prodDefaults?.refetchOnWindowFocus).toBe(true);

    const retryFn = prodDefaults?.retry;
    expect(typeof retryFn).toBe('function');
    if (typeof retryFn === 'function') {
      expect(retryFn(0, new ApiError(403, 'FORBIDDEN', 'Denied'))).toBe(false);
      expect(retryFn(0, new ApiError(404, 'NOT_FOUND', 'Missing'))).toBe(false);
      expect(retryFn(0, new ApiError(503, 'UNAVAILABLE', 'Busy'))).toBe(true);
      expect(retryFn(1, new ApiError(503, 'UNAVAILABLE', 'Busy'))).toBe(false);
    }

    const testClient = createAppQueryClient('test');
    const testDefaults = testClient.getDefaultOptions().queries;
    expect(testDefaults?.staleTime).toBe(30_000);
    expect(testDefaults?.refetchOnWindowFocus).toBe(false);
    expect(testDefaults?.retry).toBe(false);
  });

  it('navigates App routes (/ -> /employees -> /performance -> /approvals -> /analytics) through AuthProvider + Gate + axe', async () => {
    const user = userEvent.setup();
    let employeesCalls = 0;

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/notifications', () => HttpResponse.json([])),
      http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ unread_count: 0 })),
      http.get('/api/v1/approvals', () => HttpResponse.json({ items: [] })),
      http.get('/api/v1/payroll/payslips/me', () => HttpResponse.json([])),
      http.get('/api/v1/employees', () => {
        employeesCalls += 1;
        return HttpResponse.json([]);
      }),
      http.get('/api/v1/org/companies', () => HttpResponse.json([])),
      http.get('/api/v1/org/branches', () => HttpResponse.json([])),
      http.get('/api/v1/org/departments', () => HttpResponse.json([])),
      http.get('/api/v1/org/designations', () => HttpResponse.json([])),
      http.get('/api/v1/org/teams', () => HttpResponse.json([])),
      http.get('/api/v1/attendance/records', () => HttpResponse.json([])),
      http.get('/api/v1/attendance/exceptions', () => HttpResponse.json([])),
      http.get('/api/v1/attendance/regularisations', () => HttpResponse.json([])),
      http.get('/api/v1/leave/requests', () => HttpResponse.json([])),
      http.get('/api/v1/employees/change-requests', () => HttpResponse.json([])),
      http.get('/api/v1/talent/requisitions', () => HttpResponse.json([])),
      http.get('/api/v1/talent/applications', () => HttpResponse.json([])),
      http.get('/api/v1/talent/candidates', () => HttpResponse.json([])),
      http.get('/api/v1/talent/interviews', () => HttpResponse.json([])),
      http.get('/api/v1/lifecycle/events', () => HttpResponse.json([])),
      http.get('/api/v1/governance/role-mappings', () => HttpResponse.json([])),
      http.get('/api/v1/onboarding/probation/alerts', () => HttpResponse.json([])),
      http.get('/api/v1/onboarding/checklists', () => HttpResponse.json([])),
      http.get('/api/v1/performance/sops/pending', () => HttpResponse.json([])),
      http.get('/api/v1/performance/sops', () => HttpResponse.json([])),
      http.get('/api/v1/performance/kpis', () => HttpResponse.json([])),
      http.get('/api/v1/performance/goals', () => HttpResponse.json([])),
      http.get('/api/v1/performance/reviews', () => HttpResponse.json([])),
      http.get('/api/v1/reports/exports', () => HttpResponse.json([])),
      http.get('/api/v1/reporting/metrics', () => HttpResponse.json([])),
      http.get('/api/v1/reporting/exports', () => HttpResponse.json([])),
    );

    const { container } = renderWithProviders(
      <AuthProvider>
        <App />
      </AuthProvider>,
      { route: '/' },
    );

    expect(await screen.findByText(/Quick Actions/i, {}, { timeout: 5000 })).toBeInTheDocument();
    await expectNoA11yViolations(container);

    await user.click(screen.getAllByRole('link', { name: /Employees/i })[0]!);
    expect(await screen.findByRole('heading', { name: /Employees/i }, { timeout: 5000 })).toBeInTheDocument();

    await user.click(screen.getAllByRole('link', { name: /Performance/i })[0]!);
    expect(await screen.findByRole('heading', { name: /Performance/i }, { timeout: 5000 })).toBeInTheDocument();

    await user.click(screen.getAllByRole('link', { name: /Approvals/i })[0]!);
    expect(await screen.findByRole('heading', { name: /Approvals/i }, { timeout: 5000 })).toBeInTheDocument();

    await user.click(screen.getAllByRole('link', { name: /Analytics/i })[0]!);
    expect(await screen.findByText(/Executive Rollups & Exports/i, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    await expectNoA11yViolations(container);

    // Navigating back to Dashboard within 30s staleTime reuses cached queries without refetching.
    const callsBeforeReturn = employeesCalls;
    await user.click(screen.getAllByRole('link', { name: /Dashboard/i })[0]!);
    expect(await screen.findByText(/Quick Actions/i, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(employeesCalls).toBe(callsBeforeReturn);
  });
});
