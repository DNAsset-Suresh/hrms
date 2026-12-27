/** FastAPI v1 authentication and shared-document bridge contracts. */

export type FilePurpose =
  | 'receipt'
  | 'resume'
  | 'document'
  | 'case'
  | 'logo'
  | 'work_report'
  | 'exit'
  | 'medical'
  | 'board';

export interface AuthEmployeeSummaryOut {
  readonly employee_id: string;
  readonly employee_number: string;
  readonly full_name: string;
  readonly department_name: string | null;
  readonly designation_title: string | null;
  readonly employee_status: string;
  readonly branch_id: string | null;
}

export interface AuthMeOut {
  readonly user_id: string;
  readonly company_id: string;
  readonly employee_id: string | null;
  readonly display_name: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly allowed_classes: readonly string[];
  readonly explicit_denies: readonly string[];
  readonly assigned_branch_ids: readonly string[];
  readonly department_subtree_ids: readonly string[];
  readonly team_ids: readonly string[];
  readonly is_active: boolean;
  readonly mfa_verified: boolean;
  readonly direct_reports: number;
  readonly csrf_token: string;
  readonly employee: AuthEmployeeSummaryOut | null;
}

export interface DevPersonaOption {
  readonly user_id: string;
  readonly company_id: string;
  readonly employee_id: string | null;
  readonly employee_number: string | null;
  readonly display_name: string;
  readonly designation_title: string | null;
  readonly roles: readonly string[];
  readonly assigned_branch_ids: readonly string[];
}

export interface DevSessionCreateRequest {
  readonly user_id: string;
  readonly company_id?: string | null;
  readonly roles: readonly string[];
  readonly mfa_verified?: boolean;
}

export interface LogoutOut {
  readonly logged_out: boolean;
}
