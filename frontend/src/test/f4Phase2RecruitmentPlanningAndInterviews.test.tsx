import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { Interviews } from '../pages/Interviews';
import { Planning } from '../pages/Planning';
import { Recruitment } from '../pages/Recruitment';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, within } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const OFFICE_ID = '00000000-0000-0000-0000-000000000021';
const DEPT_ID = '00000000-0000-0000-0000-000000000031';
const DESIG_ID = '00000000-0000-0000-0000-000000000041';
const POS_1 = '00000000-0000-0000-0000-000000000051';
const POS_2 = '00000000-0000-0000-0000-000000000052';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const REQ_ID = '00000000-0000-0000-0000-000000000201';
const CAND_ID = '00000000-0000-0000-0000-000000000301';
const APP_ID = '00000000-0000-0000-0000-000000000401';
const INT_ID = '00000000-0000-0000-0000-000000000501';
const OFFER_ID = '00000000-0000-0000-0000-000000000601';
const NEW_EMP_ID = '00000000-0000-0000-0000-000000000701';
const CHK_ID = '00000000-0000-0000-0000-000000000801';
const FILE_ID = '00000000-0000-0000-0000-000000000901';

const HR_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: ['recruitment.manage', 'employee.view', 'org.configure'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 2,
  csrf_token: 'csrf-f4-p2',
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

const ORG_HANDLERS = [
  http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
  http.get('/api/v1/org/branches', () =>
    HttpResponse.json([
      {
        branch_id: BRANCH_ID,
        company_id: COMP_ID,
        office_id: OFFICE_ID,
        branch_code: 'BR-CHN',
        branch_name: 'Chennai HQ',
        is_head_office: true,
        reporting_pattern: 'HEAD_OFFICE',
        branch_manager_position_id: null,
        opened_on: '2024-01-01',
        closed_on: null,
        branch_status: 'ACTIVE',
      },
    ]),
  ),
  http.get('/api/v1/org/departments', () =>
    HttpResponse.json([
      {
        department_id: DEPT_ID,
        company_id: COMP_ID,
        branch_id: BRANCH_ID,
        parent_department_id: null,
        department_code: 'ENG',
        department_name: 'Engineering',
        head_position_id: null,
        valid_from: '2024-01-01',
        valid_until: null,
      },
    ]),
  ),
  http.get('/api/v1/org/designations', () =>
    HttpResponse.json([
      {
        designation_id: DESIG_ID,
        company_id: COMP_ID,
        designation_code: 'SWE',
        title: 'Software Engineer',
        title_ta: null,
        role_category: 'BRANCH_FUNCTIONAL',
        default_grade_id: null,
        is_active: true,
      },
    ]),
  ),
];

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

describe('F4 Phase 2 — Planning, Recruitment Decomposition & Assigned Interviews', () => {
  beforeEach(() => {
    localStorage.removeItem('hrms-lang');
  });

  it('derives Planning departmental position & requisition counts from FastAPI org + talent APIs', async () => {
    server.use(
      ...ORG_HANDLERS,
      http.get('/api/v1/org/positions', () =>
        HttpResponse.json([
          {
            position_id: POS_1,
            company_id: COMP_ID,
            position_code: 'POS-ENG-1',
            designation_id: DESIG_ID,
            branch_id: BRANCH_ID,
            department_id: DEPT_ID,
            team_id: null,
            grade_id: null,
            reports_to_position_id: null,
            position_status: 'FILLED',
            valid_from: '2024-01-01',
            valid_until: null,
          },
          {
            position_id: POS_2,
            company_id: COMP_ID,
            position_code: 'POS-ENG-2',
            designation_id: DESIG_ID,
            branch_id: BRANCH_ID,
            department_id: DEPT_ID,
            team_id: null,
            grade_id: null,
            reports_to_position_id: null,
            position_status: 'VACANT',
            valid_from: '2024-01-01',
            valid_until: null,
          },
        ]),
      ),
      http.get('/api/v1/talent/requisitions', () =>
        HttpResponse.json([
          {
            requisition_id: REQ_ID,
            requisition_reference: 'REQ-2026-09',
            position_id: POS_2,
            proposed_designation_id: DESIG_ID,
            branch_id: BRANCH_ID,
            department_id: DEPT_ID,
            headcount: 3,
            reason: 'EXPANSION',
            hiring_manager_employee_id: EMP_ID,
            requisition_status: 'OPEN',
          },
        ]),
      ),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Planning />
      </AuthShell>,
    );

    expect(await screen.findByText('Engineering')).toBeInTheDocument();
    expect(await screen.findByText('Chennai HQ')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open requisition' })).toHaveAttribute('href', '/recruitment');
    await expectNoA11yViolations(container);
  });

  it('drives Requisitions, Candidate resume upload, Applications, Interviews & Offer Acceptance in Recruitment', async () => {
    const user = userEvent.setup();
    let reqs: Record<string, unknown>[] = [];
    let cands: Record<string, unknown>[] = [];
    let apps: Record<string, unknown>[] = [];
    let ivs: Record<string, unknown>[] = [];
    let offers: Record<string, unknown>[] = [];

    server.use(
      ...ORG_HANDLERS,
      http.get('/api/v1/org/positions', () => HttpResponse.json([])),
      http.get('/api/v1/employees', () =>
        HttpResponse.json([{ employee_id: EMP_ID, employee_number: 'EMP-101', display_name: 'Meera Iyer' }]),
      ),
      http.get('/api/v1/talent/requisitions', () => HttpResponse.json(reqs)),
      http.post('/api/v1/talent/requisitions', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        reqs = [{ requisition_id: REQ_ID, position_id: null, department_id: null, ...body, requisition_status: 'PENDING_APPROVAL' }];
        return HttpResponse.json(reqs[0], { status: 201 });
      }),
      http.post(`/api/v1/talent/requisitions/${REQ_ID}/approvals/1`, () => {
        reqs = [{ ...reqs[0], requisition_status: 'OPEN' }];
        return HttpResponse.json(reqs[0]);
      }),
      http.get('/api/v1/talent/candidates', () => HttpResponse.json(cands)),
      http.post('/api/v1/files/upload-url', () =>
        HttpResponse.json({ fileId: FILE_ID, uploadUrl: `/api/v1/files/${FILE_ID}/content`, headers: {} }, { status: 201 }),
      ),
      http.put(`/api/v1/files/${FILE_ID}/content`, () => new HttpResponse(null, { status: 204 })),
      http.post(`/api/v1/files/${FILE_ID}/complete`, () => HttpResponse.json({ fileId: FILE_ID, status: 'VERIFIED', sha256: 'abc' })),
      http.post('/api/v1/talent/candidates', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        cands = [{ candidate_id: CAND_ID, mobile: null, consent_to_retain_until: null, ...body }];
        return HttpResponse.json(cands[0], { status: 201 });
      }),
      http.get('/api/v1/talent/applications', () => HttpResponse.json(apps)),
      http.post('/api/v1/talent/applications', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        apps = [{ application_id: APP_ID, ...body, application_stage: 'APPLIED' }];
        return HttpResponse.json(apps[0], { status: 201 });
      }),
      http.get('/api/v1/talent/interviews', () => HttpResponse.json(ivs)),
      http.post('/api/v1/talent/interviews', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        ivs = [{ interview_id: INT_ID, ...body }];
        return HttpResponse.json(ivs[0], { status: 201 });
      }),
      http.get('/api/v1/talent/offers', () => HttpResponse.json(offers)),
      http.post('/api/v1/talent/offers', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        offers = [{ offer_id: OFFER_ID, grade_id: null, offer_document_id: null, currency_code: 'INR', ...body, offer_status: 'SENT' }];
        return HttpResponse.json(offers[0], { status: 201 });
      }),
      http.post(`/api/v1/talent/offers/${OFFER_ID}/accept`, () => {
        offers = [{ ...offers[0], offer_status: 'ACCEPTED' }];
        return HttpResponse.json({ offer_id: OFFER_ID, offer_status: 'ACCEPTED', employee_id: NEW_EMP_ID, checklist_id: CHK_ID });
      }),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Recruitment />
      </AuthShell>,
    );

    await user.click(await screen.findByRole('button', { name: 'New requisition' }));
    const reqDlg = await screen.findByRole('dialog');
    await user.type(within(reqDlg).getByLabelText(/Requisition reference/i), 'REQ-2026-10');
    await user.selectOptions(within(reqDlg).getByLabelText(/Designation/i), DESIG_ID);
    await user.selectOptions(within(reqDlg).getByLabelText(/Hiring manager/i), EMP_ID);
    await user.click(within(reqDlg).getByRole('button', { name: 'Create requisition' }));
    expect(await screen.findByText('REQ-2026-10')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Approve step 1' }));
    expect(await screen.findByRole('cell', { name: 'OPEN' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Candidates & Pipeline' }));
    await user.click(await screen.findByRole('button', { name: 'Add candidate' }));
    const candDlg = await screen.findByRole('dialog');
    await user.type(within(candDlg).getByLabelText(/Full name/i), 'Ananya Krishnan');
    await user.upload(within(candDlg).getByLabelText(/Resume file/i), new File(['resume'], 'ananya.pdf', { type: 'application/pdf' }));
    await user.click(within(candDlg).getByRole('button', { name: 'Save candidate' }));
    expect(await screen.findByText('Ananya Krishnan')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Link application' }));
    const appDlg = await screen.findByRole('dialog');
    await user.selectOptions(within(appDlg).getByLabelText(/Requisition/i), REQ_ID);
    await user.selectOptions(within(appDlg).getByLabelText(/Candidate/i), CAND_ID);
    await user.click(within(appDlg).getByRole('button', { name: 'Create application' }));
    expect(await screen.findByText('APPLIED')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Interviews' }));
    await user.click(await screen.findByRole('button', { name: 'Record interview' }));
    const ivDlg = await screen.findByRole('dialog');
    await user.selectOptions(within(ivDlg).getByLabelText(/Application/i), APP_ID);
    await user.type(within(ivDlg).getByLabelText(/Feedback/i), 'Solid system design');
    await user.click(within(ivDlg).getByRole('button', { name: 'Save interview' }));
    expect(await screen.findByText('Solid system design')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Offers & Acceptance' }));
    await user.click(await screen.findByRole('button', { name: 'Create offer' }));
    const offerDlg = await screen.findByRole('dialog');
    await user.selectOptions(within(offerDlg).getByLabelText(/Application/i), APP_ID);
    await user.selectOptions(within(offerDlg).getByLabelText(/Designation/i), DESIG_ID);
    await user.clear(within(offerDlg).getByLabelText(/Annual CTC/i));
    await user.type(within(offerDlg).getByLabelText(/Annual CTC/i), '1200000');
    await user.click(within(offerDlg).getByRole('button', { name: 'Save offer' }));
    expect(await screen.findByText('SENT')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Accept offer' }));
    const accDlg = await screen.findByRole('dialog');
    await user.type(within(accDlg).getByLabelText(/Employee number/i), 'EMP-405');
    await user.click(within(accDlg).getByRole('button', { name: 'Confirm acceptance' }));
    expect(await screen.findByText(NEW_EMP_ID)).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it('loads FastAPI assigned interviews panel cleanly on Interviews page', async () => {
    server.use(
      ...ORG_HANDLERS,
      http.get('/api/v1/talent/interviews', () =>
        HttpResponse.json([
          {
            interview_id: INT_ID,
            application_id: APP_ID,
            round_no: 2,
            scheduled_at: '2026-12-28T11:30:00Z',
            panel_user_ids: [USER_ID],
            feedback: 'Recommended for backend platform role',
            rating: 5,
            recommendation: 'HIRE',
          },
        ]),
      ),
      http.get('/api/v1/talent/applications', () =>
        HttpResponse.json([{ application_id: APP_ID, requisition_id: REQ_ID, candidate_id: CAND_ID, application_stage: 'INTERVIEW' }]),
      ),
      http.get('/api/v1/talent/candidates', () =>
        HttpResponse.json([{ candidate_id: CAND_ID, full_name: 'Ananya Krishnan', email: 'ananya@example.com', mobile: null, resume_document_id: null, source: 'CAREERS_PAGE', consent_to_retain_until: null }]),
      ),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Interviews />
      </AuthShell>,
    );

    expect(await screen.findByText('Ananya Krishnan')).toBeInTheDocument();
    expect(screen.getByText('Recommended for backend platform role')).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });
});
