import { get, post } from '../api';
import { toQueryString } from './queryString';

export type ComponentType = 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION' | 'REIMBURSEMENT';
export type CalculationType = 'FIXED' | 'PERCENT_OF' | 'FORMULA' | 'STATUTORY';
export type SchemeCode = 'PF' | 'ESI' | 'PT' | 'TDS' | 'LWF';
export type RunType = 'REGULAR' | 'OFF_CYCLE' | 'FNF';
export type ExportType = 'BANK_FILE' | 'JOURNAL' | 'STATUTORY_RETURN';

export interface SalaryComponentOut {
  readonly component_id: string;
  readonly company_id: string;
  readonly component_code: string;
  readonly component_type: string;
  readonly calculation_type: string;
  readonly formula: string | null;
  readonly is_taxable: boolean;
  readonly payslip_order: number;
}

export interface SalaryStructureOut {
  readonly salary_structure_id: string;
  readonly company_id: string;
  readonly structure_name: string;
  readonly valid_from: string;
  readonly valid_until: string | null;
}

export interface EmployeeSalaryOut {
  readonly employee_salary_id: string;
  readonly employee_id: string;
  readonly salary_structure_id: string;
  readonly annual_ctc: string | number;
  readonly currency_code: string;
  readonly valid_from: string;
  readonly valid_until: string | null;
  readonly approved_by_user_id: string;
}

export interface StatutoryRuleOut {
  readonly statutory_rule_id: string;
  readonly company_id: string;
  readonly scheme_code: string;
  readonly state_code: string | null;
  readonly rule_json: Readonly<Record<string, unknown>>;
  readonly valid_from: string;
  readonly valid_until: string | null;
  readonly reviewed_by: string | null;
}

export interface PayrollPeriodOut {
  readonly payroll_period_id: string;
  readonly company_id: string;
  readonly period_start: string;
  readonly period_end: string;
  readonly pay_date: string;
  readonly period_status: string;
}

export interface PayrollRunOut {
  readonly payroll_run_id: string;
  readonly payroll_period_id: string;
  readonly run_type: string;
  readonly prepared_by_user_id: string;
  readonly submitted_at: string | null;
  readonly variance_note: string | null;
  readonly finalised_by_user_id: string | null;
  readonly finalised_at: string | null;
  readonly gross_total: string | number | null;
  readonly net_total: string | number | null;
  readonly currency_code: string;
  readonly run_status: string;
  readonly variance_pct: string | number | null;
  readonly variance_note_required: boolean;
  readonly calculation_errors: readonly Readonly<Record<string, unknown>>[];
}

export interface PayrollResultFmsLineOut {
  readonly payroll_result_id: string;
  readonly employee_id: string;
  readonly paid_days: string | number;
  readonly lop_days: string | number;
  readonly gross_pay: string | number;
  readonly total_deductions: string | number;
  readonly net_pay: string | number;
  readonly currency_code: string;
  readonly account_token: string | null;
  readonly account_last4: string | null;
  readonly ifsc_code: string | null;
}

export interface PayslipOut {
  readonly payslip_id: string;
  readonly payroll_result_id: string;
  readonly document_id: string;
  readonly published_at: string;
}

export interface PayrollExportOut {
  readonly payroll_export_id: string;
  readonly payroll_run_id: string;
  readonly export_type: string;
  readonly document_id: string;
  readonly checksum_sha256: string;
  readonly exported_by_user_id: string;
  readonly exported_at: string;
}

export interface FmsBoundaryEmployeeProjectionOut {
  readonly employee_id: string;
  readonly employee_number: string;
  readonly branch_id: string;
  readonly solid_manager_employee_id: string | null;
  readonly account_token: string | null;
  readonly account_last4: string | null;
  readonly ifsc_code: string | null;
  readonly is_associate_finance_officer: boolean;
}

const PAYROLL_CONFIG_PURPOSE = 'Payroll configuration & master management';
const PAYROLL_RUN_PURPOSE = 'Payroll run verification & processing';
const SALARY_REVIEW_PURPOSE = 'Compensation structure & CTC review';

export const listSalaryComponents = (params?: {
  readonly limit?: number;
  readonly offset?: number;
}): Promise<SalaryComponentOut[]> =>
  get<SalaryComponentOut[]>(`/payroll/components${toQueryString(params)}`);

export const createSalaryComponent = (payload: {
  component_code: string;
  component_type: ComponentType;
  calculation_type: CalculationType;
  formula?: string | null;
  is_taxable?: boolean;
  payslip_order: number;
}): Promise<SalaryComponentOut> =>
  post<SalaryComponentOut>('/payroll/components', payload, { 'X-Access-Purpose': PAYROLL_CONFIG_PURPOSE });

export const listSalaryStructures = (params?: {
  readonly limit?: number;
  readonly offset?: number;
}): Promise<SalaryStructureOut[]> =>
  get<SalaryStructureOut[]>(`/payroll/structures${toQueryString(params)}`);

export const createSalaryStructure = (payload: {
  structure_name: string;
  valid_from: string;
  valid_until?: string | null;
  components: readonly { readonly component_id: string; readonly override_formula?: string | null }[];
}): Promise<SalaryStructureOut> =>
  post<SalaryStructureOut>('/payroll/structures', payload, { 'X-Access-Purpose': PAYROLL_CONFIG_PURPOSE });

export const listEmployeeSalaries = (params?: {
  readonly employee_id?: string;
  readonly limit?: number;
  readonly offset?: number;
  readonly purpose?: string;
}): Promise<EmployeeSalaryOut[]> => {
  const { purpose, ...query } = params ?? {};
  return get<EmployeeSalaryOut[]>(`/payroll/salaries${toQueryString(query)}`, {
    'X-Access-Purpose': purpose?.trim() || SALARY_REVIEW_PURPOSE,
  });
};

export const assignEmployeeSalary = (payload: {
  employee_id: string;
  salary_structure_id: string;
  annual_ctc: number | string;
  currency_code?: string;
  valid_from: string;
  approved_by_user_id: string;
}): Promise<EmployeeSalaryOut> =>
  post<EmployeeSalaryOut>('/payroll/salaries', payload, { 'X-Access-Purpose': SALARY_REVIEW_PURPOSE });

export const listStatutoryRules = (params?: {
  readonly scheme_code?: SchemeCode;
  readonly state_code?: string;
  readonly limit?: number;
  readonly offset?: number;
}): Promise<StatutoryRuleOut[]> =>
  get<StatutoryRuleOut[]>(`/payroll/statutory-rules${toQueryString(params)}`);

export const createStatutoryRule = (payload: {
  scheme_code: SchemeCode;
  state_code?: string | null;
  rule_json: Readonly<Record<string, unknown>>;
  valid_from: string;
  valid_until?: string | null;
  reviewed_by: string;
}): Promise<StatutoryRuleOut> =>
  post<StatutoryRuleOut>('/payroll/statutory-rules', payload, { 'X-Access-Purpose': PAYROLL_CONFIG_PURPOSE });

export const listPayrollPeriods = (params?: {
  readonly period_status?: string;
  readonly limit?: number;
  readonly offset?: number;
}): Promise<PayrollPeriodOut[]> =>
  get<PayrollPeriodOut[]>(`/payroll/periods${toQueryString(params)}`);

export const createPayrollPeriod = (payload: {
  period_start: string;
  period_end: string;
  pay_date: string;
}): Promise<PayrollPeriodOut> =>
  post<PayrollPeriodOut>('/payroll/periods', payload, { 'X-Access-Purpose': PAYROLL_RUN_PURPOSE });

export const listPayrollRuns = (params?: {
  readonly payroll_period_id?: string;
  readonly run_status?: string;
  readonly limit?: number;
  readonly offset?: number;
  readonly purpose?: string;
}): Promise<PayrollRunOut[]> => {
  const { purpose, ...query } = params ?? {};
  return get<PayrollRunOut[]>(`/payroll/runs${toQueryString(query)}`, {
    'X-Access-Purpose': purpose?.trim() || PAYROLL_RUN_PURPOSE,
  });
};

export const executePayrollRun = (payload: {
  payroll_period_id: string;
  run_type?: RunType;
  currency_code?: string;
  employee_ids?: readonly string[] | null;
  require_attendance_locked?: boolean;
  state_code?: string;
}): Promise<PayrollRunOut> =>
  post<PayrollRunOut>('/payroll/runs/execute', payload, { 'X-Access-Purpose': PAYROLL_RUN_PURPOSE });

export const submitPayrollRun = (
  payrollRunId: string,
  payload: { variance_note?: string | null },
): Promise<PayrollRunOut> =>
  post<PayrollRunOut>(`/payroll/runs/${payrollRunId}/submit`, payload, { 'X-Access-Purpose': PAYROLL_RUN_PURPOSE });

export const finalisePayrollRun = (payrollRunId: string): Promise<PayrollRunOut> =>
  post<PayrollRunOut>(`/payroll/runs/${payrollRunId}/finalise`, {}, { 'X-Access-Purpose': PAYROLL_RUN_PURPOSE });

export const getRunResultsForFms = (payrollRunId: string, purpose?: string): Promise<PayrollResultFmsLineOut[]> =>
  get<PayrollResultFmsLineOut[]>(`/payroll/runs/${payrollRunId}/results`, {
    'X-Access-Purpose': purpose?.trim() || PAYROLL_RUN_PURPOSE,
  });

export const createPayrollExport = (
  payrollRunId: string,
  payload: { export_type: ExportType; document_id: string; content_digest_input: string },
): Promise<PayrollExportOut> =>
  post<PayrollExportOut>(`/payroll/runs/${payrollRunId}/exports`, payload, {
    'X-Access-Purpose': PAYROLL_RUN_PURPOSE,
  });

export const listMyPayslips = (): Promise<PayslipOut[]> => get<PayslipOut[]>('/payroll/payslips/me');

export const ingestFmsEvent = (payload: {
  message_id: string;
  event_type: 'SalaryPaymentCompleted' | 'ExpenseApproved';
  correlation_id: string;
  payload: Readonly<Record<string, unknown>>;
}): Promise<Record<string, string>> => post<Record<string, string>>('/payroll/fms-events', payload);

export const getFmsBoundaryProjections = (params?: {
  branch_id?: string;
}): Promise<FmsBoundaryEmployeeProjectionOut[]> =>
  get<FmsBoundaryEmployeeProjectionOut[]>(`/payroll/fms-projections${toQueryString(params)}`);
