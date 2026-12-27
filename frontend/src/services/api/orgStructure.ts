import { get, patch, post } from '../api';
import type { BranchOut, CompanyOut, ReportingPattern } from './org';
import { toQueryString } from './queryString';

export type CompanyStatus = 'PLANNED' | 'ACTIVE' | 'INACTIVE';
export type SharedOfficeStatus = 'ACTIVE' | 'INACTIVE';

export interface CompanyUpdate {
  readonly legal_name?: string;
  readonly payroll_currency?: string;
  readonly company_status?: CompanyStatus;
}

export interface BranchUpdate {
  readonly branch_name?: string;
  readonly reporting_pattern?: ReportingPattern;
  readonly holiday_calendar_id?: string | null;
  readonly opened_on?: string | null;
  readonly branch_status?: 'PLANNED' | 'ACTIVE';
}

export interface CompanyStructureOut {
  readonly company: CompanyOut;
  readonly head_office: BranchOut | null;
  readonly branches: readonly BranchOut[];
  readonly has_head_office: boolean;
  readonly total_branches: number;
}

export interface SharedOfficeOut {
  readonly office_id: string;
  readonly organisation_id: string;
  readonly office_code: string;
  readonly office_name: string;
  readonly office_status: SharedOfficeStatus;
  readonly parent_office_id: string | null;
  readonly is_mapped_in_hrms: boolean;
  readonly mapped_branch_id: string | null;
}

export interface SharedOfficeCreate {
  readonly organisation_id: string;
  readonly office_code: string;
  readonly office_name: string;
  readonly parent_office_id?: string | null;
}

export const getCompany = (companyId: string): Promise<CompanyOut> =>
  get<CompanyOut>(`/org/companies/${companyId}`);

export const updateCompany = (companyId: string, payload: CompanyUpdate): Promise<CompanyOut> =>
  patch<CompanyOut>(`/org/companies/${companyId}`, payload);

export const getCompanyStructure = (companyId: string): Promise<CompanyStructureOut> =>
  get<CompanyStructureOut>(`/org/companies/${companyId}/structure`);

export const getBranch = (branchId: string): Promise<BranchOut> =>
  get<BranchOut>(`/org/branches/${branchId}`);

export const updateBranch = (branchId: string, payload: BranchUpdate): Promise<BranchOut> =>
  patch<BranchOut>(`/org/branches/${branchId}`, payload);

export const listSharedOffices = (activeOnly = true, companyId?: string): Promise<SharedOfficeOut[]> =>
  get<SharedOfficeOut[]>(
    `/org/shared-offices${toQueryString({ active_only: String(activeOnly), company_id: companyId })}`,
  );

export const requestSharedOffice = (payload: SharedOfficeCreate): Promise<SharedOfficeOut> =>
  post<SharedOfficeOut>('/org/shared-offices', payload);
