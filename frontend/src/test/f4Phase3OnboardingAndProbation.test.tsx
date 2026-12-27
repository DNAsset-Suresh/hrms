import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { Onboarding } from '../pages/Onboarding';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, within } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const JOINER_ID = '00000000-0000-0000-0000-000000000102';
const JOINER_UID = '00000000-0000-0000-0000-000000000202';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const CHK_ID = '00000000-0000-0000-0000-000000000301';
const ITEM_ID = '00000000-0000-0000-0000-000000000302';
const FILE_ID = '00000000-0000-0000-0000-000000000401';
const TPL_ID = '00000000-0000-0000-0000-000000000501';
const PROV_ID = '00000000-0000-0000-0000-000000000601';
const EV_ID = '00000000-0000-0000-0000-000000000701';

function buildMe(role: 'HR_ADMIN' | 'EMPLOYEE'): AuthMeOut {
  return {
    user_id: USER_ID,
    company_id: COMP_ID,
    employee_id: EMP_ID,
    display_name: role === 'HR_ADMIN' ? 'Meera Iyer' : 'Arjun Nair',
    roles: [role],
    permissions: role === 'HR_ADMIN' ? ['onboarding.manage', 'employee.lifecycle.manage', 'employee.view'] : ['self.view', 'self.update'],
    allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
    explicit_denies: [],
    assigned_branch_ids: [BRANCH_ID],
    department_subtree_ids: [],
    team_ids: [],
    is_active: true,
    mfa_verified: true,
    direct_reports: role === 'HR_ADMIN' ? 2 : 0,
    csrf_token: 'csrf-f4-p3',
    employee: {
      employee_id: EMP_ID,
      employee_number: 'EMP-101',
      full_name: role === 'HR_ADMIN' ? 'Meera Iyer' : 'Arjun Nair',
      department_name: 'Engineering',
      designation_title: 'Engineer',
      employee_status: 'ACTIVE',
      branch_id: BRANCH_ID,
    },
  };
}

function AuthShell({ children }: { readonly children: React.ReactNode }) {
  return (
    <AuthProvider>
      <AuthGate>{children}</AuthGate>
    </AuthProvider>
  );
}

function AuthGate({ children }: { readonly children: React.ReactNode }) {
  const { me, loading } = useAuth();
  if (loading || !me) return <div>Loading session…</div>;
  return <>{children}</>;
}

describe('F4 Phase 3 — Onboarding Checklists, Joiner Activation & Probation Console', () => {
  beforeEach(() => {
    localStorage.removeItem('hrms-lang');
  });

  it('completes onboarding item with evidence, activates joiner, decides probation, and creates template', async () => {
    const user = userEvent.setup();
    let itemStatus = 'OPEN';
    let templates: Record<string, unknown>[] = [];

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(buildMe('HR_ADMIN'))),
      http.get('/api/v1/employees', () =>
        HttpResponse.json([{ employee_id: JOINER_ID, employee_number: 'EMP-405', display_name: 'Kavya Ramesh' }]),
      ),
      http.get('/api/v1/onboarding/checklists', () =>
        HttpResponse.json([
          {
            checklist_id: CHK_ID,
            employee_id: JOINER_ID,
            checklist_type: 'ONBOARDING',
            checklist_status: itemStatus === 'DONE' ? 'COMPLETED' : 'OPEN',
            items: [
              {
                item_id: ITEM_ID,
                checklist_id: CHK_ID,
                item_code: 'DOC_KYC_SUBMIT',
                owner_user_id: null,
                due_date: '2027-01-20',
                item_status: itemStatus,
                evidence_document_id: itemStatus === 'DONE' ? FILE_ID : null,
                completed_at: itemStatus === 'DONE' ? '2027-01-16T09:00:00Z' : null,
              },
            ],
          },
        ]),
      ),
      http.post('/api/v1/files/upload-url', () =>
        HttpResponse.json({ fileId: FILE_ID, uploadUrl: `/api/v1/files/${FILE_ID}/content`, headers: {} }, { status: 201 }),
      ),
      http.put(`/api/v1/files/${FILE_ID}/content`, () => new HttpResponse(null, { status: 204 })),
      http.post(`/api/v1/files/${FILE_ID}/complete`, () => HttpResponse.json({ fileId: FILE_ID, status: 'VERIFIED', sha256: 'sha' })),
      http.post(`/api/v1/onboarding/checklist-items/${ITEM_ID}/complete`, async ({ request }) => {
        const body = (await request.json()) as { item_status: string; evidence_document_id?: string | null };
        expect(body.evidence_document_id).toBe(FILE_ID);
        itemStatus = body.item_status;
        return HttpResponse.json({
          item_id: ITEM_ID,
          checklist_id: CHK_ID,
          item_code: 'DOC_KYC_SUBMIT',
          owner_user_id: USER_ID,
          due_date: '2027-01-20',
          item_status: itemStatus,
          evidence_document_id: FILE_ID,
          completed_at: '2027-01-16T09:00:00Z',
        });
      }),
      http.post(`/api/v1/onboarding/joiners/${JOINER_ID}/activate`, async ({ request }) => {
        const body = (await request.json()) as { user_id: string; shared_roles_to_request: string[] };
        expect(body.user_id).toBe(JOINER_UID);
        return HttpResponse.json({
          provisioning_request_id: PROV_ID,
          employee_id: JOINER_ID,
          request_type: 'JOINER',
          roles_to_add: body.shared_roles_to_request,
          request_status: 'PENDING',
          requested_at: '2027-01-16T10:00:00Z',
        });
      }),
      http.get('/api/v1/onboarding/probation/alerts', () =>
        HttpResponse.json([
          { employee_id: JOINER_ID, employee_number: 'EMP-405', probation_end_date: '2027-07-15', window_stage: 'T_30' },
        ]),
      ),
      http.post(`/api/v1/onboarding/probation/${JOINER_ID}/decide`, async ({ request }) => {
        const body = (await request.json()) as { action: string };
        expect(body.action).toBe('CONFIRMATION');
        return HttpResponse.json({ lifecycle_event_id: EV_ID, event_type: 'CONFIRMATION', event_status: 'APPLIED' });
      }),
      http.get('/api/v1/onboarding/templates', () => HttpResponse.json(templates)),
      http.post('/api/v1/onboarding/templates', async ({ request }) => {
        const body = (await request.json()) as { checklist_type: string; items: unknown[] };
        templates = [{ template_id: TPL_ID, checklist_type: body.checklist_type, designation_id: null, branch_id: null, items_json: body.items }];
        return HttpResponse.json({ template_id: TPL_ID, checklist_type: body.checklist_type }, { status: 201 });
      }),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Onboarding />
      </AuthShell>,
    );

    expect(await screen.findByText('DOC_KYC_SUBMIT')).toBeInTheDocument();
    expect(screen.getByText(/Kavya Ramesh/i)).toBeInTheDocument();

    // Complete checklist item with evidence upload
    await user.click(screen.getByRole('button', { name: 'Complete item' }));
    const itemDlg = await screen.findByRole('dialog');
    await user.upload(within(itemDlg).getByLabelText(/Evidence document/i), new File(['kyc'], 'kyc.pdf', { type: 'application/pdf' }));
    await user.click(within(itemDlg).getByRole('button', { name: 'Mark item done' }));
    expect(await screen.findByRole('cell', { name: 'DONE' })).toBeInTheDocument();

    // Activate joiner provisioning
    await user.click(screen.getByRole('button', { name: 'Activate joiner' }));
    const actDlg = await screen.findByRole('dialog');
    await user.type(within(actDlg).getByLabelText(/Shared Core User UUID/i), JOINER_UID);
    await user.click(within(actDlg).getByRole('button', { name: 'Submit activation' }));
    expect(await screen.findByText(PROV_ID)).toBeInTheDocument();

    // Probation review & decision
    await user.click(screen.getByRole('tab', { name: 'Probation Review' }));
    expect(await screen.findByText('T_30')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Decide probation' }));
    const probDlg = await screen.findByRole('dialog');
    await user.type(within(probDlg).getByLabelText(/Reason/i), 'Strong performance during probation');
    await user.click(within(probDlg).getByRole('button', { name: 'Submit decision' }));
    expect(await screen.findByText(EV_ID)).toBeInTheDocument();

    // Checklist template creation
    await user.click(screen.getByRole('tab', { name: 'Checklist Templates' }));
    await user.click(await screen.findByRole('button', { name: 'New template' }));
    const tplDlg = await screen.findByRole('dialog');
    await user.type(within(tplDlg).getByLabelText(/Item code/i), 'LAPTOP_ISSUE');
    await user.click(within(tplDlg).getByRole('button', { name: 'Save template' }));
    expect(await screen.findByText(TPL_ID)).toBeInTheDocument();

    await expectNoA11yViolations(container);
  });

  it('shows self-scoped Joining Checklist for EMPLOYEE callers without HR templates tab', async () => {
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(buildMe('EMPLOYEE'))),
      http.get('/api/v1/onboarding/checklists', () =>
        HttpResponse.json([
          {
            checklist_id: CHK_ID,
            employee_id: EMP_ID,
            checklist_type: 'ONBOARDING',
            checklist_status: 'OPEN',
            items: [
              {
                item_id: ITEM_ID,
                checklist_id: CHK_ID,
                item_code: 'POLICY_SIGN',
                owner_user_id: USER_ID,
                due_date: '2027-01-20',
                item_status: 'OPEN',
                evidence_document_id: null,
                completed_at: null,
              },
            ],
          },
        ]),
      ),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Onboarding />
      </AuthShell>,
    );

    expect(await screen.findByRole('heading', { name: 'Joining Checklist' })).toBeInTheDocument();
    expect(await screen.findByText('POLICY_SIGN')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Checklist Templates' })).not.toBeInTheDocument();
    await expectNoA11yViolations(container);
  });
});
