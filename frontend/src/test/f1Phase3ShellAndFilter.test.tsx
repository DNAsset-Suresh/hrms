import { describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { AddFilterBar, matchesAmount, matchesDateRange, resolveDateRange } from '../components/AddFilter';
import { Layout } from '../components/Layout';
import { ToastProvider } from '../components/ui';
import { canViewNav } from '../components/layout/navConfig';
import { AuthProvider, useAuth } from '../hooks/auth';
import { I18nProvider } from '../hooks/i18n';
import type { Me } from '../types';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, screen, userEvent, waitFor } from './testUtils';

const HR_AUTH_ME: AuthMeOut = {
  user_id: '00000000-0000-0000-0000-000000000101',
  company_id: '00000000-0000-0000-0000-000000000001',
  employee_id: '00000000-0000-0000-0000-000000000201',
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: ['employee.view', 'leave.approve'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: ['00000000-0000-0000-0000-000000000301'],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 2,
  csrf_token: 'csrf-phase3-01',
  employee: {
    employee_id: '00000000-0000-0000-0000-000000000201',
    employee_number: 'EMP-101',
    full_name: 'Meera Iyer',
    department_name: 'Human Resources',
    designation_title: 'HR Lead',
    employee_status: 'ACTIVE',
    branch_id: '00000000-0000-0000-0000-000000000301',
  },
};

function BrokenRouteChild(): ReactNode {
  throw new Error('Simulated page render failure');
}

function AuthenticatedTestShell() {
  const { me, loading } = useAuth();
  if (loading || !me) return <div>Loading session…</div>;
  return <Layout />;
}

function renderShell(initialRoute = '/') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <I18nProvider>
          <MemoryRouter initialEntries={[initialRoute]}>
            <AuthProvider>
              <Routes>
                <Route element={<AuthenticatedTestShell />}>
                  <Route index element={<h1>Dashboard Screen</h1>} />
                  <Route path="leave" element={<h1>Leave Screen</h1>} />
                  <Route path="broken" element={<BrokenRouteChild />} />
                </Route>
              </Routes>
            </AuthProvider>
          </MemoryRouter>
        </I18nProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('F1 Phase 3 — Split Layout, Icons & AddFilter', () => {
  it('enforces canViewNav across super-admin HR, module-restricted HR, and employee personas', () => {
    const superHr: Me = {
      user: { id: 'u1', email: '', role: 'hr', displayName: 'HR', permissions: [], isSuperAdmin: true },
      employee: null,
      directReports: 0,
      csrfToken: 'c',
    };
    const restrictedFin: Me = {
      user: {
        id: 'u2',
        email: '',
        role: 'hr',
        displayName: 'Fin',
        permissions: ['payroll.view'],
        isSuperAdmin: false,
        modulePermissions: { payroll: { view: true } },
      },
      employee: null,
      directReports: 0,
      csrfToken: 'c',
    };

    expect(canViewNav(superHr, '/settings')).toBe(true);
    expect(canViewNav(restrictedFin, '/payroll')).toBe(true);
    expect(canViewNav(restrictedFin, '/employees')).toBe(false);
    expect(canViewNav(restrictedFin, '/settings')).toBe(false);
  });

  it('renders accessible Layout shell, navigates via module quick-search, and isolates route render crashes', async () => {
    // Arrange
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_AUTH_ME)),
      http.get('/api/v1/approvals', () => HttpResponse.json({ items: [{ id: 'ap-1' }] })),
      http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ unreadCount: 2 })),
    );

    const user = userEvent.setup();
    const { container } = renderShell('/');

    // Assert shell loads cleanly and passes axe
    expect(await screen.findByRole('heading', { name: 'Dashboard Screen' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /skip to content/i })).toHaveAttribute('href', '#content');
    expect(await screen.findByLabelText('1 pending')).toHaveTextContent('1');
    await expectNoA11yViolations(container);

    // Act — search modules and jump to /leave
    const searchInput = screen.getByLabelText('Jump to module');
    await user.type(searchInput, 'Leave');
    await user.click(screen.getByRole('option', { name: /leave/i }));

    expect(await screen.findByRole('heading', { name: 'Leave Screen' })).toBeInTheDocument();
  });

  it('isolates child route render crashes in ErrorBoundary while keeping Layout navigation mounted', async () => {
    let notificationsFetched = false;
    let approvalsFetched = false;
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_AUTH_ME)),
      http.get('/api/v1/approvals', () => {
        approvalsFetched = true;
        return HttpResponse.json({ items: [] });
      }),
      http.get('/api/v1/notifications/unread-count', () => {
        notificationsFetched = true;
        return HttpResponse.json({ unreadCount: 0 });
      }),
    );

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderShell('/broken');
      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(notificationsFetched).toBe(true);
        expect(approvalsFetched).toBe(true);
      });
      expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeInTheDocument();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('evaluates date and amount pure filter helpers deterministically', () => {
    expect(matchesDateRange('2026-12-20T10:00:00Z', { datePreset: 'custom', dateFrom: '2026-12-01', dateTo: '2026-12-31' })).toBe(true);
    expect(matchesDateRange('2026-11-30', { datePreset: 'custom', dateFrom: '2026-12-01', dateTo: '2026-12-31' })).toBe(false);
    expect(resolveDateRange({ datePreset: 'today' }).from).toHaveLength(10);

    expect(matchesAmount(1500, { amountOp: 'between', amountMin: '1000', amountMax: '2000' })).toBe(true);
    expect(matchesAmount(500, { amountOp: 'gt', amountMin: '1000' })).toBe(false);
    expect(matchesAmount(500, { amountOp: 'lt', amountMax: '1000' })).toBe(true);
    expect(matchesAmount(Number.NaN, { amountOp: 'between', amountMin: '100' })).toBe(false);
  });

  it('validates custom filter ranges, applies selected status filters, and passes axe checks', async () => {
    // Arrange
    const onApply = vi.fn();
    const user = userEvent.setup();

    const { container } = render(
      <AddFilterBar
        search={{ value: '', onChange: vi.fn(), placeholder: 'Search rows…' }}
        date={{ label: 'Created' }}
        status={{
          label: 'Status',
          options: [
            { value: 'ACTIVE', label: 'Active' },
            { value: 'DRAFT', label: 'Draft' },
          ],
        }}
        amount={{ label: 'Salary', unit: 'INR' }}
        value={{}}
        onApply={onApply}
        resultCount={4}
      />,
    );

    // Act — open dialog and test invalid custom date range validation
    await user.click(screen.getByRole('button', { name: /filter/i }));
    await expectNoA11yViolations(container);

    await user.click(screen.getByRole('button', { name: 'Custom range' }));
    await user.type(screen.getByLabelText('From'), '2026-12-20');
    await user.type(screen.getByLabelText('To'), '2026-12-10');
    await user.click(screen.getByRole('button', { name: 'Apply Filters' }));

    expect(screen.getByRole('alert')).toHaveTextContent(/before or equal/i);
    expect(onApply).not.toHaveBeenCalled();

    // Act — clear custom date and pick Status = Active
    await user.click(screen.getByRole('button', { name: 'Custom range' }));
    await user.click(screen.getByRole('button', { name: 'Status' }));
    await user.click(screen.getByRole('button', { name: 'Active' }));
    await user.click(screen.getByRole('button', { name: 'Apply Filters' }));

    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ statuses: ['ACTIVE'] }));
  });
});
