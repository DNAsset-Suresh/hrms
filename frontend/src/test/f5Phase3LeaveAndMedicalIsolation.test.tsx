import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { Leave } from '../pages/Leave';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, within } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const OTHER_EMP_ID = '00000000-0000-0000-0000-000000000102';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const LT_CL_ID = '00000000-0000-0000-0000-000000000201';
const LT_SL_ID = '00000000-0000-0000-0000-000000000202';
const LR_ID = '00000000-0000-0000-0000-000000000301';
const FILE_ID = '00000000-0000-0000-0000-000000000401';
const LD_ID = '00000000-0000-0000-0000-000000000501';

const HR_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: ['leave.manage', 'leave.approve', 'leave.recommend', 'leave.view', 'leave.self', 'employee.view'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED_MEDICAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 2,
  csrf_token: 'csrf-f5-p3',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'EMP-101',
    full_name: 'Meera Iyer',
    department_name: 'Human Resources',
    designation_title: 'Lead',
    employee_status: 'ACTIVE',
    branch_id: BRANCH_ID,
  },
};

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

describe('F5 Phase 3 — Leave Balances, Workflow & RESTRICTED_MEDICAL Document Isolation', () => {
  beforeEach(() => {
    localStorage.removeItem('hrms-lang');
  });

  it('displays ledger balances, applies leave with medical certificate, recommends/approves, and sends X-Access-Purpose', async () => {
    const user = userEvent.setup();
    let seenPurposeHeader = '';
    let requests: {
      leave_request_id: string;
      employee_id: string;
      leave_type_id: string;
      from_date: string;
      to_date: string;
      half_day_session: string | null;
      days_requested: string;
      reason: string | null;
      is_loss_of_pay: boolean;
      request_status: string;
    }[] = [
      {
        leave_request_id: '00000000-0000-0000-0000-000000000399',
        employee_id: OTHER_EMP_ID,
        leave_type_id: LT_CL_ID,
        from_date: '2027-01-05',
        to_date: '2027-01-06',
        half_day_session: null,
        days_requested: '2.00',
        reason: 'Family travel',
        is_loss_of_pay: false,
        request_status: 'PENDING',
      },
    ];

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/employees', () =>
        HttpResponse.json([
          { employee_id: EMP_ID, employee_number: 'EMP-101', display_name: 'Meera Iyer' },
          { employee_id: OTHER_EMP_ID, employee_number: 'EMP-102', display_name: 'Ravi Shankar' },
        ]),
      ),
      http.get('/api/v1/leave/types', () =>
        HttpResponse.json([
          { leave_type_id: LT_CL_ID, company_id: COMP_ID, leave_code: 'CL', leave_name: 'Casual Leave', is_paid: true, allows_half_day: true, requires_document_after_days: null },
          { leave_type_id: LT_SL_ID, company_id: COMP_ID, leave_code: 'SL', leave_name: 'Sick Leave', is_paid: true, allows_half_day: true, requires_document_after_days: 2 },
        ]),
      ),
      http.get('/api/v1/leave/policies', () => HttpResponse.json([])),
      http.get('/api/v1/leave/balances', () =>
        HttpResponse.json([
          { employee_id: EMP_ID, leave_type_id: LT_CL_ID, leave_code: 'CL', leave_name: 'Casual Leave', balance_days: '8.00' },
          { employee_id: EMP_ID, leave_type_id: LT_SL_ID, leave_code: 'SL', leave_name: 'Sick Leave', balance_days: '5.50' },
        ]),
      ),
      http.get('/api/v1/leave/requests', () => HttpResponse.json(requests)),
      http.post('/api/v1/files/upload-url', () =>
        HttpResponse.json({ fileId: FILE_ID, uploadUrl: `/api/v1/files/${FILE_ID}/content`, headers: {} }, { status: 201 }),
      ),
      http.put(`/api/v1/files/${FILE_ID}/content`, () => new HttpResponse(null, { status: 204 })),
      http.post(`/api/v1/files/${FILE_ID}/complete`, () => HttpResponse.json({ fileId: FILE_ID, status: 'VERIFIED', sha256: 'abc' })),
      http.post('/api/v1/leave/requests', async ({ request }) => {
        const body = (await request.json()) as { leave_type_id: string; from_date: string; to_date: string; reason: string; confirm_loss_of_pay?: boolean };
        const created = {
          leave_request_id: LR_ID,
          employee_id: EMP_ID,
          leave_type_id: body.leave_type_id,
          from_date: body.from_date,
          to_date: body.to_date,
          half_day_session: null,
          days_requested: '3.00',
          reason: body.reason,
          is_loss_of_pay: Boolean(body.confirm_loss_of_pay),
          request_status: 'PENDING',
        };
        requests = [created, ...requests];
        return HttpResponse.json(created, { status: 201 });
      }),
      http.post(`/api/v1/leave/requests/${LR_ID}/documents`, () =>
        HttpResponse.json(
          { leave_document_id: LD_ID, leave_request_id: LR_ID, document_id: FILE_ID, sensitivity_class: 'RESTRICTED_MEDICAL', verified_by_user_id: null, verified_at: null },
          { status: 201 },
        ),
      ),
      http.get(`/api/v1/leave/documents/${LD_ID}`, ({ request }) => {
        seenPurposeHeader = request.headers.get('X-Access-Purpose') ?? '';
        return HttpResponse.json({
          leave_document_id: LD_ID,
          leave_request_id: LR_ID,
          document_id: FILE_ID,
          sensitivity_class: 'RESTRICTED_MEDICAL',
          verified_by_user_id: null,
          verified_at: null,
        });
      }),
      http.post('/api/v1/leave/requests/00000000-0000-0000-0000-000000000399/decide', () => {
        requests = requests.map((r) =>
          r.leave_request_id === '00000000-0000-0000-0000-000000000399'
            ? { ...r, request_status: 'APPROVED' }
            : r,
        );
        return HttpResponse.json(requests.find((r) => r.leave_request_id === '00000000-0000-0000-0000-000000000399')!);
      }),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Leave />
      </AuthShell>,
    );

    expect(await screen.findByText('8.00')).toBeInTheDocument();
    expect(screen.getByText('5.50')).toBeInTheDocument();

    // 1. Apply leave with attached medical document
    await user.click(screen.getByRole('button', { name: 'Apply leave' }));
    const dlg = await screen.findByRole('dialog');
    await user.selectOptions(within(dlg).getByLabelText(/Leave type/i), LT_SL_ID);
    await user.type(within(dlg).getByLabelText(/Reason/i), 'Viral fever recovery');
    await user.upload(within(dlg).getByLabelText(/Medical certificate/i), new File(['med'], 'cert.pdf', { type: 'application/pdf' }));
    await user.click(within(dlg).getByRole('button', { name: 'Submit leave request' }));
    expect(await screen.findByText('Viral fever recovery')).toBeInTheDocument();

    // 2. Inspect RESTRICTED_MEDICAL doc with explicit purpose
    await user.click(screen.getByRole('button', { name: 'Verify medical doc' }));
    const medDlg = await screen.findByRole('dialog');
    await user.type(within(medDlg).getByLabelText(/Leave document UUID/i), LD_ID);
    await user.type(within(medDlg).getByLabelText(/Access purpose/i), 'Medical certificate audit');
    await user.click(within(medDlg).getByRole('button', { name: 'Read medical metadata' }));
    expect(await within(medDlg).findByText('RESTRICTED_MEDICAL')).toBeInTheDocument();
    expect(seenPurposeHeader).toBe('Medical certificate audit');
    await user.click(within(medDlg).getAllByRole('button', { name: 'Close' })[0]!);

    // 3. Approve team request in Approvals Queue (self request shows SoD 'Self')
    await user.click(screen.getByRole('tab', { name: 'Approvals Queue' }));
    const teamCell = await screen.findByText('Family travel');
    const teamRow = teamCell.closest('tr')!;
    await user.click(within(teamRow).getByRole('button', { name: 'Approve leave' }));
    expect(await screen.findByRole('cell', { name: 'APPROVED' })).toBeInTheDocument();

    await expectNoA11yViolations(container);
  });
});
