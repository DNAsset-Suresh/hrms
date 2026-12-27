import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { ApiError, setCsrf } from '../services/api';
import {
  assignEmployeeSalary,
  createPayrollExport,
  createPayrollPeriod,
  createSalaryComponent,
  createSalaryStructure,
  createStatutoryRule,
  executePayrollRun,
  finalisePayrollRun,
  getFmsBoundaryProjections,
  getRunResultsForFms,
  ingestFmsEvent,
  listEmployeeSalaries,
  listMyPayslips,
  listPayrollPeriods,
  listPayrollRuns,
  listSalaryComponents,
  listSalaryStructures,
  listStatutoryRules,
  submitPayrollRun,
} from '../services/api/payroll';
import {
  addHoliday,
  applyLeave,
  attachLeaveDocument,
  cancelLeave,
  createAttendanceException,
  createAttendancePeriod,
  createHolidayCalendar,
  createLeavePolicy,
  createLeaveType,
  createShift,
  createShiftAssignment,
  decideLeave,
  decideRegularisation,
  getMyLeaveBalance,
  importDevicePunches,
  listAttendanceExceptions,
  listAttendancePeriods,
  listAttendanceRecords,
  listCalendarHolidays,
  listHolidayCalendars,
  listLeaveBalances,
  listLeavePolicies,
  listLeaveRequests,
  listLeaveTypes,
  listRegularisations,
  listShiftAssignments,
  listShifts,
  lockAttendancePeriod,
  readLeaveDocument,
  recommendLeave,
  recordLeaveAccrual,
  recordPunch,
  reviewAttendanceException,
  submitRegularisation,
} from '../services/api/time';
import { server } from './setup';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const SHIFT_ID = '00000000-0000-0000-0000-000000000201';
const CAL_ID = '00000000-0000-0000-0000-000000000301';
const PERIOD_ID = '00000000-0000-0000-0000-000000000401';
const REC_ID = '00000000-0000-0000-0000-000000000501';
const EXC_ID = '00000000-0000-0000-0000-000000000601';
const REG_ID = '00000000-0000-0000-0000-000000000701';
const LT_ID = '00000000-0000-0000-0000-000000000801';
const LR_ID = '00000000-0000-0000-0000-000000000901';
const LD_ID = '00000000-0000-0000-0000-000000000902';
const DOC_ID = '00000000-0000-0000-0000-000000000999';
const COMP_COMP_ID = '00000000-0000-0000-0000-000000001001';
const STRUCT_ID = '00000000-0000-0000-0000-000000001002';
const PAY_PER_ID = '00000000-0000-0000-0000-000000001003';
const RUN_ID = '00000000-0000-0000-0000-000000001004';

describe('F5 Phase 1 — Typed Attendance, Leave & Payroll/FMS Adapters', () => {
  beforeEach(() => {
    setCsrf('test-csrf-f5');
  });

  it('routes /attendance endpoints cleanly with query filters and period locks', async () => {
    server.use(
      http.post('/api/v1/attendance/shifts', () =>
        HttpResponse.json({ shift_id: SHIFT_ID, company_id: COMP_ID, shift_code: 'GEN', start_time: '09:30:00', end_time: '18:30:00', grace_minutes: 10, break_minutes: 60, week_offs: ['SUN'] }, { status: 201 }),
      ),
      http.get('/api/v1/attendance/shifts', () => HttpResponse.json([])),
      http.post('/api/v1/attendance/shift-assignments', () =>
        HttpResponse.json({ shift_assignment_id: SHIFT_ID, shift_id: SHIFT_ID, branch_id: BRANCH_ID, team_id: null, employee_id: null, valid_from: '2026-12-01', valid_until: null }, { status: 201 }),
      ),
      http.get('/api/v1/attendance/shift-assignments', ({ request }) => {
        expect(new URL(request.url).searchParams.get('branch_id')).toBe(BRANCH_ID);
        return HttpResponse.json([]);
      }),
      http.post('/api/v1/attendance/holiday-calendars', () => HttpResponse.json({ holiday_calendar_id: CAL_ID, calendar_name: 'TN 2026' }, { status: 201 })),
      http.get('/api/v1/attendance/holiday-calendars', () => HttpResponse.json([])),
      http.get(`/api/v1/attendance/holiday-calendars/${CAL_ID}/holidays`, () => HttpResponse.json([])),
      http.post(`/api/v1/attendance/holiday-calendars/${CAL_ID}/holidays`, () => HttpResponse.json({ holiday_id: CAL_ID, holiday_date: '2026-01-15' }, { status: 201 })),
      http.post('/api/v1/attendance/periods', () => HttpResponse.json({ attendance_period_id: PERIOD_ID, company_id: COMP_ID, period_start: '2026-12-01', period_end: '2026-12-31', locked_at: null, locked_by_user_id: null }, { status: 201 })),
      http.get('/api/v1/attendance/periods', ({ request }) => {
        expect(new URL(request.url).searchParams.get('locked')).toBe('false');
        return HttpResponse.json([]);
      }),
      http.post(`/api/v1/attendance/periods/${PERIOD_ID}/lock`, () =>
        HttpResponse.json({ attendance_period_id: PERIOD_ID, company_id: COMP_ID, period_start: '2026-12-01', period_end: '2026-12-31', locked_at: '2026-12-31T23:00:00Z', locked_by_user_id: EMP_ID }),
      ),
      http.post('/api/v1/attendance/punch', () =>
        HttpResponse.json({ attendance_record_id: REC_ID, employee_id: EMP_ID, work_date: '2026-12-27', check_in_at: '2026-12-27T04:00:00Z', check_out_at: null, source: 'WEB', check_in_lat: '13.08', check_in_lng: '80.27', day_status: 'PRESENT', attendance_period_id: PERIOD_ID }),
      ),
      http.get('/api/v1/attendance/records', ({ request }) => {
        expect(new URL(request.url).searchParams.get('employee_id')).toBe(EMP_ID);
        return HttpResponse.json([]);
      }),
      http.post('/api/v1/attendance/imports', () => HttpResponse.json({ import_id: REC_ID, branch_id: BRANCH_ID, row_count: 1, matched_count: 1, import_status: 'PROCESSED' }, { status: 201 })),
      http.post('/api/v1/attendance/exceptions', () => HttpResponse.json({ exception_id: EXC_ID, attendance_record_id: REC_ID, exception_type: 'LATE', branch_id: BRANCH_ID, department_id: null, review_status: 'OPEN', reviewed_by_user_id: null, review_note: null }, { status: 201 })),
      http.get('/api/v1/attendance/exceptions', ({ request }) => {
        expect(new URL(request.url).searchParams.get('review_status')).toBe('OPEN');
        return HttpResponse.json([]);
      }),
      http.post(`/api/v1/attendance/exceptions/${EXC_ID}/review`, () => HttpResponse.json({ exception_id: EXC_ID, attendance_record_id: REC_ID, exception_type: 'LATE', branch_id: BRANCH_ID, department_id: null, review_status: 'ACCEPTED', reviewed_by_user_id: EMP_ID, review_note: 'Approved' })),
      http.post('/api/v1/attendance/regularisations', () => HttpResponse.json({ regularisation_id: REG_ID, attendance_record_id: REC_ID, requested_in_at: '2026-12-27T04:00:00Z', requested_out_at: null, reason: 'Field visit', request_status: 'PENDING', decided_by_user_id: null }, { status: 201 })),
      http.get('/api/v1/attendance/regularisations', () => HttpResponse.json([])),
      http.post(`/api/v1/attendance/regularisations/${REG_ID}/decide`, () => HttpResponse.json({ regularisation_id: REG_ID, attendance_record_id: REC_ID, requested_in_at: '2026-12-27T04:00:00Z', requested_out_at: null, reason: 'Field visit', request_status: 'APPROVED', decided_by_user_id: EMP_ID })),
    );

    expect((await createShift({ company_id: COMP_ID, shift_code: 'GEN', start_time: '09:30:00', end_time: '18:30:00' })).shift_code).toBe('GEN');
    expect(await listShifts()).toEqual([]);
    expect((await createShiftAssignment({ shift_id: SHIFT_ID, branch_id: BRANCH_ID, valid_from: '2026-12-01' })).branch_id).toBe(BRANCH_ID);
    expect(await listShiftAssignments({ branch_id: BRANCH_ID })).toEqual([]);
    expect((await createHolidayCalendar({ company_id: COMP_ID, calendar_name: 'TN 2026', calendar_year: 2026 })).holiday_calendar_id).toBe(CAL_ID);
    expect(await listHolidayCalendars()).toEqual([]);
    expect(await listCalendarHolidays(CAL_ID)).toEqual([]);
    expect((await addHoliday(CAL_ID, { holiday_date: '2026-01-15', holiday_name: 'Pongal' })).holiday_date).toBe('2026-01-15');
    expect((await createAttendancePeriod({ company_id: COMP_ID, period_start: '2026-12-01', period_end: '2026-12-31' })).attendance_period_id).toBe(PERIOD_ID);
    expect(await listAttendancePeriods({ locked: false })).toEqual([]);
    expect((await lockAttendancePeriod(PERIOD_ID)).locked_at).toBeTruthy();
    expect((await recordPunch({ work_date: '2026-12-27', punch_kind: 'IN', geo_consent_enabled: true })).day_status).toBe('PRESENT');
    expect(await listAttendanceRecords({ employee_id: EMP_ID })).toEqual([]);
    expect((await importDevicePunches({ branch_id: BRANCH_ID, document_id: DOC_ID, rows: [{ employee_number: 'EMP-101', punched_at: '2026-12-27T04:00:00Z' }] })).matched_count).toBe(1);
    expect((await createAttendanceException({ attendance_record_id: REC_ID, exception_type: 'LATE' })).exception_id).toBe(EXC_ID);
    expect(await listAttendanceExceptions({ review_status: 'OPEN' })).toEqual([]);
    expect((await reviewAttendanceException(EXC_ID, { review_status: 'ACCEPTED', review_note: 'Approved' })).review_status).toBe('ACCEPTED');
    expect((await submitRegularisation({ attendance_record_id: REC_ID, requested_in_at: '2026-12-27T04:00:00Z', reason: 'Field visit' })).regularisation_id).toBe(REG_ID);
    expect(await listRegularisations()).toEqual([]);
    expect((await decideRegularisation(REG_ID, { decision: 'APPROVED' })).request_status).toBe('APPROVED');
  });

  it('routes /leave endpoints including medical X-Access-Purpose header cleanly', async () => {
    let seenPurpose = '';
    server.use(
      http.get('/api/v1/leave/types', () => HttpResponse.json([])),
      http.post('/api/v1/leave/types', () => HttpResponse.json({ leave_type_id: LT_ID, company_id: COMP_ID, leave_code: 'SL', leave_name: 'Sick Leave', is_paid: true, allows_half_day: true, requires_document_after_days: 2 }, { status: 201 })),
      http.get('/api/v1/leave/policies', () => HttpResponse.json([])),
      http.post('/api/v1/leave/policies', () => HttpResponse.json({ leave_policy_id: LT_ID, leave_type_id: LT_ID, branch_id: null, employment_type: null, annual_entitlement: '12.00', accrual_frequency: 'MONTHLY', valid_from: '2026-01-01', valid_until: null }, { status: 201 })),
      http.post('/api/v1/leave/accruals', () => HttpResponse.json({ ledger_id: LT_ID, days: '1.00' }, { status: 201 })),
      http.get('/api/v1/leave/balances', () => HttpResponse.json([])),
      http.get(`/api/v1/leave/balances/${LT_ID}`, () => HttpResponse.json({ employee_id: EMP_ID, leave_type_id: LT_ID, balance_days: '6.50' })),
      http.get('/api/v1/leave/requests', ({ request }) => {
        expect(new URL(request.url).searchParams.get('request_status')).toBe('PENDING');
        return HttpResponse.json([]);
      }),
      http.post('/api/v1/leave/requests', () => HttpResponse.json({ leave_request_id: LR_ID, employee_id: EMP_ID, leave_type_id: LT_ID, from_date: '2026-12-28', to_date: '2026-12-29', half_day_session: null, days_requested: '2.00', reason: 'Fever', is_loss_of_pay: false, request_status: 'PENDING' }, { status: 201 })),
      http.post(`/api/v1/leave/requests/${LR_ID}/recommend`, () => HttpResponse.json({ leave_request_id: LR_ID, employee_id: EMP_ID, leave_type_id: LT_ID, from_date: '2026-12-28', to_date: '2026-12-29', half_day_session: null, days_requested: '2.00', reason: 'Fever', is_loss_of_pay: false, request_status: 'RECOMMENDED' })),
      http.post(`/api/v1/leave/requests/${LR_ID}/decide`, () => HttpResponse.json({ leave_request_id: LR_ID, employee_id: EMP_ID, leave_type_id: LT_ID, from_date: '2026-12-28', to_date: '2026-12-29', half_day_session: null, days_requested: '2.00', reason: 'Fever', is_loss_of_pay: false, request_status: 'APPROVED' })),
      http.post(`/api/v1/leave/requests/${LR_ID}/cancel`, () => HttpResponse.json({ leave_request_id: LR_ID, employee_id: EMP_ID, leave_type_id: LT_ID, from_date: '2026-12-28', to_date: '2026-12-29', half_day_session: null, days_requested: '2.00', reason: 'Fever', is_loss_of_pay: false, request_status: 'CANCELLED' })),
      http.post(`/api/v1/leave/requests/${LR_ID}/documents`, () => HttpResponse.json({ leave_document_id: LD_ID, leave_request_id: LR_ID, document_id: DOC_ID, sensitivity_class: 'RESTRICTED_MEDICAL', verified_by_user_id: null, verified_at: null }, { status: 201 })),
      http.get(`/api/v1/leave/documents/${LD_ID}`, ({ request }) => {
        seenPurpose = request.headers.get('X-Access-Purpose') ?? '';
        return HttpResponse.json({ leave_document_id: LD_ID, leave_request_id: LR_ID, document_id: DOC_ID, sensitivity_class: 'RESTRICTED_MEDICAL', verified_by_user_id: null, verified_at: null });
      }),
    );

    expect(await listLeaveTypes()).toEqual([]);
    expect((await createLeaveType({ company_id: COMP_ID, leave_code: 'SL', leave_name: 'Sick Leave' })).leave_code).toBe('SL');
    expect(await listLeavePolicies()).toEqual([]);
    expect((await createLeavePolicy({ leave_type_id: LT_ID, annual_entitlement: 12, valid_from: '2026-01-01' })).annual_entitlement).toBe('12.00');
    expect((await recordLeaveAccrual({ employee_id: EMP_ID, leave_type_id: LT_ID, days: 1, effective_date: '2026-12-01' })).days).toBe('1.00');
    expect(await listLeaveBalances()).toEqual([]);
    expect((await getMyLeaveBalance(LT_ID)).balance_days).toBe('6.50');
    expect(await listLeaveRequests({ request_status: 'PENDING' })).toEqual([]);
    expect((await applyLeave({ leave_type_id: LT_ID, from_date: '2026-12-28', to_date: '2026-12-29', reason: 'Fever' })).request_status).toBe('PENDING');
    expect((await recommendLeave(LR_ID, { decision: 'RECOMMENDED' })).request_status).toBe('RECOMMENDED');
    expect((await decideLeave(LR_ID, { decision: 'APPROVED' })).request_status).toBe('APPROVED');
    expect((await cancelLeave(LR_ID)).request_status).toBe('CANCELLED');
    expect((await attachLeaveDocument(LR_ID, { document_id: DOC_ID, is_medical: true, content_type: 'application/pdf', size_bytes: 1024 })).sensitivity_class).toBe('RESTRICTED_MEDICAL');
    await readLeaveDocument(LD_ID, 'Verify fitness certificate');
    expect(seenPurpose).toBe('Verify fitness certificate');
  });

  it('routes /payroll and FMS boundary endpoints and surfaces typed SoD ApiError', async () => {
    let seenRunsPurpose = '';
    let seenSalariesPurpose = '';
    server.use(
      http.get('/api/v1/payroll/components', () => HttpResponse.json([])),
      http.post('/api/v1/payroll/components', () => HttpResponse.json({ component_id: COMP_COMP_ID, company_id: COMP_ID, component_code: 'BASIC', component_type: 'EARNING', calculation_type: 'FIXED', formula: null, is_taxable: true, payslip_order: 1 }, { status: 201 })),
      http.get('/api/v1/payroll/structures', () => HttpResponse.json([])),
      http.post('/api/v1/payroll/structures', () => HttpResponse.json({ salary_structure_id: STRUCT_ID, company_id: COMP_ID, structure_name: 'Standard CTC', valid_from: '2026-01-01', valid_until: null }, { status: 201 })),
      http.get('/api/v1/payroll/salaries', ({ request }) => {
        seenSalariesPurpose = request.headers.get('X-Access-Purpose') ?? '';
        return HttpResponse.json([]);
      }),
      http.post('/api/v1/payroll/salaries', () => HttpResponse.json({ employee_salary_id: STRUCT_ID, employee_id: EMP_ID, salary_structure_id: STRUCT_ID, annual_ctc: '1200000.00', currency_code: 'INR', valid_from: '2026-01-01', valid_until: null, approved_by_user_id: COMP_ID }, { status: 201 })),
      http.get('/api/v1/payroll/statutory-rules', () => HttpResponse.json([])),
      http.post('/api/v1/payroll/statutory-rules', () => HttpResponse.json({ statutory_rule_id: STRUCT_ID, company_id: COMP_ID, scheme_code: 'PF', state_code: 'TN', rule_json: { rate: 0.12 }, valid_from: '2026-01-01', valid_until: null, reviewed_by: 'CA Rao' }, { status: 201 })),
      http.get('/api/v1/payroll/periods', () => HttpResponse.json([])),
      http.post('/api/v1/payroll/periods', () => HttpResponse.json({ payroll_period_id: PAY_PER_ID, company_id: COMP_ID, period_start: '2026-12-01', period_end: '2026-12-31', pay_date: '2027-01-01', period_status: 'OPEN' }, { status: 201 })),
      http.get('/api/v1/payroll/runs', ({ request }) => {
        seenRunsPurpose = request.headers.get('X-Access-Purpose') ?? '';
        return HttpResponse.json([]);
      }),
      http.post('/api/v1/payroll/runs/execute', () => HttpResponse.json({ payroll_run_id: RUN_ID, payroll_period_id: PAY_PER_ID, run_type: 'REGULAR', prepared_by_user_id: EMP_ID, submitted_at: null, variance_note: null, finalised_by_user_id: null, finalised_at: null, gross_total: '100000.00', net_total: '88000.00', currency_code: 'INR', run_status: 'CALCULATED', variance_pct: '0.00', variance_note_required: false, calculation_errors: [] }, { status: 201 })),
      http.post(`/api/v1/payroll/runs/${RUN_ID}/submit`, () => HttpResponse.json({ payroll_run_id: RUN_ID, payroll_period_id: PAY_PER_ID, run_type: 'REGULAR', prepared_by_user_id: EMP_ID, submitted_at: '2026-12-31T12:00:00Z', variance_note: 'Reviewed', finalised_by_user_id: null, finalised_at: null, gross_total: '100000.00', net_total: '88000.00', currency_code: 'INR', run_status: 'SUBMITTED', variance_pct: '0.00', variance_note_required: false, calculation_errors: [] })),
      http.post(`/api/v1/payroll/runs/${RUN_ID}/finalise`, () => HttpResponse.json({ error: { code: 'SOD_VIOLATION', message: 'Preparer cannot finalise payroll run.' } }, { status: 403 })),
      http.get(`/api/v1/payroll/runs/${RUN_ID}/results`, () => HttpResponse.json([])),
      http.post(`/api/v1/payroll/runs/${RUN_ID}/exports`, () => HttpResponse.json({ payroll_export_id: RUN_ID, payroll_run_id: RUN_ID, export_type: 'BANK_FILE', document_id: DOC_ID, checksum_sha256: 'abc', exported_by_user_id: EMP_ID, exported_at: '2026-12-31T14:00:00Z' }, { status: 201 })),
      http.get('/api/v1/payroll/payslips/me', () => HttpResponse.json([])),
      http.post('/api/v1/payroll/fms-events', () => HttpResponse.json({ status: 'INGESTED' })),
      http.get('/api/v1/payroll/fms-projections', ({ request }) => {
        expect(new URL(request.url).searchParams.get('branch_id')).toBe(BRANCH_ID);
        return HttpResponse.json([]);
      }),
    );

    expect(await listSalaryComponents()).toEqual([]);
    expect((await createSalaryComponent({ component_code: 'BASIC', component_type: 'EARNING', calculation_type: 'FIXED', payslip_order: 1 })).component_code).toBe('BASIC');
    expect(await listSalaryStructures()).toEqual([]);
    expect((await createSalaryStructure({ structure_name: 'Standard CTC', valid_from: '2026-01-01', components: [{ component_id: COMP_COMP_ID }] })).salary_structure_id).toBe(STRUCT_ID);
    expect(await listEmployeeSalaries({ purpose: 'Salary audit' })).toEqual([]);
    expect(seenSalariesPurpose).toBe('Salary audit');
    expect((await assignEmployeeSalary({ employee_id: EMP_ID, salary_structure_id: STRUCT_ID, annual_ctc: 1200000, valid_from: '2026-01-01', approved_by_user_id: COMP_ID })).annual_ctc).toBe('1200000.00');
    expect(await listStatutoryRules()).toEqual([]);
    expect((await createStatutoryRule({ scheme_code: 'PF', state_code: 'TN', rule_json: { rate: 0.12 }, valid_from: '2026-01-01', reviewed_by: 'CA Rao' })).scheme_code).toBe('PF');
    expect(await listPayrollPeriods()).toEqual([]);
    expect((await createPayrollPeriod({ period_start: '2026-12-01', period_end: '2026-12-31', pay_date: '2027-01-01' })).payroll_period_id).toBe(PAY_PER_ID);
    expect(await listPayrollRuns({ purpose: 'Payroll run review' })).toEqual([]);
    expect(seenRunsPurpose).toBe('Payroll run review');
    expect((await executePayrollRun({ payroll_period_id: PAY_PER_ID })).run_status).toBe('CALCULATED');
    expect((await submitPayrollRun(RUN_ID, { variance_note: 'Reviewed' })).run_status).toBe('SUBMITTED');
    await expect(finalisePayrollRun(RUN_ID)).rejects.toMatchObject({ status: 403, code: 'SOD_VIOLATION' } satisfies Partial<ApiError>);
    expect(await getRunResultsForFms(RUN_ID)).toEqual([]);
    expect((await createPayrollExport(RUN_ID, { export_type: 'BANK_FILE', document_id: DOC_ID, content_digest_input: 'hash' })).export_type).toBe('BANK_FILE');
    expect(await listMyPayslips()).toEqual([]);
    expect(await ingestFmsEvent({ message_id: 'msg-1', event_type: 'SalaryPaymentCompleted', correlation_id: 'corr-1', payload: {} })).toEqual({ status: 'INGESTED' });
    expect(await getFmsBoundaryProjections({ branch_id: BRANCH_ID })).toEqual([]);
  });
});
