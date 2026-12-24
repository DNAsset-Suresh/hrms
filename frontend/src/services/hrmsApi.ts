/** Strictly typed FastAPI v1 service adapters for BTP HRMS modules. */
import { get, patch, post } from './api';

export interface SensitivityClassSummary {
  class_code: string;
  requires_purpose: boolean;
  requires_mfa_step_up: boolean;
}

export interface RolePolicySummary {
  role_code: string;
  scope: string;
  permissions: string[];
  allowed_classes: string[];
  denied_classes: string[];
}

export interface PolicyTestPayload {
  subject_user_id: string;
  company_id: string;
  roles: string[];
  action: string;
  resource_type: string;
  sensitivity_class: string;
  channel: 'TEST' | 'AI';
  purpose?: string;
  mfa_verified: boolean;
  assigned_branch_ids: string[];
  department_subtree_ids: string[];
  resource_branch_id?: string | null;
  domain: string;
}

export interface PolicyTestResult {
  decision_id: string;
  decision: 'ALLOW' | 'DENY';
  reason_code: string;
  detail: string;
  matched_roles: string[];
}

export interface AiChatPayload {
  prompt: string;
  session_ref?: string;
  branch_id?: string | null;
  employee_id?: string | null;
  purpose?: string | null;
}

export interface AiChatResult {
  allowed: boolean;
  decision: 'ALLOW' | 'DENY' | 'PARTIAL';
  reason_code: string;
  decision_id: string | null;
  resolved_action: string;
  resolved_resources: Record<string, unknown>;
  summary: string;
  sources: string[];
  data: Record<string, unknown>;
  guidance: string | null;
}

export interface AiInteractionRecord {
  interaction_id: string;
  user_id: string;
  session_ref: string;
  prompt_redacted: string;
  resolved_action: string | null;
  decision: string;
  reason_code: string;
  response_summary: string | null;
  created_at: string;
}

export interface OrgBranchItem {
  branch_id: string;
  branch_code: string;
  branch_name: string;
  is_head_office: boolean;
  branch_status: string;
}

export interface OrgChartNode {
  employee_id: string;
  employee_number: string;
  display_name: string;
  designation_code: string;
  branch_name: string;
}

export interface OrgChartEdge {
  employee_id: string;
  manager_employee_id: string;
  line_type: 'SOLID' | 'DOTTED';
  purpose_code: string | null;
}

export interface OrgChartResponse {
  nodes: OrgChartNode[];
  edges: OrgChartEdge[];
}

export interface CrmsDistrictOfficeItem {
  district_code: string;
  branch_id: string;
  office_id: string;
  branch_code: string;
  branch_name: string;
  branch_manager_position_id: string | null;
}

export interface FmsProjectionItem {
  employee_id: string;
  employee_number: string;
  branch_id: string;
  solid_manager_employee_id: string | null;
  account_token: string | null;
  account_last4: string | null;
  ifsc_code: string | null;
  is_associate_finance_officer: boolean;
}

export interface FranchiseAgreementItem {
  franchise_agreement_id: string;
  franchise_id: string;
  agreement_document_id: string;
  valid_from: string;
  valid_to: string | null;
  status: string;
}

export interface FranchiseTerritoryItem {
  franchise_territory_id: string;
  franchise_agreement_id: string;
  district_code: string;
  is_exclusive: boolean;
}

export interface FranchiseDetailItem {
  franchise_id: string;
  organisation_id: string;
  franchise_name: string;
  status: string;
  agreements: FranchiseAgreementItem[];
  territories: FranchiseTerritoryItem[];
}

export interface PersonaCatalogueItem {
  persona_id: string;
  system_code: string;
  persona_code: string;
  role_ids: string[];
  grantable_by: string[];
  scope_type: 'ALL' | 'DISTRICT' | 'OWN' | string;
}

export interface PersonaGrantCreatePayload {
  employee_id?: string | null;
  board_member_id?: string | null;
  persona_id: string;
  scope_office_id?: string | null;
  reason: string;
  caller_department_code?: string | null;
}

export interface AccessGrantItem {
  grant_id: string;
  employee_id: string | null;
  board_member_id: string | null;
  persona_id: string;
  scope_office_id: string | null;
  granted_by_user_id: string;
  reason: string;
  valid_from: string;
  revoked_at: string | null;
}

export type ReportingMetricCode =
  | 'HEADCOUNT'
  | 'JOINERS'
  | 'LEAVERS'
  | 'ATTRITION'
  | 'VACANCIES'
  | 'ATTENDANCE_EXCEPTIONS'
  | 'LEAVE_UTILISATION'
  | 'OVERTIME'
  | 'PAYROLL_COST'
  | 'EXPENSE_TOTAL';

export interface ExecutiveMetricSummaryItem {
  metric_code: string;
  total_group_size: number;
  total_value: string | null;
  suppressed: boolean;
}

export interface ExecutiveSummaryResponse {
  from_date: string;
  to_date: string;
  branch_id: string | null;
  department_id: string | null;
  suppressed_metric_count: number;
  metrics: ExecutiveMetricSummaryItem[];
}

export interface ExportJobCreatePayload {
  report_code: ReportingMetricCode;
  export_format: 'CSV' | 'XLSX';
  from_date: string;
  to_date: string;
  dimensions: string[];
  purpose: string;
  is_unmasked: boolean;
}

export interface ExportJobItem {
  export_job_id: string;
  requested_by_user_id: string;
  report_code: string;
  filters_json: Record<string, unknown>;
  purpose: string;
  is_unmasked: boolean;
  result_document_id: string | null;
  expires_at: string | null;
  job_status: string;
}

export const fetchSensitivityClasses = () => get<SensitivityClassSummary[]>('/governance/sensitivity-classes');
export const fetchRolePolicies = () => get<RolePolicySummary[]>('/governance/roles');
export const runPolicySimulation = (payload: PolicyTestPayload) =>
  post<PolicyTestResult>('/governance/policy-test', payload);

export const sendAiAssistantPrompt = (payload: AiChatPayload) => post<AiChatResult>('/ai/chat', payload);
export const fetchAiInteractions = (limit = 25) => get<AiInteractionRecord[]>(`/ai/interactions?limit=${limit}`);

export const fetchOrgBranches = () => get<OrgBranchItem[]>('/org/branches');
export const fetchOrgChart = () => get<OrgChartResponse>('/org/chart');
export const fetchDistrictOffices = () => get<CrmsDistrictOfficeItem[]>('/districts/offices');

export const fetchFranchises = () => get<FranchiseDetailItem[]>('/franchises');
export const updateFranchiseStatus = (franchiseId: string, status: 'ACTIVE' | 'SUSPENDED' | 'ENDED') =>
  patch<{ franchise_id: string; status: string }>(`/franchises/${franchiseId}/status`, { status });

export const fetchPersonas = () => get<PersonaCatalogueItem[]>('/crms-access/personas');
export const grantCrmsPersona = (payload: PersonaGrantCreatePayload) =>
  post<AccessGrantItem>('/crms-access/grants', payload);
export const revokeCrmsPersona = (grantId: string, reason: string) =>
  post<AccessGrantItem>(`/crms-access/grants/${grantId}/revoke`, { reason });

export const fetchFmsBoundaryProjections = (branchId?: string) =>
  get<FmsProjectionItem[]>(branchId ? `/payroll/fms-projections?branch_id=${encodeURIComponent(branchId)}` : '/payroll/fms-projections');

export const fetchExecutiveSummary = (payload: { from_date: string; to_date: string; branch_id?: string | null }) =>
  post<ExecutiveSummaryResponse>('/reports/executive-summary', payload);
export const fetchExportJobs = () => get<ExportJobItem[]>('/reports/exports');
export const createExportJob = (payload: ExportJobCreatePayload) =>
  post<ExportJobItem>('/reports/exports', payload);
export const refreshReportingProjections = (payload: { from_date: string; to_date: string }) =>
  post<{ period_date: string; rows_written: number; metrics_refreshed: string[] }>('/reports/projections/refresh', payload);
