import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { Approvals } from '../pages/Approvals';
import { Performance } from '../pages/Performance';
import type { KpiOut, ReviewOut } from '../services/api/insights';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, within } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const REPORT_EMP_ID = '00000000-0000-0000-0000-000000000102';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const KPI_ID = '00000000-0000-0000-0000-000000000201';
const SOP_ID = '00000000-0000-0000-0000-000000000301';
const DOC_ID = '00000000-0000-0000-0000-000000000401';
const REV_ID = '00000000-0000-0000-0000-000000000501';
const LEAVE_ID = '00000000-0000-0000-0000-000000000601';
const REG_ID = '00000000-0000-0000-0000-000000000701';
const CHG_ID = '00000000-0000-0000-0000-000000000801';
const REQ_ID = '00000000-0000-0000-0000-000000000901';
const LIFE_ID = '00000000-0000-0000-0000-000000001001';
const MAP_ID = '00000000-0000-0000-0000-000000001101';

const HR_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: [
    'performance.manage',
    'performance.view',
    'leave.approve',
    'leave.recommend',
    'attendance.regularisation.approve',
    'employee.change.approve',
    'talent.requisition.approve',
    'lifecycle.approve',
    'governance.manage',
  ],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 2,
  csrf_token: 'csrf-f6-p2',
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

describe('F6 Phase 2 — Performance (HR-SCR-13) & Unified FastAPI Approvals', () => {
  beforeEach(() => {
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/employees', () =>
        HttpResponse.json([
          { employee_id: EMP_ID, employee_number: 'EMP-101', display_name: 'Meera Iyer', branch_id: BRANCH_ID, designation_id: null, employee_status: 'ACTIVE' },
          { employee_id: REPORT_EMP_ID, employee_number: 'EMP-102', display_name: 'Arjun Nair', branch_id: BRANCH_ID, designation_id: null, employee_status: 'ACTIVE' },
        ]),
      ),
      http.get('/api/v1/org/branches', () =>
        HttpResponse.json([
          { branch_id: BRANCH_ID, company_id: COMP_ID, office_id: 'OFF-1', branch_code: 'CHN-01', branch_name: 'Chennai Main', is_head_office: true, reporting_pattern: 'HEAD_OFFICE', branch_manager_position_id: null, opened_on: '2020-01-01', closed_on: null, branch_status: 'ACTIVE' },
        ]),
      ),
      http.get('/api/v1/org/departments', () => HttpResponse.json([])),
    );
  });

  it('validates 100% goal weights, initiates/submits reviews, creates KPIs, records results, and acknowledges SOPs', async () => {
    const user = userEvent.setup();
    let kpis: KpiOut[] = [
      { kpi_id: KPI_ID, company_id: COMP_ID, kpi_code: 'SLA_ONBOARD', kpi_name: 'Onboarding SLA %', unit: 'PERCENT', owner_branch_id: BRANCH_ID, owner_department_id: null, target_value: '95.00', valid_from: '2026-01-01', valid_until: null },
    ];
    let pendingSops = [
      { sop_publication_id: SOP_ID, document_id: DOC_ID, title: 'Branch Cash Handling v2', audience_json: { branch_ids: [BRANCH_ID] }, acknowledge_by: '2027-01-15', published_by_user_id: USER_ID },
    ];
    let reviews: ReviewOut[] = [
      { review_id: REV_ID, employee_id: REPORT_EMP_ID, review_cycle_code: '2026-H2', reviewer_employee_id: EMP_ID, reviewer_type: 'MANAGER', rating: null, comments: null, review_status: 'DRAFT' },
    ];
    let goalsPutWeight = '';

    server.use(
      http.get('/api/v1/performance/kpis', () => HttpResponse.json(kpis)),
      http.post('/api/v1/performance/kpis', async ({ request }) => {
        const body = (await request.json()) as { kpi_code: string; kpi_name: string; unit: 'PERCENT' | 'COUNT' | 'AMOUNT' | 'DAYS'; target_value: number; valid_from: string };
        const created: KpiOut = { kpi_id: '00000000-0000-0000-0000-000000000202', company_id: COMP_ID, kpi_code: body.kpi_code, kpi_name: body.kpi_name, unit: body.unit, owner_branch_id: null, owner_department_id: null, target_value: String(body.target_value), valid_from: body.valid_from, valid_until: null };
        kpis = [...kpis, created];
        return HttpResponse.json(created, { status: 201 });
      }),
      http.post('/api/v1/performance/kpi-results', async ({ request }) => {
        const body = (await request.json()) as { kpi_id: string; period_start: string; period_end: string; actual_value: number; source: string };
        return HttpResponse.json({ kpi_result_id: KPI_ID, kpi_id: body.kpi_id, period_start: body.period_start, period_end: body.period_end, actual_value: String(body.actual_value), source: body.source }, { status: 201 });
      }),
      http.get('/api/v1/performance/sops/pending', () => HttpResponse.json(pendingSops)),
      http.post(`/api/v1/performance/sops/${SOP_ID}/acknowledge`, () => {
        pendingSops = [];
        return HttpResponse.json({ acknowledgement_id: SOP_ID, sop_publication_id: SOP_ID, employee_id: EMP_ID, acknowledged_at: '2026-12-27T01:20:00Z' }, { status: 201 });
      }),
      http.put('/api/v1/performance/goals', async ({ request }) => {
        const body = (await request.json()) as { employee_id: string; review_cycle_code: string; goals: { goal_text: string; weight_pct: number; kpi_id?: string | null }[] };
        goalsPutWeight = String(body.goals.reduce((s, g) => s + Number(g.weight_pct), 0));
        return HttpResponse.json([{ goal_id: KPI_ID, employee_id: body.employee_id, review_cycle_code: body.review_cycle_code, goal_text: body.goals[0].goal_text, weight_pct: String(body.goals[0].weight_pct), kpi_id: body.goals[0].kpi_id ?? null }]);
      }),
      http.get('/api/v1/performance/reviews', () => HttpResponse.json(reviews)),
      http.post('/api/v1/performance/reviews/initiate', async ({ request }) => {
        const body = (await request.json()) as { employee_id: string; review_cycle_code: string };
        const created: ReviewOut = { review_id: '00000000-0000-0000-0000-000000000502', employee_id: body.employee_id, review_cycle_code: body.review_cycle_code, reviewer_employee_id: body.employee_id, reviewer_type: 'SELF', rating: null, comments: null, review_status: 'DRAFT' };
        reviews = [...reviews, created];
        return HttpResponse.json([created], { status: 201 });
      }),
      http.post(`/api/v1/performance/reviews/${REV_ID}/submit`, async ({ request }) => {
        const body = (await request.json()) as { rating?: number | null; comments?: string | null; review_status?: 'DRAFT' | 'SUBMITTED' | 'CALIBRATED' | 'SHARED' };
        reviews = reviews.map((r) => (r.review_id === REV_ID ? { ...r, rating: body.rating ?? null, comments: body.comments ?? null, review_status: 'SUBMITTED' as const } : r));
        return HttpResponse.json(reviews[0]);
      }),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Performance />
      </AuthShell>,
    );

    const reviewsTable = await screen.findByRole('table');
    expect(await within(reviewsTable).findByText(/Arjun Nair/i)).toBeInTheDocument();

    // 1. Open Set Goals modal & validate 100% weight constraint
    await user.click(screen.getByRole('button', { name: /Set Goals/i }));
    const goalDialog = await screen.findByRole('dialog');
    await user.type(within(goalDialog).getByLabelText(/Goal description/i), 'Zero payroll variance');
    const weightInput = within(goalDialog).getByLabelText(/Weight %/i);
    await user.clear(weightInput);
    await user.type(weightInput, '60');
    await user.click(within(goalDialog).getByRole('button', { name: /Save Goals/i }));
    expect(await within(goalDialog).findByRole('alert')).toHaveTextContent(/100%/i);

    await user.clear(weightInput);
    await user.type(weightInput, '100');
    await user.click(within(goalDialog).getByRole('button', { name: /Save Goals/i }));
    expect(goalsPutWeight).toBe('100');

    // 2. Initiate review cycle & submit review rating
    await user.click(screen.getByRole('button', { name: /Initiate Cycle/i }));
    const initDlg = await screen.findByRole('dialog');
    await user.click(within(initDlg).getByRole('button', { name: /Initiate Reviews/i }));
    expect(await screen.findByText('SELF')).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: /Submit \/ Edit/i })[0]);
    const revDlg = await screen.findByRole('dialog');
    await user.type(within(revDlg).getByLabelText(/Comments/i), 'Met all onboarding exit targets');
    await user.click(within(revDlg).getByRole('button', { name: /Save Review/i }));
    expect(await within(screen.getByRole('table')).findByText('SUBMITTED')).toBeInTheDocument();

    // 3. Switch to KPIs & SOPs tab, acknowledge SOP, create KPI, record result
    await user.click(screen.getByRole('tab', { name: /KPIs & SOPs/i }));
    expect(await screen.findByText('Branch Cash Handling v2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Acknowledge$/i }));
    expect(await screen.findByText(/No pending SOP acknowledgements/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /New KPI/i }));
    const kpiDlg = await screen.findByRole('dialog');
    await user.type(within(kpiDlg).getByLabelText(/KPI code/i), 'ATT_COMP');
    await user.type(within(kpiDlg).getByLabelText(/KPI name/i), 'Attendance Compliance');
    await user.type(within(kpiDlg).getByLabelText(/Target value/i), '98');
    await user.click(within(kpiDlg).getByRole('button', { name: /Create KPI/i }));
    expect(await screen.findByText('ATT_COMP')).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: /Record result/i })[0]);
    const resDlg = await screen.findByRole('dialog');
    await user.type(within(resDlg).getByLabelText(/Actual value/i), '96.5');
    await user.click(within(resDlg).getByRole('button', { name: /Save Result/i }));
    expect(await screen.findByText(/96\.5/)).toBeInTheDocument();

    await expectNoA11yViolations(container);
  });

  it('aggregates FastAPI approval queues, executes approvals, and surfaces SoD 403 failures', async () => {
    const user = userEvent.setup();
    let leaveItems = [
      { leave_request_id: LEAVE_ID, employee_id: REPORT_EMP_ID, leave_type_id: KPI_ID, from_date: '2026-12-28', to_date: '2026-12-29', half_day_session: null, days_requested: '2.0', reason: 'Family event', is_loss_of_pay: false, request_status: 'RECOMMENDED' },
    ];
    let regItems = [
      { regularisation_id: REG_ID, attendance_record_id: DOC_ID, requested_in_at: '2026-12-26T09:15:00Z', requested_out_at: '2026-12-26T18:15:00Z', reason: 'Biometric sync delay', request_status: 'PENDING', decided_by_user_id: null },
    ];
    const changeItems = [
      { change_request_id: CHG_ID, employee_id: EMP_ID, change_type: 'BANK_ACCOUNT', evidence_document_id: null, request_status: 'PENDING', decided_by_user_id: null, decision_reason: null, created_at: '2026-12-26T10:00:00Z' },
    ];
    const reqItems = [
      { requisition_id: REQ_ID, requisition_reference: 'REQ-2026-09', position_id: null, proposed_designation_id: null, branch_id: BRANCH_ID, department_id: null, headcount: 2, reason: 'EXPANSION', hiring_manager_employee_id: EMP_ID, requisition_status: 'PENDING_APPROVAL' },
    ];
    const lifeItems = [
      { lifecycle_event_id: LIFE_ID, employee_id: REPORT_EMP_ID, event_type: 'PROMOTION', effective_date: '2027-01-01', from_values: null, to_values: {}, reason: 'Annual cycle promotion', event_status: 'PENDING_APPROVAL', applied_at: null, arrears_required: false, provisioning_request_id: null },
    ];
    const mapItems = [
      { role_mapping_id: MAP_ID, designation_id: DOC_ID, designation_code: 'BM', unit_type: 'BRANCH', shared_role_id: 'BRANCH_MANAGER', scope_code: 'BRANCH', allowed_classes: ['INTERNAL'], denied_classes: [], version_no: 1, role_code: 'BRANCH_MANAGER', mapping_status: 'PENDING', proposed_by_user_id: USER_ID, approved_by_user_id: null, is_approved: false, created_by_user_id: USER_ID, valid_from: '2026-12-01', valid_until: null },
    ];

    server.use(
      http.get('/api/v1/leave/requests', () => HttpResponse.json(leaveItems)),
      http.post(`/api/v1/leave/requests/${LEAVE_ID}/decide`, () => {
        leaveItems = leaveItems.map((l) => ({ ...l, request_status: 'APPROVED' }));
        return HttpResponse.json(leaveItems[0]);
      }),
      http.get('/api/v1/attendance/regularisations', () => HttpResponse.json(regItems)),
      http.post(`/api/v1/attendance/regularisations/${REG_ID}/decide`, () => {
        regItems = regItems.map((r) => ({ ...r, request_status: 'APPROVED' }));
        return HttpResponse.json(regItems[0]);
      }),
      http.get('/api/v1/employees/change-requests', () => HttpResponse.json(changeItems)),
      http.post(`/api/v1/employees/change-requests/${CHG_ID}/decide`, () =>
        HttpResponse.json({ error: { code: 'SOD_CONFLICT', message: 'Cannot approve your own profile change request.' } }, { status: 403 }),
      ),
      http.get('/api/v1/talent/requisitions', () => HttpResponse.json(reqItems)),
      http.get('/api/v1/lifecycle/events', () => HttpResponse.json(lifeItems)),
      http.get('/api/v1/governance/role-mappings', () => HttpResponse.json(mapItems)),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Approvals />
      </AuthShell>,
    );

    expect(await screen.findByText(/Family event/i)).toBeInTheDocument();
    expect(screen.getByText(/Biometric sync delay/i)).toBeInTheDocument();
    expect(screen.getByText(/REQ-2026-09/i)).toBeInTheDocument();
    expect(screen.getByText(/Annual cycle promotion/i)).toBeInTheDocument();

    // Approve Leave row via FastAPI endpoint
    const leaveRow = screen.getByText(/Family event/i).closest('tr');
    expect(leaveRow).not.toBeNull();
    await user.click(within(leaveRow as HTMLElement).getByRole('button', { name: /^Approve$/i }));
    const confirmDlg = await screen.findByRole('dialog');
    await user.click(within(confirmDlg).getByRole('button', { name: /^Approve$/i }));
    expect(await screen.findByText(/Biometric sync delay/i)).toBeInTheDocument();

    // Trigger SoD 403 error on Profile Change row and verify inline alert
    const chgRow = screen.getByText(/BANK_ACCOUNT/i).closest('tr');
    expect(chgRow).not.toBeNull();
    await user.click(within(chgRow as HTMLElement).getByRole('button', { name: /^Approve$/i }));
    const chgConfirm = await screen.findByRole('dialog');
    await user.click(within(chgConfirm).getByRole('button', { name: /^Approve$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Cannot approve your own profile change request/i);

    // Switch to History tab & verify approved leave appears
    await user.click(screen.getByRole('tab', { name: /History/i }));
    expect(await screen.findByText(/Family event/i)).toBeInTheDocument();

    await expectNoA11yViolations(container);
  });
});
