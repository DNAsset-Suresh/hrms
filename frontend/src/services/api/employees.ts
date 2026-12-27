import { get, post, put } from '../api';
import type { SensitivityClass } from './governance';
import { toQueryString } from './queryString';

export type EmploymentType = 'PERMANENT' | 'CONTRACT' | 'INTERN' | 'CONSULTANT' | 'FRANCHISE_STAFF';
export type EmployeeStatus = 'PRE_JOINING' | 'ACTIVE' | 'ON_NOTICE' | 'SEPARATED';
export type StatutoryIdType = 'PAN' | 'AADHAAR_REF' | 'UAN' | 'ESI' | 'PASSPORT';
export type EmployeeDocumentType =
  | 'OFFER_LETTER'
  | 'APPOINTMENT_LETTER'
  | 'ID_PROOF'
  | 'EDUCATION'
  | 'EXPERIENCE'
  | 'POLICY_ACK'
  | 'MEDICAL'
  | 'LEGAL'
  | 'OTHER';
export type ChangeRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type ChangeDecision = 'APPROVED' | 'REJECTED';

export interface EmployeeOut {
  readonly employee_id: string;
  readonly company_id: string;
  readonly employee_number: string;
  readonly user_id: string | null;
  readonly first_name: string;
  readonly last_name: string | null;
  readonly preferred_name: string | null;
  readonly gender: string | null;
  readonly work_email: string | null;
  readonly employment_type: string;
  readonly joining_date: string;
  readonly probation_end_date: string | null;
  readonly confirmation_date: string | null;
  readonly employee_status: string;
  readonly separation_date: string | null;
  readonly sensitivity_class: string;
  readonly branch_id: string | null;
  readonly department_id: string | null;
  readonly designation_id: string | null;
}

export interface EmployeeOptionOut {
  readonly employee_id: string;
  readonly employee_number: string;
  readonly display_name: string;
  readonly branch_id: string | null;
  readonly designation_id: string | null;
  readonly employee_status: string;
}

export interface EmployeeCreate {
  readonly company_id: string;
  readonly employee_number: string;
  readonly user_id?: string | null;
  readonly first_name: string;
  readonly last_name?: string | null;
  readonly preferred_name?: string | null;
  readonly date_of_birth?: string | null;
  readonly gender?: string | null;
  readonly work_email?: string | null;
  readonly employment_type?: EmploymentType;
  readonly joining_date: string;
  readonly probation_end_date?: string | null;
  readonly employee_status?: EmployeeStatus;
  readonly branch_id: string;
  readonly department_id?: string | null;
  readonly team_id?: string | null;
  readonly designation_id: string;
  readonly position_id?: string | null;
  readonly grade_id?: string | null;
}

export interface AssignmentOut {
  readonly assignment_id: string;
  readonly employee_id: string;
  readonly branch_id: string;
  readonly department_id: string | null;
  readonly team_id: string | null;
  readonly designation_id: string;
  readonly position_id: string | null;
  readonly grade_id: string | null;
  readonly is_primary: boolean;
  readonly valid_from: string;
  readonly valid_until: string | null;
}

export interface AssignmentCreate {
  readonly branch_id: string;
  readonly department_id?: string | null;
  readonly team_id?: string | null;
  readonly designation_id: string;
  readonly position_id?: string | null;
  readonly grade_id?: string | null;
  readonly is_primary?: boolean;
  readonly valid_from: string;
}

export interface StatutoryIdMaskedOut {
  readonly statutory_id_row: string;
  readonly employee_id: string;
  readonly id_type: string;
  readonly masked_value: string;
  readonly verified_at: string | null;
  readonly sensitivity_class: string;
}

export interface StatutoryIdUnmaskedOut {
  readonly statutory_id_row: string;
  readonly employee_id: string;
  readonly id_type: string;
  readonly value: string;
  readonly decision_id: string;
}

export interface BankAccountOut {
  readonly bank_account_row: string;
  readonly employee_id: string;
  readonly account_last4: string;
  readonly ifsc_code: string;
  readonly is_primary: boolean;
  readonly valid_from: string;
  readonly valid_until: string | null;
}

export interface BankAccountCreate {
  readonly account_token: string;
  readonly account_last4: string;
  readonly ifsc_code: string;
  readonly is_primary?: boolean;
  readonly valid_from: string;
}

export interface EmployeeDocumentOut {
  readonly employee_document_id: string;
  readonly employee_id: string;
  readonly document_id: string;
  readonly document_type: string;
  readonly sensitivity_class: string;
  readonly retention_until: string | null;
  readonly verified_at: string | null;
}

export interface EmployeeDocumentCreate {
  readonly document_id: string;
  readonly document_type: EmployeeDocumentType;
  readonly sensitivity_class?: SensitivityClass;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly retention_until?: string | null;
}

export interface ChangeRequestOut {
  readonly change_request_id: string;
  readonly employee_id: string;
  readonly change_type: string;
  readonly evidence_document_id: string | null;
  readonly request_status: string;
  readonly decided_by_user_id: string | null;
  readonly decision_reason: string | null;
  readonly created_at: string;
}

export interface CrmsFieldOfficerOut {
  readonly employee_id: string;
  readonly employee_number: string;
  readonly display_name: string;
  readonly employment_type: string;
  readonly branch_id: string;
  readonly available_today: boolean;
}

export interface WorkerLocationOut {
  readonly worker_location_id: string;
  readonly employee_id: string;
  readonly updated_by_user_id: string;
}

export const listEmployees = (params?: {
  search?: string;
  branch_id?: string;
  status?: EmployeeStatus;
  limit?: number;
  offset?: number;
}): Promise<EmployeeOut[]> =>
  get<EmployeeOut[]>(`/employees${toQueryString({ ...params, view: 'full' })}`);

export const listEmployeeOptions = (params?: {
  search?: string;
  branch_id?: string;
  status?: EmployeeStatus;
  limit?: number;
  offset?: number;
}): Promise<EmployeeOptionOut[]> =>
  get<EmployeeOptionOut[]>(`/employees${toQueryString({ ...params, view: 'options' })}`);

export const createEmployee = (payload: EmployeeCreate): Promise<EmployeeOut> =>
  post<EmployeeOut>('/employees', payload);

export const getEmployee = (employeeId: string): Promise<EmployeeOut> =>
  get<EmployeeOut>(`/employees/${employeeId}`);

export const listAssignments = (
  employeeId: string,
  params?: { limit?: number; offset?: number },
): Promise<AssignmentOut[]> =>
  get<AssignmentOut[]>(`/employees/${employeeId}/assignments${toQueryString(params)}`);

export const createAssignment = (employeeId: string, payload: AssignmentCreate): Promise<AssignmentOut> =>
  post<AssignmentOut>(`/employees/${employeeId}/assignments`, payload);

export const listStatutoryIds = (
  employeeId: string,
  params?: { id_type?: StatutoryIdType; limit?: number; offset?: number },
): Promise<StatutoryIdMaskedOut[]> =>
  get<StatutoryIdMaskedOut[]>(`/employees/${employeeId}/statutory-ids${toQueryString(params)}`);

export const upsertStatutoryId = (
  employeeId: string,
  payload: { id_type: StatutoryIdType; value: string },
): Promise<StatutoryIdMaskedOut> => put<StatutoryIdMaskedOut>(`/employees/${employeeId}/statutory-ids`, payload);

export const unmaskStatutoryId = (
  employeeId: string,
  idType: StatutoryIdType,
  payload: { purpose: string },
): Promise<StatutoryIdUnmaskedOut> =>
  post<StatutoryIdUnmaskedOut>(`/employees/${employeeId}/statutory-ids/${idType}/unmask`, payload);

export const listBankAccounts = (
  employeeId: string,
  params?: { limit?: number; offset?: number },
): Promise<BankAccountOut[]> =>
  get<BankAccountOut[]>(`/employees/${employeeId}/bank-accounts${toQueryString(params)}`);

export const addBankAccount = (employeeId: string, payload: BankAccountCreate): Promise<BankAccountOut> =>
  post<BankAccountOut>(`/employees/${employeeId}/bank-accounts`, payload);

export const registerEmployeeDocument = (
  employeeId: string,
  payload: EmployeeDocumentCreate,
): Promise<EmployeeDocumentOut> => post<EmployeeDocumentOut>(`/employees/${employeeId}/documents`, payload);

export const readEmployeeDocument = (
  employeeId: string,
  employeeDocumentId: string,
  purpose?: string,
): Promise<EmployeeDocumentOut> =>
  get<EmployeeDocumentOut>(
    `/employees/${employeeId}/documents/${employeeDocumentId}`,
    purpose?.trim() ? { 'X-Access-Purpose': purpose.trim() } : undefined,
  );

export const listChangeRequests = (params?: {
  status?: ChangeRequestStatus;
  employee_id?: string;
  limit?: number;
  offset?: number;
}): Promise<ChangeRequestOut[]> =>
  get<ChangeRequestOut[]>(`/employees/change-requests${toQueryString(params)}`);

export const decideChangeRequest = (
  changeRequestId: string,
  payload: { decision: ChangeDecision; decision_reason?: string },
): Promise<ChangeRequestOut> =>
  post<ChangeRequestOut>(`/employees/change-requests/${changeRequestId}/decide`, payload);

export const listFieldOfficers = (params?: { limit?: number; offset?: number }): Promise<CrmsFieldOfficerOut[]> =>
  get<CrmsFieldOfficerOut[]>(`/districts/field-officers${toQueryString(params)}`);

export const listFranchiseStaff = (
  franchiseId: string,
  params?: { limit?: number; offset?: number },
): Promise<CrmsFieldOfficerOut[]> =>
  get<CrmsFieldOfficerOut[]>(`/franchises/${franchiseId}/staff${toQueryString(params)}`);

export const upsertFieldOfficerLocation = (
  employeeId: string,
  payload: { latitude: number; longitude: number },
): Promise<WorkerLocationOut> => put<WorkerLocationOut>(`/districts/field-officers/${employeeId}/base-location`, payload);
