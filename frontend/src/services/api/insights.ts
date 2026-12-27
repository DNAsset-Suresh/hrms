/**
 * Typed FastAPI `/api/v1/performance/*`, `/api/v1/reports/*`, and `/api/v1/ai/*`
 * adapter client for Submodule F6.
 */

import { get, post, put } from '../api';
import { toQueryString } from './queryString';

export type KpiUnit = 'PERCENT' | 'COUNT' | 'AMOUNT' | 'DAYS';
export type KpiSource = 'MANUAL' | 'SALES_PLATFORM' | 'CRMS';
export type ReviewStatus = 'DRAFT' | 'SUBMITTED' | 'CALIBRATED' | 'SHARED';
export type ExportFormat = 'CSV' | 'XLSX';
export type MetricCode =
  | 'HEADCOUNT'
  | 'JOINERS'
  | 'LEAVERS'
  | 'ATTENDANCE_RATE'
  | 'ATTENDANCE_EXCEPTIONS'
  | 'LEAVE_UTILIZATION'
  | 'LEAVE_UTILISATION'
  | 'PAYROLL_TOTAL'
  | 'PAYROLL_COST'
  | 'EXPENSE_TOTAL'
  | 'ATTRITION_RATE'
  | (string & {});
export type AllowedDimension =
  | 'company'
  | 'branch'
  | 'department'
  | 'designation'
  | 'employment_type'
  | 'branch_id'
  | 'department_id'
  | 'designation_code'
  | 'grade_code'
  | 'period_date'
  | (string & {});

export type PaginationParams = {
  readonly limit?: number;
  readonly offset?: number;
};

export interface KpiCreateInput {
  readonly kpi_code: string;
  readonly kpi_name: string;
  readonly unit: KpiUnit;
  readonly owner_branch_id?: string | null;
  readonly owner_department_id?: string | null;
  readonly target_value: number | string;
  readonly valid_from: string;
  readonly valid_until?: string | null;
}

export interface KpiOut {
  readonly kpi_id: string;
  readonly company_id: string;
  readonly kpi_code: string;
  readonly kpi_name: string;
  readonly unit: KpiUnit;
  readonly owner_branch_id: string | null;
  readonly owner_department_id: string | null;
  readonly target_value: string;
  readonly valid_from: string;
  readonly valid_until: string | null;
}

export interface KpiResultCreateInput {
  readonly kpi_id: string;
  readonly period_start: string;
  readonly period_end: string;
  readonly actual_value: number | string;
  readonly source?: KpiSource;
}

export interface KpiResultOut {
  readonly kpi_result_id: string;
  readonly kpi_id: string;
  readonly period_start: string;
  readonly period_end: string;
  readonly actual_value: string;
  readonly source: KpiSource;
}

export interface SopAudienceInput {
  readonly branch_ids?: readonly string[];
  readonly department_ids?: readonly string[];
  readonly designation_codes?: readonly string[];
}

export interface SopPublicationCreateInput {
  readonly document_id: string;
  readonly title: string;
  readonly audience: SopAudienceInput;
  readonly acknowledge_by?: string | null;
}

export interface SopPublicationOut {
  readonly sop_publication_id: string;
  readonly document_id: string;
  readonly title: string;
  readonly audience_json: Readonly<Record<string, unknown>>;
  readonly acknowledge_by: string | null;
  readonly published_by_user_id: string;
}

export interface SopAcknowledgeOut {
  readonly acknowledgement_id: string;
  readonly sop_publication_id: string;
  readonly employee_id: string;
  readonly acknowledged_at: string;
}

export interface GoalItemInput {
  readonly goal_text: string;
  readonly weight_pct: number | string;
  readonly kpi_id?: string | null;
}

export interface GoalSetRequest {
  readonly employee_id: string;
  readonly review_cycle_code: string;
  readonly goals: readonly GoalItemInput[];
}

export interface GoalOut {
  readonly goal_id: string;
  readonly employee_id: string;
  readonly review_cycle_code: string;
  readonly goal_text: string;
  readonly weight_pct: string;
  readonly kpi_id: string | null;
}

export interface ReviewCycleInitRequest {
  readonly employee_id: string;
  readonly review_cycle_code: string;
  readonly hr_reviewer_employee_id?: string | null;
}

export interface ReviewSubmitRequest {
  readonly rating?: number | null;
  readonly comments?: string | null;
  readonly review_status?: ReviewStatus;
}

export interface ReviewOut {
  readonly review_id: string;
  readonly employee_id: string;
  readonly review_cycle_code: string;
  readonly reviewer_employee_id: string;
  readonly reviewer_type: string;
  readonly rating: number | null;
  readonly comments: string | null;
  readonly review_status: ReviewStatus;
}

export type ListReviewsParams = PaginationParams & {
  readonly employee_id?: string;
  readonly review_cycle_code?: string;
};

export interface ProjectionRefreshRequest {
  readonly from_date: string;
  readonly to_date: string;
  readonly as_of_date?: string | null;
}

export interface ProjectionRefreshOut {
  readonly period_date: string;
  readonly rows_written: number;
  readonly metrics_refreshed: readonly string[];
}

export interface ExecutiveSummaryRequest {
  readonly from_date: string;
  readonly to_date: string;
  readonly branch_id?: string | null;
  readonly department_id?: string | null;
}

export interface ExecutiveMetricSummary {
  readonly metric_code: MetricCode;
  readonly total_group_size: number;
  readonly total_value: string | null;
  readonly suppressed: boolean;
}

export interface ExecutiveSummaryResponse {
  readonly from_date: string;
  readonly to_date: string;
  readonly branch_id: string | null;
  readonly department_id: string | null;
  readonly suppressed_metric_count: number;
  readonly metrics: readonly ExecutiveMetricSummary[];
}

export interface ReportingQueryRequest {
  readonly metric_code: MetricCode;
  readonly from_date: string;
  readonly to_date: string;
  readonly dimensions?: readonly AllowedDimension[];
  readonly branch_id?: string | null;
  readonly department_id?: string | null;
  readonly consolidated?: boolean;
}

export interface ReportingSliceOut {
  readonly metric_code?: MetricCode;
  readonly period_date?: string;
  readonly company_id?: string | null;
  readonly branch_id?: string | null;
  readonly department_id?: string | null;
  readonly designation_id?: string | null;
  readonly designation_code?: string | null;
  readonly grade_code?: string | null;
  readonly group_size?: number;
  readonly metric_value?: string | null;
  readonly value?: string | null;
  readonly suppressed?: boolean;
}

export interface ReportingResponse {
  readonly metric_code: MetricCode;
  readonly suppressed_slice_count: number;
  readonly items: readonly ReportingSliceOut[];
}

export interface ExportJobCreateRequest {
  readonly report_code: MetricCode;
  readonly export_format?: ExportFormat;
  readonly from_date: string;
  readonly to_date: string;
  readonly dimensions?: readonly AllowedDimension[];
  readonly purpose: string;
  readonly is_unmasked?: boolean;
}

export interface ExportJobOut {
  readonly export_job_id: string;
  readonly requested_by_user_id: string;
  readonly report_code: MetricCode;
  readonly filters_json: Readonly<Record<string, unknown>>;
  readonly purpose: string;
  readonly is_unmasked: boolean;
  readonly result_document_id: string | null;
  readonly expires_at: string;
  readonly job_status: string;
}

export interface ExportExpireOut {
  readonly expired_count: number;
}

export interface AiChatRequest {
  readonly prompt: string;
  readonly session_ref?: string;
  readonly branch_id?: string | null;
  readonly employee_id?: string | null;
  readonly purpose?: string | null;
}

export interface AiChatResponse {
  readonly allowed: boolean;
  readonly decision: string;
  readonly reason_code: string;
  readonly decision_id: string | null;
  readonly resolved_action: string | null;
  readonly resolved_resources: Readonly<Record<string, unknown>>;
  readonly summary: string;
  readonly sources: readonly (string | Readonly<Record<string, unknown>>)[];
  readonly data: Readonly<Record<string, unknown>>;
  readonly guidance: string | null;
}

export interface AiInteractionOut {
  readonly interaction_id: string;
  readonly user_id: string;
  readonly session_ref: string;
  readonly prompt_redacted: string;
  readonly resolved_action: string | null;
  readonly resolved_resources: Readonly<Record<string, unknown>> | null;
  readonly decision: string;
  readonly reason_code: string;
  readonly decision_ids: readonly string[] | null;
  readonly response_summary: string | null;
  readonly created_at: string;
}

/** Creates a KPI definition. */
export function createKpi(payload: KpiCreateInput): Promise<KpiOut> {
  return post<KpiOut>('/performance/kpis', payload);
}

/** Lists KPI definitions visible to the caller. */
export function listKpis(params?: PaginationParams): Promise<KpiOut[]> {
  return get<KpiOut[]>(`/performance/kpis${toQueryString(params)}`);
}

/** Records a periodic KPI measurement. */
export function recordKpiResult(payload: KpiResultCreateInput): Promise<KpiResultOut> {
  return post<KpiResultOut>('/performance/kpi-results', payload);
}

/** Publishes an SOP acknowledgement campaign for targeted organizational scopes. */
export function publishSop(payload: SopPublicationCreateInput): Promise<SopPublicationOut> {
  return post<SopPublicationOut>('/performance/sops', payload);
}

/** Lists SOP publications awaiting acknowledgement by the caller. */
export function listPendingSops(params?: PaginationParams): Promise<SopPublicationOut[]> {
  return get<SopPublicationOut[]>(`/performance/sops/pending${toQueryString(params)}`);
}

/** Records the current employee's acknowledgement for an SOP publication. */
export function acknowledgeSop(sopPublicationId: string): Promise<SopAcknowledgeOut> {
  return post<SopAcknowledgeOut>(
    `/performance/sops/${encodeURIComponent(sopPublicationId)}/acknowledge`,
  );
}

/** Replaces an employee's goals for a review cycle. */
export function setEmployeeGoals(payload: GoalSetRequest): Promise<GoalOut[]> {
  return put<GoalOut[]>('/performance/goals', payload);
}

/** Initiates self, manager, and HR review records for an employee cycle. */
export function initiateReviewCycle(payload: ReviewCycleInitRequest): Promise<ReviewOut[]> {
  return post<ReviewOut[]>('/performance/reviews/initiate', payload);
}

/** Submits or updates a review rating and narrative. */
export function submitReview(
  reviewId: string,
  payload: ReviewSubmitRequest,
): Promise<ReviewOut> {
  return post<ReviewOut>(`/performance/reviews/${encodeURIComponent(reviewId)}/submit`, payload);
}

/** Lists performance reviews visible under the caller's policy scope. */
export function listVisibleReviews(params?: ListReviewsParams): Promise<ReviewOut[]> {
  return get<ReviewOut[]>(`/performance/reviews${toQueryString(params)}`);
}

/** Refreshes aggregated reporting projections over a date window. */
export function refreshReportingProjections(
  payload: ProjectionRefreshRequest,
): Promise<ProjectionRefreshOut> {
  return post<ProjectionRefreshOut>('/reports/projections/refresh', payload);
}

/** Fetches the privacy-thresholded executive summary across core metrics. */
export function getExecutiveSummary(
  payload: ExecutiveSummaryRequest,
): Promise<ExecutiveSummaryResponse> {
  return post<ExecutiveSummaryResponse>('/reports/executive-summary', payload);
}

/** Queries sliced workforce metrics subject to small-group suppression. */
export function queryWorkforceMetrics(
  payload: ReportingQueryRequest,
): Promise<ReportingResponse> {
  return post<ReportingResponse>('/reports/metrics', payload);
}

/** Lists recent reporting export jobs requested by or visible to the caller. */
export function listExportJobs(params?: PaginationParams): Promise<ExportJobOut[]> {
  return get<ExportJobOut[]>(`/reports/exports${toQueryString(params)}`);
}

/** Requests a governed CSV or XLSX workforce report export job. */
export function createExportJob(payload: ExportJobCreateRequest): Promise<ExportJobOut> {
  return post<ExportJobOut>('/reports/exports', payload);
}

/** Expires stale downloadable reporting export jobs. */
export function expireStaleExportJobs(): Promise<ExportExpireOut> {
  return post<ExportExpireOut>('/reports/exports/expire-stale');
}

/** Sends a policy-checked prompt to the HRMS AI assistant. */
export function sendAiChat(payload: AiChatRequest): Promise<AiChatResponse> {
  return post<AiChatResponse>('/ai/chat', payload);
}

/** Lists redacted AI assistant interaction logs visible to the caller. */
export function listAiInteractions(params?: PaginationParams): Promise<AiInteractionOut[]> {
  return get<AiInteractionOut[]>(`/ai/interactions${toQueryString(params)}`);
}
