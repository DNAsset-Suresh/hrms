import { get, patch, post } from '../api';
import { toQueryString } from './queryString';

export type SensitivityClass =
  | 'PUBLIC_DIRECTORY'
  | 'INTERNAL'
  | 'CONFIDENTIAL'
  | 'RESTRICTED_PAYROLL'
  | 'RESTRICTED_MEDICAL'
  | 'RESTRICTED_LEGAL'
  | 'BOARD';
export type ScopeType =
  | 'COMPANY'
  | 'BRANCH'
  | 'DEPARTMENT_SUBTREE'
  | 'TEAM'
  | 'CONSOLIDATED'
  | 'TECHNOLOGY'
  | 'SELF'
  | 'CONFIG_ONLY';
export type PdpChannel = 'API' | 'AI' | 'MCP' | 'TEST';
export type RoleMappingUnitType = 'HEAD_OFFICE' | 'BRANCH' | 'ANY';
export type RecertificationFilterDecision = 'PENDING' | 'KEEP' | 'REVOKE';
export type FranchiseStatus = 'ACTIVE' | 'SUSPENDED' | 'ENDED';
export type AgreementStatus = 'DRAFT' | 'ACTIVE' | 'ENDED';

export interface SensitivityClassOut {
  readonly class_code: SensitivityClass;
  readonly requires_purpose: boolean;
  readonly requires_mfa_step_up: boolean;
}

export interface RolePolicySummaryOut {
  readonly role_code: string;
  readonly scope: string;
  readonly permissions: readonly string[];
  readonly allowed_classes: readonly SensitivityClass[];
  readonly denied_classes: readonly SensitivityClass[];
}

export interface PolicyTestRequest {
  readonly subject_user_id: string;
  readonly company_id: string;
  readonly roles: readonly string[];
  readonly action: string;
  readonly resource_type: string;
  readonly sensitivity_class?: SensitivityClass;
  readonly mfa_verified?: boolean;
  readonly purpose?: string;
  readonly channel?: PdpChannel;
  readonly domain?: string;
  readonly assigned_branch_ids?: readonly string[];
  readonly department_subtree_ids?: readonly string[];
  readonly resource_branch_id?: string | null;
}

export interface PolicyTestResponse {
  readonly decision_id: string;
  readonly decision: 'ALLOW' | 'DENY';
  readonly reason_code: string;
  readonly detail: string;
  readonly matched_roles: readonly string[];
  readonly decided_at: string;
}

export interface RoleMappingOut {
  readonly role_mapping_id: string;
  readonly designation_id: string;
  readonly designation_code: string;
  readonly unit_type: string;
  readonly shared_role_id: string;
  readonly role_code: string | null;
  readonly scope_code: string;
  readonly allowed_classes: readonly string[];
  readonly denied_classes: readonly string[];
  readonly version_no: number;
  readonly mapping_status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CLOSED';
  readonly proposed_by_user_id: string;
  readonly approved_by_user_id: string | null;
  readonly is_approved: boolean;
  readonly created_by_user_id: string | null;
  readonly valid_from: string | null;
  readonly valid_until: string | null;
}

export interface RoleMappingCreate {
  readonly designation_id: string;
  readonly unit_type?: RoleMappingUnitType;
  readonly shared_role_id: string;
  readonly scope_code: ScopeType;
  readonly allowed_classes: readonly SensitivityClass[];
  readonly denied_classes?: readonly SensitivityClass[];
  readonly valid_from?: string | null;
}

export interface AccessRoleOut {
  readonly shared_role_id: string;
  readonly role_code: string;
}

export interface RecertificationOut {
  readonly recertification_id: string;
  readonly campaign_code: string;
  readonly subject_employee_id: string;
  readonly shared_role_id: string;
  readonly reviewer_user_id: string;
  readonly decision: string;
  readonly decided_at: string | null;
  readonly provisioning_request_id: string | null;
  readonly created_at: string;
}

export interface RecertificationCreate {
  readonly campaign_code: string;
  readonly subject_employee_id: string;
  readonly shared_role_id: string;
  readonly reviewer_user_id: string;
}

export interface RecertificationDecisionResponse {
  readonly recertification_id: string;
  readonly decision: 'KEEP' | 'REVOKE';
  readonly decided_at: string;
  readonly provisioning_request_id: string | null;
}

export interface PolicyDecisionOut {
  readonly decision_id: string;
  readonly subject_user_id: string;
  readonly action: string;
  readonly resource_type: string;
  readonly resource_id: string | null;
  readonly resource_branch_id: string | null;
  readonly sensitivity_class: string | null;
  readonly channel: string;
  readonly decision: string;
  readonly reason_code: string;
  readonly purpose: string | null;
  readonly decided_at: string;
  readonly correlation_id: string;
}

export interface RestrictedAccessLogOut {
  readonly access_log_id: string;
  readonly decision_id: string;
  readonly user_id: string;
  readonly employee_id: string;
  readonly record_type: string;
  readonly record_id: string;
  readonly purpose: string;
  readonly accessed_at: string;
}

export interface PersonaCatalogueOut {
  readonly persona_id: string;
  readonly system_code: string;
  readonly persona_code: string;
  readonly role_ids: readonly string[];
  readonly grantable_by: readonly string[];
  readonly scope_type: string;
}

export interface AccessGrantOut {
  readonly grant_id: string;
  readonly employee_id: string | null;
  readonly board_member_id: string | null;
  readonly persona_id: string;
  readonly scope_office_id: string | null;
  readonly granted_by_user_id: string;
  readonly reason: string;
  readonly valid_from: string;
  readonly revoked_at: string | null;
}

export interface PersonaGrantCreate {
  readonly employee_id?: string | null;
  readonly board_member_id?: string | null;
  readonly persona_id: string;
  readonly scope_office_id?: string | null;
  readonly reason: string;
  readonly caller_department_code?: string | null;
}

export interface CrmsDistrictOfficeOut {
  readonly district_code: string;
  readonly branch_id: string;
  readonly office_id: string;
  readonly branch_code: string;
  readonly branch_name: string;
  readonly branch_manager_position_id: string | null;
}

export interface FranchiseAgreementOut {
  readonly franchise_agreement_id: string;
  readonly franchise_id: string;
  readonly agreement_document_id: string;
  readonly valid_from: string;
  readonly valid_to: string | null;
  readonly status: string;
}

export interface FranchiseTerritoryOut {
  readonly franchise_territory_id: string;
  readonly franchise_agreement_id: string;
  readonly district_code: string;
  readonly is_exclusive: boolean;
}

export interface FranchiseDetailOut {
  readonly franchise_id: string;
  readonly organisation_id: string;
  readonly franchise_name: string;
  readonly status: string;
  readonly agreements: readonly FranchiseAgreementOut[];
  readonly territories: readonly FranchiseTerritoryOut[];
}

export const listSensitivityClasses = (): Promise<SensitivityClassOut[]> =>
  get<SensitivityClassOut[]>('/governance/sensitivity-classes');

export const listRolePolicies = (): Promise<RolePolicySummaryOut[]> =>
  get<RolePolicySummaryOut[]>('/governance/roles');

export const runPolicyTest = (payload: PolicyTestRequest): Promise<PolicyTestResponse> =>
  post<PolicyTestResponse>('/governance/policy-test', payload);

export const listRoleMappings = (params?: {
  designation_id?: string;
  active_only?: boolean;
  limit?: number;
  offset?: number;
}): Promise<RoleMappingOut[]> => get<RoleMappingOut[]>(`/governance/role-mappings${toQueryString(params)}`);

export const createRoleMapping = (payload: RoleMappingCreate): Promise<RoleMappingOut> =>
  post<RoleMappingOut>('/governance/role-mappings', payload);

export const approveRoleMapping = (roleMappingId: string): Promise<RoleMappingOut> =>
  post<RoleMappingOut>(`/governance/role-mappings/${roleMappingId}/approve`);

export const rejectRoleMapping = (roleMappingId: string): Promise<RoleMappingOut> =>
  post<RoleMappingOut>(`/governance/role-mappings/${roleMappingId}/reject`);

export const listRecertifications = (params?: {
  campaign_code?: string;
  decision?: RecertificationFilterDecision;
  limit?: number;
  offset?: number;
}): Promise<RecertificationOut[]> =>
  get<RecertificationOut[]>(`/governance/recertifications${toQueryString(params)}`);

export const createRecertification = (payload: RecertificationCreate): Promise<RecertificationOut> =>
  post<RecertificationOut>('/governance/recertifications', payload);

export const decideRecertification = (
  recertificationId: string,
  payload: { decision: 'KEEP' | 'REVOKE'; reason?: string },
): Promise<RecertificationDecisionResponse> =>
  post<RecertificationDecisionResponse>(`/governance/recertifications/${recertificationId}/decide`, payload);

export const listPolicyDecisions = (params?: {
  channel?: PdpChannel;
  decision?: 'ALLOW' | 'DENY';
  limit?: number;
  offset?: number;
}): Promise<PolicyDecisionOut[]> =>
  get<PolicyDecisionOut[]>(`/governance/policy-decisions${toQueryString(params)}`);

export const listRestrictedAccessLogs = (params?: {
  employee_id?: string;
  record_type?: string;
  limit?: number;
  offset?: number;
}): Promise<RestrictedAccessLogOut[]> =>
  get<RestrictedAccessLogOut[]>(`/governance/restricted-access-logs${toQueryString(params)}`);

export const listCrmsPersonas = (params?: { limit?: number; offset?: number }): Promise<PersonaCatalogueOut[]> =>
  get<PersonaCatalogueOut[]>(`/crms-access/personas${toQueryString(params)}`);

export const listCrmsAccessGrants = (params?: {
  employee_id?: string;
  active_only?: boolean;
  limit?: number;
  offset?: number;
}): Promise<AccessGrantOut[]> => get<AccessGrantOut[]>(`/crms-access/grants${toQueryString(params)}`);

export const grantCrmsPersona = (payload: PersonaGrantCreate): Promise<AccessGrantOut> =>
  post<AccessGrantOut>('/crms-access/grants', payload);

export const revokeCrmsPersona = (grantId: string, payload: { reason: string }): Promise<AccessGrantOut> =>
  post<AccessGrantOut>(`/crms-access/grants/${grantId}/revoke`, payload);

export const listCrmsDistrictOffices = (params?: {
  limit?: number;
  offset?: number;
}): Promise<CrmsDistrictOfficeOut[]> => get<CrmsDistrictOfficeOut[]>(`/districts/offices${toQueryString(params)}`);

export const mapBranchDistrict = (payload: {
  branch_id: string;
  district_code: string;
  is_active?: boolean;
}): Promise<{ branch_district_id: string; branch_id: string; district_code: string; is_active: boolean }> =>
  post('/districts/mappings', payload);

export const assignDistrictManager = (
  branchId: string,
  payload: { branch_manager_position_id: string },
): Promise<{ branch_id: string; branch_manager_position_id: string }> =>
  post(`/districts/branches/${branchId}/manager`, payload);

export const listFranchises = (params?: { limit?: number; offset?: number }): Promise<FranchiseDetailOut[]> =>
  get<FranchiseDetailOut[]>(`/franchises${toQueryString(params)}`);

export const createFranchise = (payload: {
  organisation_id: string;
  franchise_name: string;
  status?: FranchiseStatus;
}): Promise<{ franchise_id: string; organisation_id: string; franchise_name: string; status: string }> =>
  post('/franchises', payload);

export const updateFranchiseStatus = (
  franchiseId: string,
  payload: { status: FranchiseStatus },
): Promise<{ franchise_id: string; status: string }> => patch(`/franchises/${franchiseId}/status`, payload);

export const createFranchiseAgreement = (payload: {
  franchise_id: string;
  agreement_document_id?: string | null;
  valid_from: string;
  valid_to?: string | null;
  status?: AgreementStatus;
}): Promise<FranchiseAgreementOut> => post('/franchises/agreements', payload);

export const activateFranchiseAgreement = (
  agreementId: string,
  payload?: { agreement_document_id?: string | null },
): Promise<FranchiseAgreementOut> => post(`/franchises/agreements/${agreementId}/activate`, payload ?? {});

export const endFranchiseAgreement = (agreementId: string): Promise<FranchiseAgreementOut> =>
  post(`/franchises/agreements/${agreementId}/end`, {});

export const addFranchiseTerritory = (payload: {
  franchise_agreement_id: string;
  district_code: string;
  is_exclusive?: boolean;
}): Promise<FranchiseTerritoryOut> => post('/franchises/territories', payload);
