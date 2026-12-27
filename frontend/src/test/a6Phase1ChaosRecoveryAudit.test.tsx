import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { AuthProvider, useAuth } from '../hooks/auth';
import { AiAssistant } from '../pages/AiAssistant';
import { ApiError, get, setCsrf, setUnauthenticatedHandler, uploadFile } from '../services/api';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { renderWithProviders, screen, userEvent } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const EMP_ID = '00000000-0000-0000-0000-000000000101';

const CEO_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Vikram CEO',
  roles: ['CEO'],
  permissions: ['hr.dashboard.view', 'org.performance.view', 'self.view'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL', 'BOARD'],
  explicit_denies: [],
  assigned_branch_ids: [],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 0,
  csrf_token: 'csrf-chaos-a6',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'CEO-001',
    full_name: 'Vikram CEO',
    department_name: 'Executive',
    designation_title: 'CEO',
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

describe('A6 Phase 1 — Chaos Recovery, Network Faults & Crash Isolation', () => {
  afterEach(() => {
    setUnauthenticatedHandler(() => undefined);
    setCsrf('');
    vi.restoreAllMocks();
  });

  it('converts fetch network disconnects into typed NETWORK_ERROR ApiError instead of raw TypeError', async () => {
    server.use(
      http.get('/api/v1/org/branches', () => HttpResponse.error()),
    );

    await expect(get('/org/branches')).rejects.toMatchObject({
      name: 'ApiError',
      status: 0,
      code: 'NETWORK_ERROR',
    });
  });

  it('preserves user form input across HTML 502 outage and recovers on retry without blank screen', async () => {
    const user = userEvent.setup();
    let failGateway = true;

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(CEO_ME)),
      http.get('/api/v1/ai/interactions', () => HttpResponse.json([])),
      http.post('/api/v1/ai/chat', () => {
        if (failGateway) {
          return new HttpResponse('<html><body>502 Bad Gateway</body></html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        return HttpResponse.json({
          allowed: true,
          decision: 'ALLOW',
          reason_code: 'ALLOWED',
          decision_id: '00000000-0000-0000-0000-000000000777',
          resolved_action: 'employee.directory.view',
          resolved_resources: { company_id: COMP_ID },
          summary: 'Recovered active branch summary.',
          sources: ['HR-SCR-03'],
          data: { active_branch_count: 2 },
        });
      }),
    );

    renderWithProviders(
      <AuthShell>
        <AiAssistant />
      </AuthShell>,
    );

    const promptBox = await screen.findByLabelText(/Prompt/i);
    await user.type(promptBox, 'Show active branches');
    await user.click(screen.getByRole('button', { name: /Send to Assistant/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Request failed (502)');
    expect((screen.getByLabelText(/Prompt/i) as HTMLTextAreaElement).value).toBe('Show active branches');

    failGateway = false;
    await user.click(screen.getByRole('button', { name: /Send to Assistant/i }));
    expect(await screen.findByText(/Recovered active branch summary/i)).toBeInTheDocument();
  });

  it('triggers unauthenticated handler when step-2 upload PUT fails with 401 session expiry', async () => {
    setCsrf('csrf-a6');
    const expiredSpy = vi.fn();
    setUnauthenticatedHandler(expiredSpy);

    server.use(
      http.post('/api/v1/files/upload-url', () =>
        HttpResponse.json({
          fileId: '00000000-0000-0000-0000-000000000555',
          uploadUrl: '/api/v1/files/00000000-0000-0000-0000-000000000555/content',
          headers: { 'X-Upload-Token': 'tok-1', 'Content-Type': 'text/csv' },
        }),
      ),
      http.put('/api/v1/files/00000000-0000-0000-0000-000000000555/content', () =>
        HttpResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'Session expired mid-upload' } },
          { status: 401 },
        ),
      ),
    );

    const csvFile = new File(['col1,col2\n1,2'], 'test.csv', { type: 'text/csv' });
    Object.defineProperty(csvFile, 'arrayBuffer', {
      value: async () => new TextEncoder().encode('col1,col2\n1,2').buffer,
    });

    await expect(uploadFile(csvFile, 'document')).rejects.toBeInstanceOf(ApiError);
    expect(expiredSpy).toHaveBeenCalledTimes(1);
  });

  it('isolates rendering crashes inside ErrorBoundary without exposing internal errors and recovers on Try again', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    function CrashableWidget() {
      const [crashed, setCrashed] = useState(false);
      if (crashed) {
        throw new Error('SENSITIVE_INTERNAL_STACK_SECRET');
      }
      return (
        <button type="button" onClick={() => setCrashed(true)}>
          Trigger Widget Crash
        </button>
      );
    }

    renderWithProviders(
      <ErrorBoundary title="Section isolated">
        <CrashableWidget />
      </ErrorBoundary>,
    );

    await user.click(screen.getByRole('button', { name: /Trigger Widget Crash/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Section isolated');
    expect(alert).not.toHaveTextContent('SENSITIVE_INTERNAL_STACK_SECRET');

    await user.click(screen.getByRole('button', { name: /Try again/i }));
    expect(await screen.findByRole('button', { name: /Trigger Widget Crash/i })).toBeInTheDocument();
  });
});
