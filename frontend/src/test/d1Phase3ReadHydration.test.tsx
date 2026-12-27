import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { Compensation } from '../pages/Compensation';
import { Compliance } from '../pages/Compliance';
import { Offboarding } from '../pages/Offboarding';
import { Payroll } from '../pages/Payroll';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const APPROVER_ID = '00000000-0000-0000-0000-000000000098';
const COMP_COMP_ID = '00000000-0000-0000-0000-000000001001';
const STRUCT_ID = '00000000-0000-0000-0000-000000001002';
const SAL_ID = '00000000-0000-0000-0000-000000001003';
const PERIOD_ID = '00000000-0000-0000-0000-000000001004';
const RUN_ID = '00000000-0000-0000-0000-000000001005';
const RULE_ID = '00000000-0000-0000-0000-000000001006';
const SEP_ID = '00000000-0000-0000-0000-000000000501';
const EV_ID = '00000000-0000-0000-0000-000000000601';

const DUAL_ADMIN_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Nandini Rao',
  roles: ['FINANCIAL_ADMIN', 'HR_ADMIN'],
  permissions: [
    'payroll.configure',
    'payroll.prepare',
    'payroll.view',
    'payroll.finalize',
    'payslip.self',
    'employee.lifecycle.manage',
    'employee.view',
    'org.configure',
  ],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED_PAYROLL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 1,
  csrf_token: 'csrf-d1-3',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'EMP-101',
    full_name: 'Nandini Rao',
    department_name: 'Finance',
    designation_title: 'FinAdmin',
    employee_status: 'ACTIVE',
    branch_id: BRANCH_ID,
  },
};

function AuthShell({ children }: { readonly children: React.ReactNode }) {
  return (
    <AuthProvider>
      <ReadyGate>{children}</ReadyGate>
    </AuthProvider>
  );
}

function ReadyGate({ children }: { readonly children: React.ReactNode }) {
  const { me, loading } = useAuth();
  if (loading || !me) return <div>Loading session…</div>;
  return <>{children}</>;
}

describe('D1 Phase 3 — Persisted GET Hydration for Payroll, Compensation, Compliance & Offboarding', () => {
  beforeEach(() => {
    localStorage.removeItem('hrms-lang');
  });

  it('hydrates existing periods, runs, salary setup, statutory rules, and separations on mount', async () => {
    const user = userEvent.setup();
    let seenRunPurpose = '';
    let seenSalaryPurpose = '';

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(DUAL_ADMIN_ME)),
      http.get('/api/v1/employees', () =>
        HttpResponse.json([{ employee_id: EMP_ID, employee_number: 'EMP-101', display_name: 'Nandini Rao' }]),
      ),
      http.get('/api/v1/org/branches', () => HttpResponse.json([])),
      http.get('/api/v1/org/departments', () => HttpResponse.json([])),
      http.get('/api/v1/org/designations', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/payslips/me', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/periods', () =>
        HttpResponse.json([
          {
            payroll_period_id: PERIOD_ID,
            company_id: COMP_ID,
            period_start: '2026-11-01',
            period_end: '2026-11-30',
            pay_date: '2026-12-01',
            period_status: 'LOCKED',
          },
        ]),
      ),
      http.get('/api/v1/payroll/runs', ({ request }) => {
        seenRunPurpose = request.headers.get('X-Access-Purpose') ?? '';
        return HttpResponse.json([
          {
            payroll_run_id: RUN_ID,
            payroll_period_id: PERIOD_ID,
            run_type: 'REGULAR',
            prepared_by_user_id: USER_ID,
            submitted_at: '2026-11-30T10:00:00Z',
            variance_note: 'On track',
            finalised_by_user_id: APPROVER_ID,
            finalised_at: '2026-11-30T15:00:00Z',
            gross_total: '450000.00',
            net_total: '390000.00',
            currency_code: 'INR',
            run_status: 'FINALISED',
            variance_pct: '1.25',
            variance_note_required: false,
            calculation_errors: [],
          },
        ]);
      }),
      http.get('/api/v1/payroll/components', () =>
        HttpResponse.json([
          {
            component_id: COMP_COMP_ID,
            company_id: COMP_ID,
            component_code: 'HRA_HYDRATED',
            component_type: 'EARNING',
            calculation_type: 'PERCENT_OF',
            formula: null,
            is_taxable: true,
            payslip_order: 2,
          },
        ]),
      ),
      http.get('/api/v1/payroll/structures', () =>
        HttpResponse.json([
          {
            salary_structure_id: STRUCT_ID,
            company_id: COMP_ID,
            structure_name: 'Hydrated Senior CTC',
            valid_from: '2026-01-01',
            valid_until: null,
          },
        ]),
      ),
      http.get('/api/v1/payroll/salaries', ({ request }) => {
        seenSalaryPurpose = request.headers.get('X-Access-Purpose') ?? '';
        return HttpResponse.json([
          {
            employee_salary_id: SAL_ID,
            employee_id: EMP_ID,
            salary_structure_id: STRUCT_ID,
            annual_ctc: '1850000.00',
            currency_code: 'INR',
            valid_from: '2026-04-01',
            valid_until: null,
            approved_by_user_id: APPROVER_ID,
          },
        ]);
      }),
      http.get('/api/v1/payroll/statutory-rules', () =>
        HttpResponse.json([
          {
            statutory_rule_id: RULE_ID,
            company_id: COMP_ID,
            scheme_code: 'PT',
            state_code: 'KA',
            rule_json: { rate: 200 },
            valid_from: '2026-01-01',
            valid_until: null,
            reviewed_by: 'CA Hydrated',
          },
        ]),
      ),
      http.get('/api/v1/lifecycle/separations', () =>
        HttpResponse.json([
          {
            separation_id: SEP_ID,
            employee_id: EMP_ID,
            lifecycle_event_id: EV_ID,
            separation_type: 'RESIGNATION',
            notice_date: '2026-12-01',
            last_working_day: '2026-12-31',
            exit_time: null,
            exit_interview_notes: null,
            fnf_status: 'PENDING',
            separation_status: 'ON_NOTICE',
            checklist_id: null,
            provisioning_request_id: null,
            leaver_sla_within_1h: null,
          },
        ]),
      ),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Payroll />
        <Compensation />
        <Compliance />
        <Offboarding />
      </AuthShell>,
    );

    // Compliance + Offboarding hydrate on mount
    expect(await screen.findByText('CA Hydrated')).toBeInTheDocument();
    expect(await screen.findByText('Nandini Rao (EMP-101)')).toBeInTheDocument();

    // Payroll Runs tab hydrates persisted run + purpose header
    await user.click(screen.getByRole('tab', { name: 'Payroll Runs & Finalise' }));
    expect(await screen.findByText('Recent Payroll Runs')).toBeInTheDocument();
    expect((await screen.findAllByText('FINALISED')).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('INR 390000.00').length).toBeGreaterThanOrEqual(2);
    expect(seenRunPurpose).not.toBe('');

    // Compensation Components & Structures tab hydrates components, structures, and salaries
    await user.click(screen.getByRole('tab', { name: 'Components & Structures' }));
    expect(await screen.findByText('HRA_HYDRATED')).toBeInTheDocument();
    expect(screen.getByText('Hydrated Senior CTC')).toBeInTheDocument();
    expect(screen.getByText('INR 1850000.00')).toBeInTheDocument();
    expect(seenSalaryPurpose).not.toBe('');

    await expectNoA11yViolations(container);
  });
});
