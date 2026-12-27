import { download, get, post, patch } from '../api';
import { toQueryString } from './queryString';

export type ReportingPattern = 'HEAD_OFFICE' | 'LARGE_BRANCH' | 'SMALL_BRANCH';
export type BranchStatus = 'PLANNED' | 'ACTIVE' | 'CLOSED';
export type RoleCategory =
  | 'GOVERNANCE'
  | 'EXECUTIVE'
  | 'CORPORATE_ADMIN'
  | 'DEPARTMENT_HIERARCHY'
  | 'BRANCH_LEADERSHIP'
  | 'BRANCH_FUNCTIONAL'
  | 'BRANCH_WORKFORCE';
export type PositionStatus = 'VACANT' | 'FILLED' | 'FROZEN' | 'CLOSED';
export type LineType = 'SOLID' | 'DOTTED';
export type DottedPurposeCode = 'FINANCE_POLICY' | 'LEGAL_POLICY' | 'INSPECTION_STANDARDS' | 'OTHER';
export type BoardRole = 'CHAIRPERSON' | 'DIRECTOR' | 'INDEPENDENT_DIRECTOR';
export type MeetingType = 'BOARD' | 'COMMITTEE' | 'AGM' | 'EGM';
export type MeetingStatus = 'SCHEDULED' | 'HELD' | 'MINUTES_APPROVED';
export type OrgChartExportFormat = 'json' | 'csv' | 'svg';

export interface CompanyOut {
  readonly company_id: string;
  readonly organisation_id: string;
  readonly company_code: string;
  readonly legal_name: string;
  readonly payroll_currency: string;
  readonly company_status: string;
}

export interface CompanyHeadOfficeCreate {
  readonly office_id: string;
  readonly branch_code: string;
  readonly branch_name: string;
  readonly opened_on?: string | null;
  readonly holiday_calendar_id?: string | null;
}

export interface CompanyCreate {
  readonly organisation_id: string;
  readonly company_code: string;
  readonly legal_name: string;
  readonly payroll_currency?: string;
  readonly head_office?: CompanyHeadOfficeCreate | null;
}

export interface BranchOut {
  readonly branch_id: string;
  readonly company_id: string;
  readonly office_id: string;
  readonly branch_code: string;
  readonly branch_name: string;
  readonly is_head_office: boolean;
  readonly reporting_pattern: string;
  readonly holiday_calendar_id?: string | null;
  readonly branch_manager_position_id: string | null;
  readonly opened_on: string | null;
  readonly closed_on: string | null;
  readonly branch_status: string;
}

export interface BranchCreate {
  readonly company_id: string;
  readonly office_id: string;
  readonly branch_code: string;
  readonly branch_name: string;
  readonly is_head_office?: boolean;
  readonly reporting_pattern?: ReportingPattern;
  readonly holiday_calendar_id?: string | null;
  readonly opened_on?: string | null;
  readonly branch_status?: 'PLANNED' | 'ACTIVE';
}

export interface DepartmentOut {
  readonly department_id: string;
  readonly company_id: string;
  readonly branch_id: string;
  readonly parent_department_id: string | null;
  readonly department_code: string;
  readonly department_name: string;
  readonly head_position_id: string | null;
  readonly valid_from: string;
  readonly valid_until: string | null;
}

export interface DepartmentCreate {
  readonly company_id: string;
  readonly branch_id: string;
  readonly parent_department_id?: string | null;
  readonly department_code: string;
  readonly department_name: string;
  readonly valid_from: string;
}

export interface TeamOut {
  readonly team_id: string;
  readonly department_id: string;
  readonly team_name: string;
  readonly lead_position_id: string | null;
  readonly is_active: boolean;
}

export interface TeamCreate {
  readonly department_id: string;
  readonly team_name: string;
  readonly lead_position_id?: string | null;
}

export interface DesignationOut {
  readonly designation_id: string;
  readonly company_id: string;
  readonly designation_code: string;
  readonly title: string;
  readonly title_ta: string | null;
  readonly role_category: string;
  readonly default_grade_id: string | null;
  readonly is_active: boolean;
}

export interface DesignationCreate {
  readonly company_id: string;
  readonly designation_code: string;
  readonly title: string;
  readonly title_ta?: string | null;
  readonly role_category: RoleCategory;
  readonly default_grade_id?: string | null;
}

export interface DesignationUpdate {
  readonly title?: string;
  readonly title_ta?: string | null;
  readonly role_category?: RoleCategory;
}

export const updateDesignation = (id: string, payload: DesignationUpdate): Promise<DesignationOut> =>
  patch<DesignationOut>(`/org/designations/${id}`, payload);

export const closeDesignation = (id: string): Promise<DesignationOut> =>
  post<DesignationOut>(`/org/designations/${id}/close`);

export interface GradeOut {
  readonly grade_id: string;
  readonly company_id: string;
  readonly grade_code: string;
  readonly band_min: string | number | null;
  readonly band_max: string | number | null;
  readonly currency_code: string;
}

export interface GradeCreate {
  readonly company_id: string;
  readonly grade_code: string;
  readonly band_min?: number | null;
  readonly band_max?: number | null;
  readonly currency_code?: string;
}

export interface PositionOut {
  readonly position_id: string;
  readonly company_id: string;
  readonly position_code: string;
  readonly designation_id: string;
  readonly branch_id: string;
  readonly department_id: string | null;
  readonly team_id: string | null;
  readonly grade_id: string | null;
  readonly reports_to_position_id: string | null;
  readonly position_status: string;
  readonly valid_from: string;
  readonly valid_until: string | null;
  /** Vacant, but promised to someone who has not started. */
  readonly reserved?: boolean;
}

export interface PositionCreate {
  readonly company_id: string;
  readonly position_code: string;
  readonly designation_id: string;
  readonly branch_id: string;
  readonly department_id?: string | null;
  readonly team_id?: string | null;
  readonly grade_id?: string | null;
  readonly reports_to_position_id?: string | null;
  readonly position_status?: PositionStatus;
  readonly valid_from: string;
}

export interface ReportingLineOut {
  readonly reporting_line_id: string;
  readonly employee_id: string;
  readonly manager_employee_id: string;
  readonly line_type: string;
  readonly purpose_code: string | null;
  readonly valid_from: string;
  readonly valid_until: string | null;
}

export interface ReportingLineCreate {
  readonly employee_id: string;
  readonly manager_employee_id: string;
  readonly line_type: LineType;
  readonly purpose_code?: DottedPurposeCode | null;
  readonly valid_from: string;
  readonly replace_existing_solid?: boolean;
}

export interface OrgChartNode {
  readonly employee_id: string;
  readonly employee_number: string;
  readonly display_name: string;
  readonly designation_title: string;
  readonly branch_id: string;
  readonly branch_name: string;
  readonly department_name: string | null;
}

export interface OrgChartEdge {
  readonly employee_id: string;
  readonly manager_employee_id: string;
  readonly line_type: LineType;
  readonly purpose_code: string | null;
}

export interface OrgChartResponse {
  readonly nodes: readonly OrgChartNode[];
  readonly edges: readonly OrgChartEdge[];
}

export interface BoardMemberOut {
  readonly board_member_id: string;
  readonly company_id: string;
  readonly user_id: string;
  readonly employee_id: string | null;
  readonly board_role: string;
  readonly committees: readonly string[] | Readonly<Record<string, unknown>> | null;
  readonly term_start: string;
  readonly term_end: string | null;
}

export interface BoardMemberCreate {
  readonly company_id: string;
  readonly user_id: string;
  readonly employee_id?: string | null;
  readonly board_role: BoardRole;
  readonly committees?: readonly string[] | null;
  readonly term_start: string;
  readonly term_end?: string | null;
}

export interface BoardMeetingOut {
  readonly board_meeting_id: string;
  readonly company_id: string;
  readonly meeting_date: string;
  readonly meeting_type: string;
  readonly minutes_document_id: string | null;
  readonly meeting_status: string;
}

export interface BoardMeetingCreate {
  readonly company_id: string;
  readonly meeting_date: string;
  readonly meeting_type: MeetingType;
  readonly minutes_document_id?: string | null;
  readonly meeting_status?: MeetingStatus;
}

export interface BoardDocumentOut {
  readonly board_document_id: string;
  readonly board_meeting_id: string | null;
  readonly document_id: string;
  readonly title: string;
  readonly sensitivity_class: string;
  readonly published_at: string | null;
}

export interface BoardDocumentCreate {
  readonly board_meeting_id?: string | null;
  readonly document_id: string;
  readonly title: string;
  readonly published_at?: string | null;
}

export const listCompanies = (params?: { limit?: number; offset?: number }): Promise<CompanyOut[]> =>
  get<CompanyOut[]>(`/org/companies${toQueryString(params)}`);

export const createCompany = (payload: CompanyCreate): Promise<CompanyOut> =>
  post<CompanyOut>('/org/companies', payload);

export const listBranches = (params?: {
  company_id?: string;
  limit?: number;
  offset?: number;
}): Promise<BranchOut[]> => get<BranchOut[]>(`/org/branches${toQueryString(params)}`);

export const createBranch = (payload: BranchCreate): Promise<BranchOut> =>
  post<BranchOut>('/org/branches', payload);

export const closeBranch = (branchId: string, payload: { closed_on: string }): Promise<BranchOut> =>
  post<BranchOut>(`/org/branches/${branchId}/close`, payload);

export const listDepartments = (params?: {
  branch_id?: string;
  limit?: number;
  offset?: number;
}): Promise<DepartmentOut[]> => get<DepartmentOut[]>(`/org/departments${toQueryString(params)}`);

export const createDepartment = (payload: DepartmentCreate): Promise<DepartmentOut> =>
  post<DepartmentOut>('/org/departments', payload);

export const listTeams = (params?: {
  department_id?: string;
  limit?: number;
  offset?: number;
}): Promise<TeamOut[]> => get<TeamOut[]>(`/org/teams${toQueryString(params)}`);

export const createTeam = (payload: TeamCreate): Promise<TeamOut> =>
  post<TeamOut>('/org/teams', payload);

export const listDesignations = (params?: {
  company_id?: string;
  limit?: number;
  offset?: number;
}): Promise<DesignationOut[]> => get<DesignationOut[]>(`/org/designations${toQueryString(params)}`);

export const createDesignation = (payload: DesignationCreate): Promise<DesignationOut> =>
  post<DesignationOut>('/org/designations', payload);

export const listGrades = (params?: {
  company_id?: string;
  limit?: number;
  offset?: number;
}): Promise<GradeOut[]> => get<GradeOut[]>(`/org/grades${toQueryString(params)}`);

export const createGrade = (payload: GradeCreate): Promise<GradeOut> =>
  post<GradeOut>('/org/grades', payload);

export const listPositions = (params?: {
  branch_id?: string;
  department_id?: string;
  position_status?: PositionStatus;
  limit?: number;
  offset?: number;
}): Promise<PositionOut[]> => get<PositionOut[]>(`/org/positions${toQueryString(params)}`);

export const createPosition = (payload: PositionCreate): Promise<PositionOut> =>
  post<PositionOut>('/org/positions', payload);

export const createReportingLine = (payload: ReportingLineCreate): Promise<ReportingLineOut> =>
  post<ReportingLineOut>('/org/reporting-lines', payload);

export const closeReportingLine = (
  reportingLineId: string,
  payload: { valid_until: string; replacement_manager_employee_id?: string | null },
): Promise<ReportingLineOut> => post<ReportingLineOut>(`/org/reporting-lines/${reportingLineId}/close`, payload);

export const fetchOrgChart = (): Promise<OrgChartResponse> => get<OrgChartResponse>('/org/chart');

export const exportOrgChart = (format: OrgChartExportFormat = 'json'): Promise<void> =>
  download(`/org/chart/export${toQueryString({ format })}`, `org-chart.${format}`);

export const listBoardMembers = (params?: { limit?: number; offset?: number }): Promise<BoardMemberOut[]> =>
  get<BoardMemberOut[]>(`/board/members${toQueryString(params)}`);

export const createBoardMember = (payload: BoardMemberCreate): Promise<BoardMemberOut> =>
  post<BoardMemberOut>('/board/members', payload);

export const listBoardMeetings = (params?: { limit?: number; offset?: number }): Promise<BoardMeetingOut[]> =>
  get<BoardMeetingOut[]>(`/board/meetings${toQueryString(params)}`);

export const createBoardMeeting = (payload: BoardMeetingCreate): Promise<BoardMeetingOut> =>
  post<BoardMeetingOut>('/board/meetings', payload);

export const listBoardDocuments = (params?: { limit?: number; offset?: number }): Promise<BoardDocumentOut[]> =>
  get<BoardDocumentOut[]>(`/board/documents${toQueryString(params)}`);

export const publishBoardDocument = (payload: BoardDocumentCreate): Promise<BoardDocumentOut> =>
  post<BoardDocumentOut>('/board/documents', payload);
