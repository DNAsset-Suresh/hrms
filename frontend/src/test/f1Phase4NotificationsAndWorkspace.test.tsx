import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { NotificationBell } from '../components/NotificationBell';
import { ToastProvider } from '../components/ui';
import { AuthProvider, useAuth } from '../hooks/auth';
import { I18nProvider } from '../hooks/i18n';
import { MyWorkspace } from '../pages/MyWorkspace';
import { Notifications } from '../pages/Notifications';
import { setCsrf } from '../services/api';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, waitFor } from './testUtils';

const EMP_AUTH_ME: AuthMeOut = {
  user_id: '00000000-0000-0000-0000-000000000101',
  company_id: '00000000-0000-0000-0000-000000000001',
  employee_id: '00000000-0000-0000-0000-000000000201',
  display_name: 'Meera Iyer',
  roles: ['EMPLOYEE'],
  permissions: ['self.view', 'self.update', 'leave.self', 'attendance.self'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: ['00000000-0000-0000-0000-000000000301'],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: false,
  direct_reports: 0,
  csrf_token: 'csrf-phase4-01',
  employee: {
    employee_id: '00000000-0000-0000-0000-000000000201',
    employee_number: 'EMP-101',
    full_name: 'Meera Iyer',
    department_name: 'Operations',
    designation_title: 'Associate',
    employee_status: 'ACTIVE',
    branch_id: '00000000-0000-0000-0000-000000000301',
  },
};

function WorkspaceAuthGuard({ children }: { readonly children: ReactNode }) {
  const { me, loading } = useAuth();
  if (loading || !me) return <div>Loading session…</div>;
  return <>{children}</>;
}

function renderWithAuth(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <I18nProvider>
          <MemoryRouter>
            <AuthProvider>
              <WorkspaceAuthGuard>{ui}</WorkspaceAuthGuard>
            </AuthProvider>
          </MemoryRouter>
        </I18nProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('F1 Phase 4 — NotificationBell polling, Notifications & MyWorkspace (HR-SCR-05)', () => {
  it('polls unread count via REST without Socket.IO and handles mark read / read-all / dismiss', async () => {
    // Arrange
    setCsrf('csrf-phase4-bell');
    let readCalled = false;
    let readAllCalled = false;
    let deletedId = '';

    server.use(
      http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ unreadCount: 2 })),
      http.get('/api/v1/notifications', () =>
        HttpResponse.json({
          unreadCount: 2,
          items: [
            {
              id: '00000000-0000-0000-0000-000000000701',
              _id: '00000000-0000-0000-0000-000000000701',
              type: 'leave_decision',
              title: 'Leave Approved',
              message: 'Your casual leave request was approved.',
              actionUrl: '/leave',
              read: false,
              createdAt: '2026-12-26T10:00:00Z',
            },
          ],
        }),
      ),
      http.post('/api/v1/notifications/00000000-0000-0000-0000-000000000701/read', () => {
        readCalled = true;
        return HttpResponse.json({ notificationId: '00000000-0000-0000-0000-000000000701', read: true });
      }),
      http.post('/api/v1/notifications/read-all', () => {
        readAllCalled = true;
        return HttpResponse.json({ markedCount: 2, unreadCount: 0 });
      }),
      http.delete('/api/v1/notifications/00000000-0000-0000-0000-000000000701', () => {
        deletedId = '00000000-0000-0000-0000-000000000701';
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const user = userEvent.setup();
    const { container } = renderWithProviders(<NotificationBell />);

    // Assert badge appears
    const bell = await screen.findByRole('button', { name: 'Notifications (2 unread)' });
    await expectNoA11yViolations(container);

    // Act — open panel, mark read, mark all read, dismiss
    await user.click(bell);
    expect(await screen.findByText('Leave Approved')).toBeInTheDocument();
    await expectNoA11yViolations(container);

    await user.click(screen.getByRole('button', { name: 'Mark read' }));
    await waitFor(() => expect(readCalled).toBe(true));

    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(readAllCalled).toBe(true));

    await user.click(screen.getByRole('button', { name: 'Delete Leave Approved' }));
    await waitFor(() => expect(deletedId).toBe('00000000-0000-0000-0000-000000000701'));
  });

  it('renders Notifications page using FastAPI query params (include_read, limit, offset) cleanly', async () => {
    // Arrange
    let requestedIncludeRead = 'true';
    server.use(
      http.get('/api/v1/notifications', ({ request }) => {
        const url = new URL(request.url);
        requestedIncludeRead = url.searchParams.get('include_read') ?? 'true';
        return HttpResponse.json({
          unreadCount: 1,
          items: [
            {
              id: '00000000-0000-0000-0000-000000000702',
              _id: '00000000-0000-0000-0000-000000000702',
              type: 'onboarding_task',
              title: 'Upload ID proof',
              message: 'Please complete your joining checklist.',
              actionUrl: '/onboarding',
              read: false,
              createdAt: '2026-12-26T09:00:00Z',
            },
          ],
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = renderWithProviders(<Notifications />);

    expect(await screen.findByText('Upload ID proof')).toBeInTheDocument();
    await expectNoA11yViolations(container);

    await user.selectOptions(screen.getByLabelText('Filter read status'), 'false');
    await waitFor(() => expect(requestedIncludeRead).toBe('false'));
  });

  it('hydrates MyWorkspace (HR-SCR-05) from /api/v1/me*, adds emergency contact, and submits NAME change request', async () => {
    // Arrange
    let postedContact: unknown = null;
    let postedChange: unknown = null;

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(EMP_AUTH_ME)),
      http.get('/api/v1/me', () =>
        HttpResponse.json({
          employee_id: EMP_AUTH_ME.employee_id,
          company_id: EMP_AUTH_ME.company_id,
          employee_number: 'EMP-101',
          user_id: EMP_AUTH_ME.user_id,
          first_name: 'Meera',
          last_name: 'Iyer',
          preferred_name: null,
          gender: 'FEMALE',
          work_email: 'meera@dnasset.example',
          employment_type: 'PERMANENT',
          joining_date: '2024-06-01',
          probation_end_date: '2024-12-01',
          confirmation_date: '2024-12-01',
          employee_status: 'ACTIVE',
          separation_date: null,
          sensitivity_class: 'CONFIDENTIAL',
        }),
      ),
      http.get('/api/v1/me/contacts', () =>
        HttpResponse.json([
          {
            employee_contact_id: '00000000-0000-0000-0000-000000000801',
            contact_type: 'PERSONAL_MOBILE',
            name: 'Meera',
            relationship: 'Self',
            masked_value: '******3210',
            address_id: null,
          },
        ]),
      ),
      http.get('/api/v1/me/change-requests', () =>
        HttpResponse.json([
          {
            change_request_id: '00000000-0000-0000-0000-000000000901',
            employee_id: EMP_AUTH_ME.employee_id,
            change_type: 'BANK',
            evidence_document_id: null,
            request_status: 'PENDING',
            decided_by_user_id: null,
            decision_reason: null,
            created_at: '2026-12-20T08:00:00Z',
          },
        ]),
      ),
      http.get('/api/v1/leave/balances', () =>
        HttpResponse.json([
          {
            employee_id: EMP_AUTH_ME.employee_id,
            leave_type_id: '00000000-0000-0000-0000-000000000401',
            leave_code: 'CL',
            leave_name: 'Casual Leave',
            balance_days: '6.5',
          },
        ]),
      ),
      http.post('/api/v1/me/contacts', async ({ request }) => {
        postedContact = await request.json();
        return HttpResponse.json(
          {
            employee_contact_id: '00000000-0000-0000-0000-000000000802',
            contact_type: 'EMERGENCY',
            name: 'Ravi Iyer',
            relationship: 'Spouse',
            masked_value: '******9999',
            address_id: null,
          },
          { status: 201 },
        );
      }),
      http.post('/api/v1/me/change-requests', async ({ request }) => {
        postedChange = await request.json();
        return HttpResponse.json(
          {
            change_request_id: '00000000-0000-0000-0000-000000000902',
            employee_id: EMP_AUTH_ME.employee_id,
            change_type: 'NAME',
            evidence_document_id: null,
            request_status: 'PENDING',
            decided_by_user_id: null,
            decision_reason: null,
            created_at: '2026-12-26T11:00:00Z',
          },
          { status: 201 },
        );
      }),
    );

    const user = userEvent.setup();
    const { container } = renderWithAuth(<MyWorkspace />);

    // Assert profile, contacts, change requests, and leave balances load
    expect(await screen.findByText('EMP-101')).toBeInTheDocument();
    expect(screen.getByText('******3210')).toBeInTheDocument();
    expect(screen.getByText('Casual Leave')).toBeInTheDocument();
    expect(screen.getByText('6.5')).toBeInTheDocument();
    await expectNoA11yViolations(container);

    // Act — submit new contact
    await user.click(screen.getByRole('button', { name: 'Add contact' }));
    await user.selectOptions(screen.getByLabelText('Contact type'), 'EMERGENCY');
    await user.type(screen.getByLabelText('Contact name'), 'Ravi Iyer');
    await user.type(screen.getByLabelText('Relationship'), 'Spouse');
    await user.type(screen.getByLabelText('Phone, email, or address'), '+919876549999');
    await user.click(screen.getByRole('button', { name: 'Save contact' }));

    await waitFor(() =>
      expect(postedContact).toEqual({
        contact_type: 'EMERGENCY',
        name: 'Ravi Iyer',
        relationship: 'Spouse',
        value: '+919876549999',
      }),
    );

    // Act — submit NAME change request
    await user.click(screen.getByRole('button', { name: 'Request change' }));
    await user.selectOptions(screen.getByLabelText('Change type'), 'NAME');
    await user.type(screen.getByLabelText('First name'), 'Meera');
    await user.type(screen.getByLabelText('Last name'), 'Subramanian');
    await user.click(screen.getByRole('button', { name: 'Submit request' }));

    await waitFor(() =>
      expect(postedChange).toEqual({
        change_type: 'NAME',
        proposed_values: { first_name: 'Meera', last_name: 'Subramanian' },
      }),
    );
  });
});
