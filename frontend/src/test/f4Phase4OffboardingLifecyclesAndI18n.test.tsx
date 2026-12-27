import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';
import { Interviews } from '../pages/Interviews';
import { Offboarding } from '../pages/Offboarding';
import { Onboarding } from '../pages/Onboarding';
import { Planning } from '../pages/Planning';
import { Recruitment } from '../pages/Recruitment';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, within } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const DEPT_ID = '00000000-0000-0000-0000-000000000031';
const DESIG_ID = '00000000-0000-0000-0000-000000000041';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const TARGET_EMP_ID = '00000000-0000-0000-0000-000000000102';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const SEP_ID = '00000000-0000-0000-0000-000000000501';
const EV_ID = '00000000-0000-0000-0000-000000000601';
const MOVER_ID = '00000000-0000-0000-0000-000000000602';
const CHK_ID = '00000000-0000-0000-0000-000000000701';
const ITEM_ID = '00000000-0000-0000-0000-000000000702';
const PROV_ID = '00000000-0000-0000-0000-000000000801';

const HR_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: ['employee.lifecycle.manage', 'onboarding.manage', 'recruitment.manage', 'employee.view', 'org.configure'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 2,
  csrf_token: 'csrf-f4-p4',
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

function AuthAndI18nShell({ children }: { readonly children: React.ReactNode }) {
  return (
    <AuthProvider>
      <AuthReady>{children}</AuthReady>
    </AuthProvider>
  );
}

function AuthReady({ children }: { readonly children: React.ReactNode }) {
  const { me, loading } = useAuth();
  const { setLang } = useI18n();
  if (loading || !me) return <div>Loading session…</div>;
  return (
    <>
      <button type="button" onClick={() => setLang('ta')}>
        Switch Tamil
      </button>
      {children}
    </>
  );
}

describe('F4 Phase 4 — Offboarding, ExitDetailModal, Lifecycle Movers & F4 Bilingual i18n', () => {
  beforeEach(() => {
    localStorage.removeItem('hrms-lang');
  });

  it('initiates separation, enforces clearance gate before LEAVER <=1h exit, updates F&F, and runs lifecycle mover workflow', async () => {
    const user = userEvent.setup();
    let clearanceDone = false;
    let sepState = {
      separation_id: SEP_ID,
      employee_id: TARGET_EMP_ID,
      lifecycle_event_id: EV_ID,
      separation_type: 'RESIGNATION',
      notice_date: '2026-12-01',
      last_working_day: '2026-12-31',
      exit_time: null as string | null,
      exit_interview_notes: null as string | null,
      fnf_status: 'PENDING',
      separation_status: 'ON_NOTICE',
      checklist_id: CHK_ID,
      provisioning_request_id: null as string | null,
      leaver_sla_within_1h: null as boolean | null,
    };
    let events: Record<string, unknown>[] = [];

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/employees', () =>
        HttpResponse.json([{ employee_id: TARGET_EMP_ID, employee_number: 'EMP-501', display_name: 'Suresh Menon' }]),
      ),
      http.get('/api/v1/org/branches', () =>
        HttpResponse.json([
          { branch_id: BRANCH_ID, company_id: COMP_ID, office_id: '00000000-0000-0000-0000-000000000021', branch_code: 'BR-CHN', branch_name: 'Chennai HQ', is_head_office: true, reporting_pattern: 'HEAD_OFFICE', branch_manager_position_id: null, opened_on: '2024-01-01', closed_on: null, branch_status: 'ACTIVE' },
        ]),
      ),
      http.get('/api/v1/org/departments', () =>
        HttpResponse.json([
          { department_id: DEPT_ID, company_id: COMP_ID, branch_id: BRANCH_ID, parent_department_id: null, department_code: 'ENG', department_name: 'Engineering', head_position_id: null, valid_from: '2024-01-01', valid_until: null },
        ]),
      ),
      http.get('/api/v1/org/designations', () =>
        HttpResponse.json([
          { designation_id: DESIG_ID, company_id: COMP_ID, designation_code: 'SWE', title: 'Software Engineer', title_ta: null, role_category: 'BRANCH_FUNCTIONAL', default_grade_id: null, is_active: true },
        ]),
      ),
      http.get('/api/v1/onboarding/checklists', () =>
        HttpResponse.json([
          {
            checklist_id: CHK_ID,
            employee_id: TARGET_EMP_ID,
            checklist_type: 'OFFBOARDING',
            checklist_status: clearanceDone ? 'COMPLETED' : 'OPEN',
            items: [
              {
                item_id: ITEM_ID,
                checklist_id: CHK_ID,
                item_code: 'LAPTOP_RETURN',
                owner_user_id: USER_ID,
                due_date: '2026-12-31',
                item_status: clearanceDone ? 'DONE' : 'OPEN',
                evidence_document_id: null,
                completed_at: clearanceDone ? '2026-12-31T10:00:00Z' : null,
              },
            ],
          },
        ]),
      ),
      http.post(`/api/v1/onboarding/checklist-items/${ITEM_ID}/complete`, () => {
        clearanceDone = true;
        return HttpResponse.json({
          item_id: ITEM_ID,
          checklist_id: CHK_ID,
          item_code: 'LAPTOP_RETURN',
          owner_user_id: USER_ID,
          due_date: '2026-12-31',
          item_status: 'DONE',
          evidence_document_id: null,
          completed_at: '2026-12-31T10:00:00Z',
        });
      }),
      http.post('/api/v1/lifecycle/separations', () => HttpResponse.json(sepState, { status: 201 })),
      http.get('/api/v1/lifecycle/separations', () => HttpResponse.json([])),
      http.get(`/api/v1/lifecycle/separations/${SEP_ID}`, () => HttpResponse.json(sepState)),
      http.post(`/api/v1/lifecycle/separations/${SEP_ID}/execute-exit`, () => {
        if (!clearanceDone) {
          return HttpResponse.json(
            { error: { code: 'CLEARANCE_INCOMPLETE', message: 'Offboarding clearance tasks remain open.' } },
            { status: 409 },
          );
        }
        sepState = {
          ...sepState,
          separation_status: 'EXITED',
          exit_time: '2026-12-31T17:00:00Z',
          provisioning_request_id: PROV_ID,
          leaver_sla_within_1h: true,
        };
        return HttpResponse.json(sepState);
      }),
      http.post(`/api/v1/lifecycle/separations/${SEP_ID}/fnf-status`, async ({ request }) => {
        const body = (await request.json()) as { fnf_status: string };
        sepState = { ...sepState, fnf_status: body.fnf_status };
        return HttpResponse.json(sepState);
      }),
      http.get('/api/v1/lifecycle/events', () => HttpResponse.json(events)),
      http.post('/api/v1/lifecycle/events', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        events = [
          {
            lifecycle_event_id: MOVER_ID,
            employee_id: body.employee_id,
            event_type: body.event_type,
            effective_date: body.effective_date,
            from_values: null,
            to_values: body.to_values,
            reason: body.reason,
            event_status: 'PENDING_APPROVAL',
            applied_at: null,
            arrears_required: true,
            provisioning_request_id: null,
          },
        ];
        return HttpResponse.json(events[0], { status: 201 });
      }),
      http.post(`/api/v1/lifecycle/events/${MOVER_ID}/approvals/1`, () => {
        events = [{ ...events[0], event_status: 'APPROVED' }];
        return HttpResponse.json(events[0]);
      }),
      http.post(`/api/v1/lifecycle/events/${MOVER_ID}/apply`, () => {
        events = [{ ...events[0], event_status: 'APPLIED', applied_at: '2026-12-27T01:00:00Z' }];
        return HttpResponse.json(events[0]);
      }),
    );

    const { container } = renderWithProviders(
      <AuthAndI18nShell>
        <Offboarding />
      </AuthAndI18nShell>,
    );

    // 1. Initiate separation
    await user.click(await screen.findByRole('button', { name: 'Initiate separation' }));
    const initDlg = await screen.findByRole('dialog');
    await user.selectOptions(within(initDlg).getByLabelText(/Employee/i), TARGET_EMP_ID);
    await user.type(within(initDlg).getByLabelText(/Reason/i), 'Career progression move');
    await user.click(within(initDlg).getByRole('button', { name: 'Submit separation' }));
    expect(await screen.findByText('Suresh Menon (EMP-501)')).toBeInTheDocument();

    // 2. Open ExitDetailModal, observe 409 CLEARANCE_INCOMPLETE, complete item, execute LEAVER exit
    await user.click(screen.getByRole('button', { name: 'Inspect exit' }));
    const exitDlg = await screen.findByRole('dialog');
    expect(await within(exitDlg).findByText('LAPTOP_RETURN')).toBeInTheDocument();

    await user.click(within(exitDlg).getByRole('button', { name: 'Execute leaver exit' }));
    expect(await within(exitDlg).findByRole('alert')).toHaveTextContent(/Offboarding clearance tasks remain open/i);

    await user.click(within(exitDlg).getByRole('button', { name: 'Mark cleared' }));
    expect(await within(exitDlg).findByRole('cell', { name: 'DONE' })).toBeInTheDocument();

    await user.click(within(exitDlg).getByRole('button', { name: 'Execute leaver exit' }));
    expect(await within(exitDlg).findByText('EXITED')).toBeInTheDocument();
    expect(within(exitDlg).getByText(/<= 1h SLA met/i)).toBeInTheDocument();

    // 3. F&F status transition
    await user.click(within(exitDlg).getByRole('tab', { name: 'F&F Settlement' }));
    await user.click(await within(exitDlg).findByRole('button', { name: 'Mark CALCULATED' }));
    expect((await within(exitDlg).findAllByText('CALCULATED')).length).toBeGreaterThanOrEqual(1);
    expect(within(exitDlg).getByRole('button', { name: 'Mark CALCULATED' })).toBeDisabled();
    await user.click(within(exitDlg).getAllByRole('button', { name: 'Close' })[0]!);

    // 4. Lifecycle Movers workflow (backdated TRANSFER -> arrears badge -> approve -> apply)
    await user.click(screen.getByRole('tab', { name: 'Lifecycle Movers' }));
    await user.click(await screen.findByRole('button', { name: 'Create mover event' }));
    const moverDlg = await screen.findByRole('dialog');
    await user.selectOptions(within(moverDlg).getByLabelText(/Employee/i), TARGET_EMP_ID);
    await user.selectOptions(within(moverDlg).getByLabelText(/Target branch/i), BRANCH_ID);
    await user.type(within(moverDlg).getByLabelText(/Reason/i), 'South zone branch transfer');
    await user.click(within(moverDlg).getByRole('button', { name: 'Save lifecycle event' }));
    expect(await screen.findByText('Arrears flagged')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Approve step 1' }));
    expect(await screen.findByText('APPROVED')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Apply event' }));
    expect(await screen.findByText('APPLIED')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Switch Tamil' }));
    expect(await screen.findByRole('heading', { name: 'பணி விலகல் & வாழ்க்கைச்சுழற்சி' })).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it('switches Planning, Recruitment, Interviews & Onboarding headings cleanly to Tamil', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/org/branches', () => HttpResponse.json([])),
      http.get('/api/v1/org/departments', () => HttpResponse.json([])),
      http.get('/api/v1/org/designations', () => HttpResponse.json([])),
      http.get('/api/v1/org/positions', () => HttpResponse.json([])),
      http.get('/api/v1/employees', () => HttpResponse.json([])),
      http.get('/api/v1/talent/requisitions', () => HttpResponse.json([])),
      http.get('/api/v1/talent/candidates', () => HttpResponse.json([])),
      http.get('/api/v1/talent/applications', () => HttpResponse.json([])),
      http.get('/api/v1/talent/interviews', () => HttpResponse.json([])),
      http.get('/api/v1/onboarding/checklists', () => HttpResponse.json([])),
    );

    renderWithProviders(
      <AuthAndI18nShell>
        <Planning />
        <Recruitment />
        <Interviews />
        <Onboarding />
      </AuthAndI18nShell>,
    );

    expect(await screen.findByRole('heading', { name: 'Workforce planning' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Switch Tamil' }));

    expect(await screen.findByRole('heading', { name: 'பணியாளர் திட்டமிடல்' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'ஆட்சேர்ப்பு' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'நேர்காணல்கள்' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'பணியமர்த்தல் & தகுதிகாண் காலம்' })).toBeInTheDocument();
  });
});
