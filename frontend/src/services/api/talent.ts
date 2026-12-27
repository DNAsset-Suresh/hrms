import { get, post } from '../api';
import { toQueryString } from './queryString';

export type RequisitionReason = 'NEW' | 'REPLACEMENT' | 'EXPANSION';
export type RequisitionStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'OPEN' | 'ON_HOLD' | 'FILLED' | 'CANCELLED';
export type ApprovalDecision = 'APPROVED' | 'REJECTED';
export type CandidateSource = 'REFERRAL' | 'JOB_PORTAL' | 'CAREERS_PAGE' | 'AGENCY' | 'CAMPUS';
export type ApplicationStage = 'APPLIED' | 'SCREENING' | 'INTERVIEW' | 'OFFER' | 'HIRED' | 'REJECTED' | 'WITHDRAWN';
export type InterviewRec = 'HIRE' | 'NO_HIRE' | 'HOLD';
export type OfferStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'SENT' | 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN';
export type ChecklistType = 'ONBOARDING' | 'OFFBOARDING';
export type ChecklistItemStatus = 'OPEN' | 'DONE' | 'NOT_APPLICABLE';
export type ProbationAction = 'CONFIRMATION' | 'PROBATION_EXTENSION' | 'SEPARATION';
export type ProbationWindowStage = 'T_30' | 'T_7' | 'OVERDUE_ESCALATE';
export type TalentEmploymentType = 'PERMANENT' | 'CONTRACT' | 'INTERN' | 'CONSULTANT' | 'FRANCHISE_STAFF';

export interface RequisitionCreate {
  readonly requisition_reference: string;
  readonly position_id?: string | null;
  readonly proposed_designation_id?: string | null;
  readonly branch_id: string;
  readonly department_id?: string | null;
  readonly headcount?: number;
  readonly reason: RequisitionReason;
  readonly hiring_manager_employee_id: string;
}

export interface RequisitionOut {
  readonly requisition_id: string;
  readonly requisition_reference: string;
  readonly position_id: string | null;
  readonly proposed_designation_id: string | null;
  readonly branch_id: string;
  readonly department_id: string | null;
  readonly headcount: number;
  readonly reason: string;
  readonly hiring_manager_employee_id: string;
  readonly requisition_status: string;
}

export interface ApprovalDecideRequest {
  readonly decision: ApprovalDecision;
  readonly reason?: string | null;
}

export interface CandidateCreate {
  readonly full_name: string;
  readonly email?: string | null;
  readonly mobile?: string | null;
  readonly resume_document_id?: string | null;
  readonly source?: CandidateSource;
  readonly consent_to_retain_until?: string | null;
}

export interface CandidateOut {
  readonly candidate_id: string;
  readonly full_name: string;
  readonly email: string | null;
  readonly mobile: string | null;
  readonly resume_document_id: string | null;
  readonly source: string;
  readonly consent_to_retain_until: string | null;
}

export interface ApplicationCreate {
  readonly requisition_id: string;
  readonly candidate_id: string;
}

export interface ApplicationOut {
  readonly application_id: string;
  readonly requisition_id: string;
  readonly candidate_id: string;
  readonly application_stage: string;
}

export interface InterviewCreate {
  readonly application_id: string;
  readonly round_no: number;
  readonly scheduled_at: string;
  readonly panel_user_ids: readonly string[];
  readonly feedback?: string | null;
  readonly rating?: number | null;
  readonly recommendation?: InterviewRec | null;
}

export interface InterviewOut {
  readonly interview_id: string;
  readonly application_id: string;
  readonly round_no: number;
  readonly scheduled_at: string;
  readonly panel_user_ids: readonly string[] | Readonly<Record<string, unknown>>;
  readonly feedback: string | null;
  readonly rating: number | null;
  readonly recommendation: string | null;
}

export interface OfferCreate {
  readonly application_id: string;
  readonly designation_id: string;
  readonly grade_id?: string | null;
  readonly annual_ctc: number | string;
  readonly currency_code?: string;
  readonly proposed_joining_date: string;
  readonly offer_document_id?: string | null;
}

export interface OfferAcceptRequest {
  readonly employee_number: string;
  readonly user_id?: string | null;
  readonly employment_type?: TalentEmploymentType;
  readonly probation_months?: number;
}

export interface OfferOut {
  readonly offer_id: string;
  readonly application_id: string;
  readonly designation_id: string;
  readonly grade_id: string | null;
  readonly annual_ctc: string | number | null;
  readonly currency_code: string;
  readonly proposed_joining_date: string;
  readonly offer_document_id: string | null;
  readonly offer_status: string;
}

export interface OfferAcceptOut {
  readonly offer_id: string;
  readonly offer_status: string;
  readonly employee_id: string;
  readonly checklist_id: string;
}

export interface ChecklistItemDef {
  readonly item_code: string;
  readonly owner_role: string;
  readonly requires_evidence?: boolean;
  readonly due_offset_days?: number;
}

export interface ChecklistTemplateCreate {
  readonly checklist_type?: ChecklistType;
  readonly designation_id?: string | null;
  readonly branch_id?: string | null;
  readonly items: readonly ChecklistItemDef[];
}

export interface ChecklistTemplateOut {
  readonly template_id: string;
  readonly checklist_type: string;
  readonly designation_id: string | null;
  readonly branch_id: string | null;
  readonly items_json: readonly ChecklistItemDef[] | Readonly<Record<string, unknown>>;
}

export interface ChecklistItemOut {
  readonly item_id: string;
  readonly checklist_id: string;
  readonly item_code: string;
  readonly owner_user_id: string | null;
  readonly due_date: string | null;
  readonly item_status: string;
  readonly evidence_document_id: string | null;
  readonly completed_at: string | null;
}

export interface ChecklistOut {
  readonly checklist_id: string;
  readonly employee_id: string;
  readonly checklist_type: string;
  readonly checklist_status: string;
  readonly items: readonly ChecklistItemOut[];
}

export interface JoinerActivateRequest {
  readonly user_id: string;
  readonly shared_roles_to_request: readonly string[];
  readonly privileged_role_requested?: boolean;
}

export interface AccessProvisioningOut {
  readonly provisioning_request_id: string;
  readonly employee_id: string;
  readonly request_type: string;
  readonly roles_to_add: readonly string[] | Readonly<Record<string, unknown>> | null;
  readonly request_status: string;
  readonly requested_at: string;
}

export interface ProbationAlertOut {
  readonly employee_id: string;
  readonly employee_number: string;
  readonly probation_end_date: string;
  readonly window_stage: ProbationWindowStage;
}

export interface ProbationDecisionRequest {
  readonly action: ProbationAction;
  readonly effective_date: string;
  readonly new_probation_end_date?: string | null;
  readonly reason: string;
}

export interface ProbationDecisionOut {
  readonly lifecycle_event_id: string;
  readonly event_type: string;
  readonly event_status: string;
}

export const createRequisition = (payload: RequisitionCreate): Promise<RequisitionOut> =>
  post<RequisitionOut>('/talent/requisitions', payload);

export const listRequisitions = (params?: { limit?: number; offset?: number }): Promise<RequisitionOut[]> =>
  get<RequisitionOut[]>(`/talent/requisitions${toQueryString(params)}`);

export const decideRequisitionStep = (
  requisitionId: string,
  stepNo: number,
  payload: ApprovalDecideRequest,
): Promise<RequisitionOut> => post<RequisitionOut>(`/talent/requisitions/${requisitionId}/approvals/${stepNo}`, payload);

export const createCandidate = (payload: CandidateCreate): Promise<CandidateOut> =>
  post<CandidateOut>('/talent/candidates', payload);

export const listCandidates = (params?: {
  source?: CandidateSource;
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<CandidateOut[]> => get<CandidateOut[]>(`/talent/candidates${toQueryString(params)}`);

export const createApplication = (payload: ApplicationCreate): Promise<ApplicationOut> =>
  post<ApplicationOut>('/talent/applications', payload);

export const listApplications = (params?: {
  requisition_id?: string;
  stage?: ApplicationStage;
  limit?: number;
  offset?: number;
}): Promise<ApplicationOut[]> => get<ApplicationOut[]>(`/talent/applications${toQueryString(params)}`);

export const recordInterview = (payload: InterviewCreate): Promise<InterviewOut> =>
  post<InterviewOut>('/talent/interviews', payload);

export const listInterviews = (params?: {
  application_id?: string;
  limit?: number;
  offset?: number;
}): Promise<InterviewOut[]> => get<InterviewOut[]>(`/talent/interviews${toQueryString(params)}`);

export const createOffer = (payload: OfferCreate): Promise<OfferOut> => post<OfferOut>('/talent/offers', payload);

export const listOffers = (params?: {
  application_id?: string;
  status?: OfferStatus;
  limit?: number;
  offset?: number;
}): Promise<OfferOut[]> => get<OfferOut[]>(`/talent/offers${toQueryString(params)}`);

export const acceptOffer = (offerId: string, payload: OfferAcceptRequest): Promise<OfferAcceptOut> =>
  post<OfferAcceptOut>(`/talent/offers/${offerId}/accept`, payload);

export const createChecklistTemplate = (
  payload: ChecklistTemplateCreate,
): Promise<{ template_id: string; checklist_type: string }> =>
  post<{ template_id: string; checklist_type: string }>('/onboarding/templates', payload);

export const listChecklistTemplates = (params?: {
  checklist_type?: ChecklistType;
  limit?: number;
  offset?: number;
}): Promise<ChecklistTemplateOut[]> => get<ChecklistTemplateOut[]>(`/onboarding/templates${toQueryString(params)}`);

export const listChecklists = (params?: {
  employee_id?: string;
  checklist_type?: ChecklistType;
  limit?: number;
  offset?: number;
}): Promise<ChecklistOut[]> => get<ChecklistOut[]>(`/onboarding/checklists${toQueryString(params)}`);

export const completeChecklistItem = (
  itemId: string,
  payload: { item_status?: ChecklistItemStatus; evidence_document_id?: string | null },
): Promise<ChecklistItemOut> => post<ChecklistItemOut>(`/onboarding/checklist-items/${itemId}/complete`, payload);

export const activateJoiner = (employeeId: string, payload: JoinerActivateRequest): Promise<AccessProvisioningOut> =>
  post<AccessProvisioningOut>(`/onboarding/joiners/${employeeId}/activate`, payload);

export const listProbationAlerts = (params?: { limit?: number; offset?: number }): Promise<ProbationAlertOut[]> =>
  get<ProbationAlertOut[]>(`/onboarding/probation/alerts${toQueryString(params)}`);

export const decideProbation = (
  employeeId: string,
  payload: ProbationDecisionRequest,
): Promise<ProbationDecisionOut> => post<ProbationDecisionOut>(`/onboarding/probation/${employeeId}/decide`, payload);
