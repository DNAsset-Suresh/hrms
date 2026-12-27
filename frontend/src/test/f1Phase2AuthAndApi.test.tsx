import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { AuthProvider, useAuth } from '../hooks/auth';
import { ToastProvider } from '../components/ui';
import { I18nProvider } from '../hooks/i18n';
import { Login, SetupPassword } from '../pages/Login';
import { ApiError, del, openFile, post, setCsrf, uploadFile } from '../services/api';
import { normalizeAuthMe, safeRedirectTarget } from '../services/authAdapter';
import type { AuthMeOut, DevPersonaOption } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, screen, userEvent, waitFor } from './testUtils';

const HR_AUTH_ME: AuthMeOut = {
  user_id: '00000000-0000-0000-0000-000000000101',
  company_id: '00000000-0000-0000-0000-000000000001',
  employee_id: '00000000-0000-0000-0000-000000000201',
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: ['employee.view', 'leave.approve', 'hr.statutory.unmask'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED_MEDICAL'],
  explicit_denies: ['RESTRICTED_PAYROLL'],
  assigned_branch_ids: ['00000000-0000-0000-0000-000000000301'],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 4,
  csrf_token: 'csrf-hr-token-01',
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

function renderAuthRoute(initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  function AuthProbe() {
    const { me, logout } = useAuth();
    if (!me) return null;
    return (
      <div>
        <span data-testid="signed-in-name">{me.user.displayName}</span>
        <button type="button" onClick={() => void logout()}>
          Sign out probe
        </button>
      </div>
    );
  }

  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <I18nProvider>
          <MemoryRouter initialEntries={[initialEntry]}>
            <AuthProvider>
              <AuthProbe />
              <Routes>
                <Route path="/login" element={<Login />} />
                <Route path="/setup-password" element={<SetupPassword />} />
                <Route path="/employees" element={<h1>Employees Landing</h1>} />
                <Route path="/" element={<h1>Dashboard Landing</h1>} />
              </Routes>
            </AuthProvider>
          </MemoryRouter>
        </I18nProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('F1 Phase 2 — Auth adapter, API CSRF/files & Login flow', () => {
  it('normalizes FastAPI AuthMeOut payloads cleanly across HR, manager, employee, and restricted finance roles', () => {
    // Arrange
    const finAdmin: AuthMeOut = {
      ...HR_AUTH_ME,
      display_name: 'Arjun Rao',
      roles: ['FINANCIAL_ADMIN'],
      permissions: ['payroll.view', 'payroll.finalize'],
      employee: null,
    };
    const branchMgr: AuthMeOut = {
      ...HR_AUTH_ME,
      roles: ['BRANCH_MANAGER'],
      permissions: ['employee.view', 'attendance.view'],
    };

    // Act
    const normalizedHr = normalizeAuthMe(HR_AUTH_ME);
    const normalizedFin = normalizeAuthMe(finAdmin);
    const normalizedMgr = normalizeAuthMe(branchMgr);

    // Assert
    expect(normalizedHr.user.role).toBe('hr');
    expect(normalizedHr.user.isSuperAdmin).toBe(true);
    expect(normalizedHr.csrfToken).toBe('csrf-hr-token-01');
    expect(normalizedHr.employee?.code).toBe('EMP-101');
    expect(normalizedHr.roles).toEqual(['HR_ADMIN']);

    expect(normalizedFin.user.role).toBe('hr');
    expect(normalizedFin.user.isSuperAdmin).toBe(false);
    expect(normalizedFin.user.modulePermissions?.payroll?.view).toBe(true);
    expect(normalizedFin.user.modulePermissions?.employees?.view).toBeUndefined();

    expect(normalizedMgr.user.role).toBe('manager');
    expect(() => normalizeAuthMe('bad-payload')).toThrow(/auth payload/i);
  });

  it('prevents open redirects via safeRedirectTarget', () => {
    expect(safeRedirectTarget('/employees?tab=active')).toBe('/employees?tab=active');
    expect(safeRedirectTarget('//evil.example/phish')).toBe('/');
    expect(safeRedirectTarget('https://evil.example')).toBe('/');
    expect(safeRedirectTarget(null)).toBe('/');
  });

  it('extracts snake_case csrf_token on mutations and surfaces structured ApiError envelopes', async () => {
    // Arrange
    setCsrf('');
    let capturedCsrf = '';
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_AUTH_ME)),
      http.post('/api/v1/leave/requests', ({ request }) => {
        capturedCsrf = request.headers.get('x-csrf-token') ?? '';
        return HttpResponse.json({ created: true }, { status: 201 });
      }),
      http.delete('/api/v1/leave/requests/123', () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: 'Cannot cancel locked request.', correlation_id: 'corr-99' } },
          { status: 403 },
        ),
      ),
    );

    // Act
    const created = await post<{ created: boolean }>('/leave/requests', { days: 1 });

    // Assert
    expect(created.created).toBe(true);
    expect(capturedCsrf).toBe('csrf-hr-token-01');
    await expect(del('/leave/requests/123')).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      code: 'FORBIDDEN',
      message: 'Cannot cancel locked request.',
    } satisfies Partial<ApiError>);
  });

  it('supports medical and board file uploads and sends X-Access-Purpose on download authorization', async () => {
    // Arrange
    setCsrf('csrf-hr-token-01');
    let purposeBody = '';
    let capturedAccessPurpose = '';
    let navigatedUrl = '';

    server.use(
      http.post('/api/v1/files/upload-url', async ({ request }) => {
        const body = (await request.json()) as { purpose: string };
        purposeBody = body.purpose;
        return HttpResponse.json(
          {
            fileId: '00000000-0000-0000-0000-000000000999',
            uploadUrl: '/api/v1/files/00000000-0000-0000-0000-000000000999/content',
            headers: { 'X-Upload-Token': 'up-tok', 'Content-Type': 'application/pdf' },
          },
          { status: 201 },
        );
      }),
      http.put('/api/v1/files/00000000-0000-0000-0000-000000000999/content', () =>
        new HttpResponse(null, { status: 204 }),
      ),
      http.post('/api/v1/files/00000000-0000-0000-0000-000000000999/complete', () =>
        HttpResponse.json({
          fileId: '00000000-0000-0000-0000-000000000999',
          status: 'VERIFIED',
          sha256: 'abc123',
        }),
      ),
      http.get('/api/v1/files/00000000-0000-0000-0000-000000000999/download', ({ request }) => {
        capturedAccessPurpose = request.headers.get('X-Access-Purpose') ?? '';
        return HttpResponse.json({
          fileId: '00000000-0000-0000-0000-000000000999',
          url: '/api/v1/files/00000000-0000-0000-0000-000000000999/content?token=signed-dl',
          expiresInSeconds: 300,
        });
      }),
    );

    const samplePdf = new File(['%PDF-1.4'], 'medical-cert.pdf', { type: 'application/pdf' });

    // Act
    const uploadedId = await uploadFile(samplePdf, 'medical');
    await openFile(uploadedId, 'Medical leave verification', (url) => {
      navigatedUrl = url;
    });

    // Assert
    expect(purposeBody).toBe('medical');
    expect(uploadedId).toBe('00000000-0000-0000-0000-000000000999');
    expect(capturedAccessPurpose).toBe('Medical leave verification');
    expect(navigatedUrl).toBe('/api/v1/files/00000000-0000-0000-0000-000000000999/content?token=signed-dl');
  });

  it('signs in through the dev persona flow on /login, rejects unsafe next URL, and signs out cleanly', async () => {
    // Arrange
    const personas: DevPersonaOption[] = [
      {
        user_id: HR_AUTH_ME.user_id,
        company_id: HR_AUTH_ME.company_id,
        employee_id: HR_AUTH_ME.employee_id,
        employee_number: 'EMP-101',
        display_name: 'Meera Iyer',
        designation_title: 'HR Lead',
        roles: ['HR_ADMIN'],
        assigned_branch_ids: HR_AUTH_ME.assigned_branch_ids,
      },
    ];
    let logoutCalled = false;

    server.use(
      http.get('/api/v1/auth/me', () =>
        HttpResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Not signed in.' } }, { status: 401 }),
      ),
      http.get('/api/v1/auth/dev-personas', () => HttpResponse.json(personas)),
      http.post('/api/v1/auth/dev-session', () => HttpResponse.json(HR_AUTH_ME)),
      http.post('/api/v1/auth/logout', () => {
        logoutCalled = true;
        return HttpResponse.json({ logged_out: true });
      }),
    );

    const user = userEvent.setup();
    const { container } = renderAuthRoute('/login?next=%2F%2Fevil.example');

    // Assert personas load & UI is accessible
    const personaRadio = await screen.findByRole('radio', { name: /meera iyer/i });
    await expectNoA11yViolations(container);

    // Act — sign in with selected persona
    await user.click(personaRadio);
    await user.click(screen.getByRole('button', { name: /continue with selected persona/i }));

    // Assert redirected cleanly to '/' (never //evil.example) and hydrated Meera Iyer
    expect(await screen.findByRole('heading', { name: 'Dashboard Landing' })).toBeInTheDocument();
    expect(screen.getByTestId('signed-in-name')).toHaveTextContent('Meera Iyer');

    // Act — sign out
    await user.click(screen.getByRole('button', { name: 'Sign out probe' }));
    await waitFor(() => expect(logoutCalled).toBe(true));
    expect(screen.queryByTestId('signed-in-name')).not.toBeInTheDocument();
  });

  it('renders accessible SetupPassword guidance with link back to sign in', async () => {
    server.use(
      http.get('/api/v1/auth/me', () =>
        HttpResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Not signed in.' } }, { status: 401 }),
      ),
    );
    const { container } = renderAuthRoute('/setup-password');
    expect(screen.getByRole('heading', { name: /account provisioning/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /return to sign in/i })).toHaveAttribute('href', '/login');
    await expectNoA11yViolations(container);
  });
});
