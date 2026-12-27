import { get, post } from '../api';
import { toQueryString } from './queryString';

export type PunchKind = 'IN' | 'OUT';
export type PunchSource = 'WEB' | 'MOBILE' | 'DEVICE' | 'REGULARISED';
export type ExceptionType = 'ABSENT' | 'LATE' | 'EARLY_EXIT' | 'MISSING_PUNCH';
export type ExceptionReviewStatus = 'OPEN' | 'ACCEPTED' | 'REJECTED' | 'AUTO_CLOSED';
export type RequestDecision = 'APPROVED' | 'REJECTED';
export type RegularisationStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type LeaveRequestStatus = 'PENDING' | 'RECOMMENDED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type AccrualFrequency = 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
export type HalfDaySession = 'FIRST' | 'SECOND';
export type RecommendDecision = 'RECOMMENDED' | 'NOT_RECOMMENDED';

export interface ShiftCreate {
  readonly company_id: string;
  readonly shift_code: string;
  readonly start_time: string;
  readonly end_time: string;
  readonly grace_minutes?: number;
  readonly break_minutes?: number;
  readonly week_offs?: readonly string[];
}

export interface ShiftOut {
  readonly shift_id: string;
  readonly company_id: string;
  readonly shift_code: string;
  readonly start_time: string;
  readonly end_time: string;
  readonly grace_minutes: number;
  readonly break_minutes: number;
  readonly week_offs: readonly string[] | Readonly<Record<string, unknown>>;
}

export interface ShiftAssignmentCreate {
  readonly shift_id: string;
  readonly branch_id?: string | null;
  readonly team_id?: string | null;
  readonly employee_id?: string | null;
  readonly valid_from: string;
  readonly valid_until?: string | null;
}

export interface ShiftAssignmentOut {
  readonly shift_assignment_id: string;
  readonly shift_id: string;
  readonly branch_id: string | null;
  readonly team_id: string | null;
  readonly employee_id: string | null;
  readonly valid_from: string;
  readonly valid_until: string | null;
}

export interface HolidayCalendarOut {
  readonly holiday_calendar_id: string;
  readonly company_id: string;
  readonly calendar_name: string;
  readonly calendar_year: number;
}

export interface HolidayOut {
  readonly holiday_id: string;
  readonly holiday_calendar_id: string;
  readonly holiday_date: string;
  readonly holiday_name: string;
  readonly is_optional: boolean;
}

export interface AttendancePeriodOut {
  readonly attendance_period_id: string;
  readonly company_id: string;
  readonly period_start: string;
  readonly period_end: string;
  readonly locked_at: string | null;
  readonly locked_by_user_id: string | null;
}

export interface AttendancePunchRequest {
  readonly work_date: string;
  readonly punch_kind: PunchKind;
  readonly source?: 'WEB' | 'MOBILE';
  readonly latitude?: number | string | null;
  readonly longitude?: number | string | null;
  readonly geo_consent_enabled?: boolean;
}

export interface AttendanceRecordOut {
  readonly attendance_record_id: string;
  readonly employee_id: string;
  readonly work_date: string;
  readonly check_in_at: string | null;
  readonly check_out_at: string | null;
  readonly source: string;
  readonly check_in_lat: string | number | null;
  readonly check_in_lng: string | number | null;
  readonly day_status: string;
  readonly attendance_period_id: string;
}

export interface DevicePunchImportRequest {
  readonly branch_id: string;
  readonly document_id: string;
  readonly rows: readonly { readonly employee_number: string; readonly punched_at: string }[];
}

export interface DevicePunchImportOut {
  readonly import_id: string;
  readonly branch_id: string;
  readonly row_count: number;
  readonly matched_count: number;
  readonly import_status: string;
}

export interface AttendanceExceptionOut {
  readonly exception_id: string;
  readonly attendance_record_id: string;
  readonly exception_type: string;
  readonly branch_id: string;
  readonly department_id: string | null;
  readonly review_status: string;
  readonly reviewed_by_user_id: string | null;
  readonly review_note: string | null;
}

export interface RegularisationOut {
  readonly regularisation_id: string;
  readonly attendance_record_id: string;
  readonly requested_in_at: string | null;
  readonly requested_out_at: string | null;
  readonly reason: string;
  readonly request_status: string;
  readonly decided_by_user_id: string | null;
}

export interface LeaveTypeOut {
  readonly leave_type_id: string;
  readonly company_id: string;
  readonly leave_code: string;
  readonly leave_name: string;
  readonly is_paid: boolean;
  readonly allows_half_day: boolean;
  readonly requires_document_after_days: number | null;
}

export interface LeavePolicyOut {
  readonly leave_policy_id: string;
  readonly leave_type_id: string;
  readonly branch_id: string | null;
  readonly employment_type: string | null;
  readonly annual_entitlement: string | number;
  readonly accrual_frequency: string;
  readonly valid_from: string;
  readonly valid_until: string | null;
}

export interface LeaveBalanceOut {
  readonly employee_id: string;
  readonly leave_type_id: string;
  readonly balance_days: string | number;
}

export interface LeaveBalanceSummaryOut {
  readonly employee_id: string;
  readonly leave_type_id: string;
  readonly leave_code: string;
  readonly leave_name: string;
  readonly balance_days: string | number;
}

export interface LeaveRequestOut {
  readonly leave_request_id: string;
  readonly employee_id: string;
  readonly leave_type_id: string;
  readonly from_date: string;
  readonly to_date: string;
  readonly half_day_session: string | null;
  readonly days_requested: string | number;
  readonly reason: string | null;
  readonly is_loss_of_pay: boolean;
  readonly request_status: string;
}

export interface LeaveDocumentOut {
  readonly leave_document_id: string;
  readonly leave_request_id: string;
  readonly document_id: string;
  readonly sensitivity_class: string;
  readonly verified_by_user_id: string | null;
  readonly verified_at: string | null;
}

export const createShift = (payload: ShiftCreate): Promise<ShiftOut> =>
  post<ShiftOut>('/attendance/shifts', payload);

export const listShifts = (params?: { limit?: number; offset?: number }): Promise<ShiftOut[]> =>
  get<ShiftOut[]>(`/attendance/shifts${toQueryString(params)}`);

export const createShiftAssignment = (payload: ShiftAssignmentCreate): Promise<ShiftAssignmentOut> =>
  post<ShiftAssignmentOut>('/attendance/shift-assignments', payload);

export const listShiftAssignments = (params?: {
  branch_id?: string;
  employee_id?: string;
  limit?: number;
  offset?: number;
}): Promise<ShiftAssignmentOut[]> => get<ShiftAssignmentOut[]>(`/attendance/shift-assignments${toQueryString(params)}`);

export const createHolidayCalendar = (payload: {
  company_id: string;
  calendar_name: string;
  calendar_year: number;
}): Promise<{ holiday_calendar_id: string; calendar_name: string }> => post('/attendance/holiday-calendars', payload);

export const listHolidayCalendars = (params?: {
  year?: number;
  limit?: number;
  offset?: number;
}): Promise<HolidayCalendarOut[]> => get<HolidayCalendarOut[]>(`/attendance/holiday-calendars${toQueryString(params)}`);

export const listCalendarHolidays = (
  holidayCalendarId: string,
  params?: { limit?: number; offset?: number },
): Promise<HolidayOut[]> =>
  get<HolidayOut[]>(`/attendance/holiday-calendars/${holidayCalendarId}/holidays${toQueryString(params)}`);

export const addHoliday = (
  holidayCalendarId: string,
  payload: { holiday_date: string; holiday_name: string; is_optional?: boolean },
): Promise<{ holiday_id: string; holiday_date: string }> =>
  post(`/attendance/holiday-calendars/${holidayCalendarId}/holidays`, payload);

export const createAttendancePeriod = (payload: {
  company_id: string;
  period_start: string;
  period_end: string;
}): Promise<AttendancePeriodOut> => post<AttendancePeriodOut>('/attendance/periods', payload);

export const listAttendancePeriods = (params?: {
  locked?: boolean;
  limit?: number;
  offset?: number;
}): Promise<AttendancePeriodOut[]> => get<AttendancePeriodOut[]>(`/attendance/periods${toQueryString(params)}`);

export const lockAttendancePeriod = (attendancePeriodId: string): Promise<AttendancePeriodOut> =>
  post<AttendancePeriodOut>(`/attendance/periods/${attendancePeriodId}/lock`, {});

export const recordPunch = (payload: AttendancePunchRequest): Promise<AttendanceRecordOut> =>
  post<AttendanceRecordOut>('/attendance/punch', payload);

export const listAttendanceRecords = (params?: {
  employee_id?: string;
  from_date?: string;
  to_date?: string;
  limit?: number;
  offset?: number;
}): Promise<AttendanceRecordOut[]> => get<AttendanceRecordOut[]>(`/attendance/records${toQueryString(params)}`);

export const importDevicePunches = (payload: DevicePunchImportRequest): Promise<DevicePunchImportOut> =>
  post<DevicePunchImportOut>('/attendance/imports', payload);

export const createAttendanceException = (payload: {
  attendance_record_id: string;
  exception_type: ExceptionType;
}): Promise<AttendanceExceptionOut> => post<AttendanceExceptionOut>('/attendance/exceptions', payload);

export const listAttendanceExceptions = (params?: {
  branch_id?: string;
  review_status?: ExceptionReviewStatus;
  limit?: number;
  offset?: number;
}): Promise<AttendanceExceptionOut[]> => get<AttendanceExceptionOut[]>(`/attendance/exceptions${toQueryString(params)}`);

export const reviewAttendanceException = (
  exceptionId: string,
  payload: { review_status: 'ACCEPTED' | 'REJECTED'; review_note?: string | null },
): Promise<AttendanceExceptionOut> => post<AttendanceExceptionOut>(`/attendance/exceptions/${exceptionId}/review`, payload);

export const submitRegularisation = (payload: {
  attendance_record_id: string;
  requested_in_at?: string | null;
  requested_out_at?: string | null;
  reason: string;
}): Promise<RegularisationOut> => post<RegularisationOut>('/attendance/regularisations', payload);

export const listRegularisations = (params?: {
  employee_id?: string;
  request_status?: RegularisationStatus;
  limit?: number;
  offset?: number;
}): Promise<RegularisationOut[]> => get<RegularisationOut[]>(`/attendance/regularisations${toQueryString(params)}`);

export const decideRegularisation = (
  regularisationId: string,
  payload: { decision: RequestDecision; note?: string | null },
): Promise<RegularisationOut> => post<RegularisationOut>(`/attendance/regularisations/${regularisationId}/decide`, payload);

export const listLeaveTypes = (params?: { limit?: number; offset?: number }): Promise<LeaveTypeOut[]> =>
  get<LeaveTypeOut[]>(`/leave/types${toQueryString(params)}`);

export const createLeaveType = (payload: {
  company_id: string;
  leave_code: string;
  leave_name: string;
  is_paid?: boolean;
  allows_half_day?: boolean;
  requires_document_after_days?: number | null;
}): Promise<LeaveTypeOut> => post<LeaveTypeOut>('/leave/types', payload);

export const listLeavePolicies = (params?: {
  leave_type_id?: string;
  branch_id?: string;
  limit?: number;
  offset?: number;
}): Promise<LeavePolicyOut[]> => get<LeavePolicyOut[]>(`/leave/policies${toQueryString(params)}`);

export const createLeavePolicy = (payload: {
  leave_type_id: string;
  branch_id?: string | null;
  employment_type?: string | null;
  annual_entitlement: number | string;
  accrual_frequency?: AccrualFrequency;
  carry_forward_cap?: number | string | null;
  encashable?: boolean;
  min_notice_days?: number | null;
  valid_from: string;
  valid_until?: string | null;
}): Promise<LeavePolicyOut> => post<LeavePolicyOut>('/leave/policies', payload);

export const recordLeaveAccrual = (payload: {
  employee_id: string;
  leave_type_id: string;
  days: number | string;
  effective_date: string;
  reason?: string;
}): Promise<{ ledger_id: string; days: string }> => post('/leave/accruals', payload);

export const listLeaveBalances = (params?: { employee_id?: string }): Promise<LeaveBalanceSummaryOut[]> =>
  get<LeaveBalanceSummaryOut[]>(`/leave/balances${toQueryString(params)}`);

export const getMyLeaveBalance = (leaveTypeId: string): Promise<LeaveBalanceOut> =>
  get<LeaveBalanceOut>(`/leave/balances/${leaveTypeId}`);

export const listLeaveRequests = (params?: {
  employee_id?: string;
  request_status?: LeaveRequestStatus;
  limit?: number;
  offset?: number;
}): Promise<LeaveRequestOut[]> => get<LeaveRequestOut[]>(`/leave/requests${toQueryString(params)}`);

export const applyLeave = (payload: {
  leave_type_id: string;
  from_date: string;
  to_date: string;
  half_day_session?: HalfDaySession | null;
  reason: string;
  confirm_loss_of_pay?: boolean;
}): Promise<LeaveRequestOut> => post<LeaveRequestOut>('/leave/requests', payload);

export const recommendLeave = (
  leaveRequestId: string,
  payload: { decision: RecommendDecision; comment?: string | null },
): Promise<LeaveRequestOut> => post<LeaveRequestOut>(`/leave/requests/${leaveRequestId}/recommend`, payload);

export const decideLeave = (
  leaveRequestId: string,
  payload: { decision: RequestDecision; comment?: string | null },
): Promise<LeaveRequestOut> => post<LeaveRequestOut>(`/leave/requests/${leaveRequestId}/decide`, payload);

export const cancelLeave = (leaveRequestId: string): Promise<LeaveRequestOut> =>
  post<LeaveRequestOut>(`/leave/requests/${leaveRequestId}/cancel`, {});

export const attachLeaveDocument = (
  leaveRequestId: string,
  payload: {
    document_id: string;
    is_medical?: boolean;
    content_type?: 'application/pdf' | 'image/jpeg' | 'image/png';
    size_bytes: number;
  },
): Promise<LeaveDocumentOut> => post<LeaveDocumentOut>(`/leave/requests/${leaveRequestId}/documents`, payload);

export const readLeaveDocument = (leaveDocumentId: string, purpose?: string): Promise<LeaveDocumentOut> =>
  get<LeaveDocumentOut>(
    `/leave/documents/${leaveDocumentId}`,
    purpose?.trim() ? { 'X-Access-Purpose': purpose.trim() } : undefined,
  );
