import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { AiAssistant } from '../pages/AiAssistant';
import { Analytics } from '../pages/Analytics';
import { Dashboard } from '../pages/Dashboard';
import { TeamReports } from '../pages/TeamReports';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, within } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const DEPT_ID = '00000000-0000-0000-0000-000000000021';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const EMP2_ID = '00000000-0000-0000-0000-000000000102';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const JOB_ID = '00000000-0000-0000-0000-000000000601';

const HR_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: [
    'employee.view',
    'employee.change.approve',
    'attendance.view',
    'attendance.regularisation.approve',
    'leave.approve',
    'talent.requisition.approve',
    'onboarding.manage',
    'performance.view',
    'reports.view',
    'reports.export',
    'ai.chat',
  ],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 2,
  csrf_token: 'csrf-f6-p3',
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

describe('F6 Phase 3 — Dashboard, Analytics (HR-SCR-16), TeamReports & AiAssistant (HR-SCR-15)', () => {
  beforeEach(() => {
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/employees', ({ request }) => {
        const view = new URL(request.url).searchParams.get('view');
        if (view === 'options') {
          return HttpResponse.json([
            { employee_id: EMP_ID, employee_number: 'EMP-101', display_name: 'Meera Iyer', branch_id: BRANCH_ID, designation_id: null, employee_status: 'ACTIVE' },
            { employee_id: EMP2_ID, employee_number: 'EMP-102', display_name: 'Arjun Nair', branch_id: BRANCH_ID, designation_id: null, employee_status: 'ACTIVE' },
          ]);
        }
        return HttpResponse.json([
          { employee_id: EMP_ID, company_id: COMP_ID, employee_number: 'EMP-101', user_id: USER_ID, first_name: 'Meera', last_name: 'Iyer', preferred_name: null, gender: 'F', work_email: 'meera@hrms.test', employment_type: 'PERMANENT', joining_date: '2026-12-01', probation_end_date: '2027-01-10', confirmation_date: null, employee_status: 'ACTIVE', separation_date: null, sensitivity_class: 'INTERNAL', branch_id: BRANCH_ID, department_id: DEPT_ID, designation_id: null },
          { employee_id: EMP2_ID, company_id: COMP_ID, employee_number: 'EMP-102', user_id: null, first_name: 'Arjun', last_name: 'Nair', preferred_name: null, gender: 'M', work_email: 'arjun@hrms.test', employment_type: 'PERMANENT', joining_date: '2025-05-01', probation_end_date: null, confirmation_date: '2025-11-01', employee_status: 'ON_NOTICE', separation_date: '2027-01-15', sensitivity_class: 'INTERNAL', branch_id: BRANCH_ID, department_id: DEPT_ID, designation_id: null },
        ]);
      }),
    );
  });

  it('hydrates Dashboard from FastAPI endpoints with zero legacy /dashboard calls', async () => {
    server.use(
      http.get('/api/v1/attendance/records', () =>
        HttpResponse.json([
          { attendance_record_id: JOB_ID, employee_id: EMP_ID, work_date: '2026-12-27', check_in_at: '2026-12-27T09:10:00Z', check_out_at: null, source: 'WEB', check_in_lat: null, check_in_lng: null, day_status: 'PRESENT', attendance_period_id: COMP_ID },
        ]),
      ),
      http.get('/api/v1/attendance/regularisations', () => HttpResponse.json([])),
      http.get('/api/v1/leave/requests', () => HttpResponse.json([])),
      http.get('/api/v1/employees/change-requests', () => HttpResponse.json([])),
      http.get('/api/v1/talent/requisitions', () =>
        HttpResponse.json([
          { requisition_id: JOB_ID, requisition_reference: 'REQ-10', position_id: null, proposed_designation_id: null, branch_id: BRANCH_ID, department_id: DEPT_ID, headcount: 2, reason: 'EXPANSION', hiring_manager_employee_id: EMP_ID, requisition_status: 'OPEN' },
        ]),
      ),
      http.get('/api/v1/onboarding/probation/alerts', () => HttpResponse.json([])),
      http.get('/api/v1/performance/sops/pending', () =>
        HttpResponse.json([
          { sop_publication_id: JOB_ID, document_id: COMP_ID, title: 'Branch Security SOP', audience_json: {}, acknowledge_by: '2027-01-05', published_by_user_id: USER_ID },
        ]),
      ),
      http.get('/api/v1/payroll/payslips/me', () =>
        HttpResponse.json([{ payslip_id: JOB_ID, payroll_result_id: COMP_ID, document_id: COMP_ID, published_at: '2026-12-25T10:00:00Z' }]),
      ),
      http.get('/api/v1/talent/interviews', () => HttpResponse.json([])),
      http.get('/api/v1/talent/applications', () => HttpResponse.json([])),
      http.get('/api/v1/talent/candidates', () => HttpResponse.json([])),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Dashboard />
      </AuthShell>,
    );

    expect(await screen.findByText('Pending SOPs')).toBeInTheDocument();
    expect(screen.getByText('Open Requisitions')).toBeInTheDocument();
    expect(screen.getByText('Quick Actions')).toBeInTheDocument();
    expect(screen.getByText(/Latest payslip/i)).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it('drives Analytics executive rollups, exports, and FastAPI visual charts without legacy /analytics', async () => {
    const user = userEvent.setup();
    let exportJobs: { export_job_id: string; requested_by_user_id: string; report_code: string; filters_json: Record<string, unknown>; purpose: string; is_unmasked: boolean; result_document_id: string | null; expires_at: string; job_status: string }[] = [];

    server.use(
      http.get('/api/v1/reports/exports', () => HttpResponse.json(exportJobs)),
      http.post('/api/v1/reports/executive-summary', () =>
        HttpResponse.json({
          from_date: '2026-01-01',
          to_date: '2026-12-31',
          branch_id: null,
          department_id: null,
          suppressed_metric_count: 1,
          metrics: [
            { metric_code: 'HEADCOUNT', total_group_size: 42, total_value: '42', suppressed: false },
            { metric_code: 'PAYROLL_COST', total_group_size: 3, total_value: null, suppressed: true },
          ],
        }),
      ),
      http.post('/api/v1/reports/exports', async ({ request }) => {
        const body = (await request.json()) as { report_code: string; purpose: string; is_unmasked?: boolean };
        const created = { export_job_id: JOB_ID, requested_by_user_id: USER_ID, report_code: body.report_code, filters_json: { export_format: 'CSV' }, purpose: body.purpose, is_unmasked: Boolean(body.is_unmasked), result_document_id: COMP_ID, expires_at: '2027-01-05T00:00:00Z', job_status: 'READY' };
        exportJobs = [created];
        return HttpResponse.json(created, { status: 201 });
      }),
      http.post('/api/v1/reports/metrics', async ({ request }) => {
        const body = (await request.json()) as { metric_code: string };
        return HttpResponse.json({
          metric_code: body.metric_code,
          suppressed_slice_count: 0,
          items: [
            { branch_id: BRANCH_ID, department_id: DEPT_ID, group_size: 18, metric_value: '18' },
          ],
        });
      }),
      http.get('/api/v1/org/branches', () =>
        HttpResponse.json([
          { branch_id: BRANCH_ID, company_id: COMP_ID, office_id: 'OFF-1', branch_code: 'CHN-01', branch_name: 'Chennai Main', is_head_office: true, reporting_pattern: 'HEAD_OFFICE', branch_manager_position_id: null, opened_on: '2020-01-01', closed_on: null, branch_status: 'ACTIVE' },
        ]),
      ),
      http.get('/api/v1/org/departments', () =>
        HttpResponse.json([
          { department_id: DEPT_ID, company_id: COMP_ID, branch_id: BRANCH_ID, parent_department_id: null, department_code: 'OPS', department_name: 'Operations', head_position_id: null, valid_from: '2020-01-01', valid_until: null },
        ]),
      ),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Analytics />
      </AuthShell>,
    );

    await screen.findByRole('heading', { name: /Executive Summary & Audited Exports/i });

    await user.click(screen.getByRole('button', { name: /Query Consolidated Rollups/i }));
    expect(await within(screen.getByRole('table')).findByText('HEADCOUNT')).toBeInTheDocument();
    expect(screen.getByText(/1 metric slice\(s\) suppressed/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Business Purpose/i), 'Quarterly Audit');
    await user.click(screen.getByRole('button', { name: /Queue Export/i }));
    expect(await screen.findByText(/Quarterly Audit/i)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /Visual Breakdown/i }));
    expect(await screen.findByText('Chennai Main')).toBeInTheDocument();
    expect(screen.getByText('Operations')).toBeInTheDocument();

    await expectNoA11yViolations(container);
  });

  it('hydrates TeamReports from FastAPI APIs and evaluates AiAssistant via /api/v1/ai/*', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/v1/attendance/records', () =>
        HttpResponse.json([
          { attendance_record_id: JOB_ID, employee_id: EMP2_ID, work_date: '2026-12-27', check_in_at: '2026-12-27T09:05:00Z', check_out_at: null, source: 'WEB', check_in_lat: null, check_in_lng: null, day_status: 'PRESENT', attendance_period_id: COMP_ID },
        ]),
      ),
      http.get('/api/v1/attendance/regularisations', () => HttpResponse.json([])),
      http.get('/api/v1/leave/requests', () =>
        HttpResponse.json([
          { leave_request_id: JOB_ID, employee_id: EMP2_ID, leave_type_id: COMP_ID, from_date: '2026-12-28', to_date: '2026-12-29', half_day_session: null, days_requested: '2.0', reason: 'Year-end travel', is_loss_of_pay: false, request_status: 'APPROVED' },
        ]),
      ),
      http.get('/api/v1/performance/reviews', () => HttpResponse.json([])),
      http.get('/api/v1/ai/interactions', () =>
        HttpResponse.json([
          { interaction_id: JOB_ID, user_id: USER_ID, session_ref: 'ui-hr-scr-15', prompt_redacted: 'Show headcount', resolved_action: 'hr.dashboard.view', resolved_resources: null, decision: 'ALLOW', reason_code: 'PDP_ALLOW', decision_ids: null, response_summary: '42 active employees', created_at: '2026-12-27T01:00:00Z' },
        ]),
      ),
      http.post('/api/v1/ai/chat', () =>
        HttpResponse.json({
          allowed: false,
          decision: 'DENY',
          reason_code: 'HIGH_IMPACT_ACTION',
          decision_id: 'dec-1',
          resolved_action: 'payroll.finalize',
          resolved_resources: {},
          summary: 'High-impact mutation blocked in AI channel.',
          sources: [{ title: 'Policy Engine' }],
          data: {},
          guidance: 'Complete payroll finalisation in Payroll screen.',
        }),
      ),
    );

    const teamRender = renderWithProviders(
      <AuthShell>
        <TeamReports />
      </AuthShell>,
    );
    expect((await screen.findAllByText(/Arjun Nair/i)).length).toBeGreaterThan(0);
    const searchInput = screen.getByLabelText(/Filter team members/i);
    await user.type(searchInput, 'Arjun');
    const tbl = screen.getAllByRole('table')[1];
    expect(within(tbl).getByText('EMP-102')).toBeInTheDocument();
    await expectNoA11yViolations(teamRender.container);
    teamRender.unmount();

    const aiRender = renderWithProviders(
      <AuthShell>
        <AiAssistant />
      </AuthShell>,
    );
    expect(await screen.findByText(/Show headcount/i)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Prompt/i), 'Finalize December payroll');
    await user.click(screen.getByRole('button', { name: /Send to Assistant/i }));
    expect(await screen.findByText(/HIGH_IMPACT_ACTION/i)).toBeInTheDocument();
    expect(screen.getByText(/Complete payroll finalisation/i)).toBeInTheDocument();
    await expectNoA11yViolations(aiRender.container);
  });
});
