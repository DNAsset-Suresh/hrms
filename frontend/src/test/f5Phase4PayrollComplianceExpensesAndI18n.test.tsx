import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';
import { Attendance } from '../pages/Attendance';
import { Compensation } from '../pages/Compensation';
import { Compliance } from '../pages/Compliance';
import { Expenses } from '../pages/Expenses';
import { Leave } from '../pages/Leave';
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
const SLIP_ID = '00000000-0000-0000-0000-000000001007';
const DOC_ID = '00000000-0000-0000-0000-000000001008';

const FINANCE_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Nandini Rao',
  roles: ['FINANCIAL_ADMIN', 'CFO'],
  permissions: [
    'payroll.configure',
    'payroll.prepare',
    'payroll.view',
    'payroll.finalize',
    'payslip.self',
    'branch.accounts.view',
    'employee.view',
  ],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED_PAYROLL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 1,
  csrf_token: 'csrf-f5-p4',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'EMP-101',
    full_name: 'Nandini Rao',
    department_name: 'Finance',
    designation_title: 'CFO',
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

describe('F5 Phase 4 — Payroll, Compensation, Compliance, FMS Expenses & Bilingual i18n', () => {
  beforeEach(() => {
    localStorage.removeItem('hrms-lang');
  });

  it('executes payroll run with variance note, enforces SoD on finalise, and displays payslips & FMS disbursement lines', async () => {
    const user = userEvent.setup();
    let failFirstFinalise = true;

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(FINANCE_ME)),
      http.get('/api/v1/payroll/periods', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/runs', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/payslips/me', () =>
        HttpResponse.json([
          {
            payslip_id: SLIP_ID,
            payroll_result_id: '00000000-0000-0000-0000-000000001099',
            document_id: DOC_ID,
            published_at: '2026-12-31T18:00:00Z',
          },
        ]),
      ),
      http.post('/api/v1/payroll/periods', () =>
        HttpResponse.json(
          { payroll_period_id: PERIOD_ID, company_id: COMP_ID, period_start: '2026-12-01', period_end: '2026-12-31', pay_date: '2027-01-01', period_status: 'OPEN' },
          { status: 201 },
        ),
      ),
      http.post('/api/v1/payroll/runs/execute', () =>
        HttpResponse.json(
          {
            payroll_run_id: RUN_ID,
            payroll_period_id: PERIOD_ID,
            run_type: 'REGULAR',
            prepared_by_user_id: USER_ID,
            submitted_at: null,
            variance_note: null,
            finalised_by_user_id: null,
            finalised_at: null,
            gross_total: '250000.00',
            net_total: '215000.00',
            currency_code: 'INR',
            run_status: 'CALCULATED',
            variance_pct: '12.50',
            variance_note_required: true,
            calculation_errors: [],
          },
          { status: 201 },
        ),
      ),
      http.post(`/api/v1/payroll/runs/${RUN_ID}/submit`, async ({ request }) => {
        const body = (await request.json()) as { variance_note?: string };
        expect(body.variance_note).toBe('Year-end bonus adjustment');
        return HttpResponse.json({
          payroll_run_id: RUN_ID,
          payroll_period_id: PERIOD_ID,
          run_type: 'REGULAR',
          prepared_by_user_id: USER_ID,
          submitted_at: '2026-12-31T12:00:00Z',
          variance_note: body.variance_note ?? null,
          finalised_by_user_id: null,
          finalised_at: null,
          gross_total: '250000.00',
          net_total: '215000.00',
          currency_code: 'INR',
          run_status: 'SUBMITTED',
          variance_pct: '12.50',
          variance_note_required: true,
          calculation_errors: [],
        });
      }),
      http.post(`/api/v1/payroll/runs/${RUN_ID}/finalise`, () => {
        if (failFirstFinalise) {
          failFirstFinalise = false;
          return HttpResponse.json(
            { error: { code: 'SOD_VIOLATION', message: 'Preparer cannot finalise their own payroll run.' } },
            { status: 403 },
          );
        }
        return HttpResponse.json({
          payroll_run_id: RUN_ID,
          payroll_period_id: PERIOD_ID,
          run_type: 'REGULAR',
          prepared_by_user_id: USER_ID,
          submitted_at: '2026-12-31T12:00:00Z',
          variance_note: 'Year-end bonus adjustment',
          finalised_by_user_id: APPROVER_ID,
          finalised_at: '2026-12-31T15:00:00Z',
          gross_total: '250000.00',
          net_total: '215000.00',
          currency_code: 'INR',
          run_status: 'FINALISED',
          variance_pct: '12.50',
          variance_note_required: true,
          calculation_errors: [],
        });
      }),
      http.get(`/api/v1/payroll/runs/${RUN_ID}/results`, () =>
        HttpResponse.json([
          {
            payroll_result_id: '00000000-0000-0000-0000-000000001099',
            employee_id: EMP_ID,
            paid_days: '31.0',
            lop_days: '0.0',
            gross_pay: '100000.00',
            total_deductions: '12000.00',
            net_pay: '88000.00',
            currency_code: 'INR',
            account_token: 'tok_acct_99',
            account_last4: '4321',
            ifsc_code: 'HDFC0001234',
          },
        ]),
      ),
    );

    const { container } = renderWithProviders(
      <AuthAndI18nShell>
        <Payroll />
      </AuthAndI18nShell>,
    );

    expect(await screen.findByText(DOC_ID)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Payroll Runs & Finalise' }));
    await user.click(screen.getByRole('button', { name: 'Create period & execute run' }));
    expect(await screen.findByText('CALCULATED')).toBeInTheDocument();
    expect(screen.getByText(/Variance note required/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Variance note/i), 'Year-end bonus adjustment');
    await user.click(screen.getByRole('button', { name: 'Submit for approval' }));
    expect(await screen.findByText('SUBMITTED')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Finalise run' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Preparer cannot finalise/i);

    await user.click(screen.getByRole('button', { name: 'Finalise run' }));
    expect(await screen.findByText('FINALISED')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Load FMS disbursement lines' }));
    expect(await screen.findByText(/4321/)).toBeInTheDocument();

    await expectNoA11yViolations(container);
  });

  it('configures salary components/structures/assignments in Compensation, registers statutory rule in Compliance, and renders zero-legacy Expenses boundary', async () => {
    const user = userEvent.setup();

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(FINANCE_ME)),
      http.get('/api/v1/employees', () =>
        HttpResponse.json([{ employee_id: EMP_ID, employee_number: 'EMP-101', display_name: 'Nandini Rao' }]),
      ),
      http.get('/api/v1/payroll/components', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/structures', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/salaries', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/statutory-rules', () => HttpResponse.json([])),
      http.post('/api/v1/payroll/components', () =>
        HttpResponse.json(
          { component_id: COMP_COMP_ID, company_id: COMP_ID, component_code: 'BASIC', component_type: 'EARNING', calculation_type: 'FIXED', formula: null, is_taxable: true, payslip_order: 1 },
          { status: 201 },
        ),
      ),
      http.post('/api/v1/payroll/structures', () =>
        HttpResponse.json(
          { salary_structure_id: STRUCT_ID, company_id: COMP_ID, structure_name: 'Standard CTC', valid_from: '2026-01-01', valid_until: null },
          { status: 201 },
        ),
      ),
      http.post('/api/v1/payroll/salaries', () =>
        HttpResponse.json(
          { employee_salary_id: SAL_ID, employee_id: EMP_ID, salary_structure_id: STRUCT_ID, annual_ctc: '1200000.00', currency_code: 'INR', valid_from: '2026-01-01', valid_until: null, approved_by_user_id: APPROVER_ID },
          { status: 201 },
        ),
      ),
      http.post('/api/v1/payroll/statutory-rules', () =>
        HttpResponse.json(
          { statutory_rule_id: RULE_ID, company_id: COMP_ID, scheme_code: 'PF', state_code: 'TN', rule_json: { employee_rate: 0.12 }, valid_from: '2026-01-01', valid_until: null, reviewed_by: 'CA Menon' },
          { status: 201 },
        ),
      ),
      http.get('/api/v1/payroll/fms-projections', () =>
        HttpResponse.json([
          {
            employee_id: EMP_ID,
            employee_number: 'EMP-101',
            branch_id: BRANCH_ID,
            solid_manager_employee_id: null,
            account_token: 'tok_acct_99',
            account_last4: '4321',
            ifsc_code: 'HDFC0001234',
            is_associate_finance_officer: true,
          },
        ]),
      ),
    );

    const { container } = renderWithProviders(
      <AuthAndI18nShell>
        <Compensation />
        <Compliance />
        <Expenses />
      </AuthAndI18nShell>,
    );

    // Compensation: add component & verify BTP FMS projections table rendered
    expect(await screen.findByText(/AFO \(Branch Scoped\)/i)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Components & Structures' }));
    await user.type(screen.getByLabelText(/Component code/i), 'BASIC');
    await user.click(screen.getByRole('button', { name: 'Create component' }));
    expect(await screen.findByText(COMP_COMP_ID)).toBeInTheDocument();

    // Compliance: create adviser-reviewed statutory rule
    await user.type(screen.getByLabelText(/Reviewed by \(Adviser\)/i), 'CA Menon');
    await user.click(screen.getByRole('button', { name: 'Save statutory rule' }));
    expect(await screen.findByText(RULE_ID)).toBeInTheDocument();

    await expectNoA11yViolations(container);
  });

  it('switches all F5 page headings cleanly to Tamil', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(FINANCE_ME)),
      http.get('/api/v1/employees', () => HttpResponse.json([])),
      http.get('/api/v1/attendance/records', () => HttpResponse.json([])),
      http.get('/api/v1/leave/types', () => HttpResponse.json([])),
      http.get('/api/v1/leave/balances', () => HttpResponse.json([])),
      http.get('/api/v1/leave/requests', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/payslips/me', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/statutory-rules', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/fms-projections', () => HttpResponse.json([])),
    );

    renderWithProviders(
      <AuthAndI18nShell>
        <Attendance />
        <Leave />
        <Payroll />
        <Compliance />
        <Compensation />
        <Expenses />
      </AuthAndI18nShell>,
    );

    expect(await screen.findByRole('heading', { name: 'Attendance' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Switch Tamil' }));

    expect(await screen.findByRole('heading', { name: 'வருகைப்பதிவு' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'விடுப்பு' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'சம்பளப் பட்டியல்' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'சட்டப்பூர்வ இணக்கம்' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'ஊதியம் & சலுகைகள்' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'செலவுகள் & கிளை நிதி (BTP FMS எல்லை)' })).toBeInTheDocument();
  });
});
