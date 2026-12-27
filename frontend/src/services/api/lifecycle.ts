import { get, post } from '../api';
import { toQueryString } from './queryString';

export type MoverEventType =
  | 'TRANSFER'
  | 'PROMOTION'
  | 'DESIGNATION_CHANGE'
  | 'GRADE_CHANGE'
  | 'MANAGER_CHANGE'
  | 'CONFIRMATION'
  | 'PROBATION_EXTENSION';

export type SeparationType = 'RESIGNATION' | 'TERMINATION' | 'RETIREMENT' | 'END_OF_CONTRACT' | 'DEATH';
export type FnfStatus = 'CALCULATED' | 'PAID';

export interface LifecycleToValues {
  readonly branch_id?: string | null;
  readonly department_id?: string | null;
  readonly team_id?: string | null;
  readonly designation_id?: string | null;
  readonly position_id?: string | null;
  readonly grade_id?: string | null;
  readonly manager_employee_id?: string | null;
  readonly roles_to_add?: readonly string[];
  readonly roles_to_remove?: readonly string[];
}

export interface LifecycleEventCreate {
  readonly employee_id: string;
  readonly event_type: MoverEventType;
  readonly effective_date: string;
  readonly to_values: LifecycleToValues;
  readonly reason: string;
  readonly hr_override?: boolean;
}

export interface LifecycleApprovalRequest {
  readonly decision: 'APPROVED' | 'REJECTED';
  readonly reason: string;
}

export interface LifecycleEventOut {
  readonly lifecycle_event_id: string;
  readonly employee_id: string;
  readonly event_type: string;
  readonly effective_date: string;
  readonly from_values: Readonly<Record<string, unknown>> | readonly unknown[] | null;
  readonly to_values: Readonly<Record<string, unknown>> | readonly unknown[];
  readonly reason: string | null;
  readonly event_status: string;
  readonly applied_at: string | null;
  readonly arrears_required: boolean;
  readonly provisioning_request_id: string | null;
}

export interface SeparationInitiateRequest {
  readonly employee_id: string;
  readonly separation_type: SeparationType;
  readonly notice_date: string;
  readonly last_working_day: string;
  readonly exit_time?: string | null;
  readonly exit_interview_notes?: string | null;
  readonly reason: string;
}

export interface LeaverExecuteRequest {
  readonly exit_time?: string | null;
  readonly require_clearance_complete?: boolean;
  readonly hr_override_reason?: string | null;
}

export interface SeparationOut {
  readonly separation_id: string;
  readonly employee_id: string;
  readonly lifecycle_event_id: string;
  readonly separation_type: string;
  readonly notice_date: string;
  readonly last_working_day: string;
  readonly exit_time: string | null;
  readonly exit_interview_notes: string | null;
  readonly fnf_status: string;
  readonly separation_status: string;
  readonly checklist_id: string | null;
  readonly provisioning_request_id: string | null;
  readonly leaver_sla_within_1h: boolean | null;
}

export const createLifecycleEvent = (payload: LifecycleEventCreate): Promise<LifecycleEventOut> =>
  post<LifecycleEventOut>('/lifecycle/events', payload);

export const listLifecycleEvents = (params?: {
  employee_id?: string;
  limit?: number;
  offset?: number;
}): Promise<LifecycleEventOut[]> => get<LifecycleEventOut[]>(`/lifecycle/events${toQueryString(params)}`);

export const decideLifecycleStep = (
  lifecycleEventId: string,
  stepNo: number,
  payload: LifecycleApprovalRequest,
): Promise<LifecycleEventOut> =>
  post<LifecycleEventOut>(`/lifecycle/events/${lifecycleEventId}/approvals/${stepNo}`, payload);

export const applyLifecycleEvent = (lifecycleEventId: string): Promise<LifecycleEventOut> =>
  post<LifecycleEventOut>(`/lifecycle/events/${lifecycleEventId}/apply`, {});

export const initiateSeparation = (payload: SeparationInitiateRequest): Promise<SeparationOut> =>
  post<SeparationOut>('/lifecycle/separations', payload);

export const listSeparations = (params?: {
  readonly status?: string;
  readonly employee_id?: string;
  readonly limit?: number;
  readonly offset?: number;
}): Promise<SeparationOut[]> => get<SeparationOut[]>(`/lifecycle/separations${toQueryString(params)}`);

export const getSeparation = (separationId: string): Promise<SeparationOut> =>
  get<SeparationOut>(`/lifecycle/separations/${separationId}`);

export const executeLeaverExit = (separationId: string, payload: LeaverExecuteRequest): Promise<SeparationOut> =>
  post<SeparationOut>(`/lifecycle/separations/${separationId}/execute-exit`, payload);

export const updateFnfStatus = (separationId: string, payload: { fnf_status: FnfStatus }): Promise<SeparationOut> =>
  post<SeparationOut>(`/lifecycle/separations/${separationId}/fnf-status`, payload);
