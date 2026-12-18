export const ROLES = ['hr', 'manager', 'employee'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSION_MODULES = [
  'employees',
  'recruitment',
  'onboarding_offboarding',
  'attendance',
  'leave',
  'payroll',
  'tasks',
  'reports_analytics',
  'documents',
  'helpdesk',
  'hr_settings',
] as const;
export type PermissionModule = (typeof PERMISSION_MODULES)[number];

export const PERMISSION_ACTIONS = ['view', 'create', 'edit', 'delete', 'approve'] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];
export type ModulePermissions = Partial<Record<PermissionModule, Partial<Record<PermissionAction, boolean>>>>;

export const EMP_STATUS = ['Active', 'On Probation', 'Notice', 'Notice Period', 'Resigned', 'Inactive', 'Exited'] as const;
export const EMPLOYMENT_TYPES = ['Full-Time', 'Part-Time', 'Contract', 'Intern'] as const;
export const EMPLOYEE_DOC_CATEGORIES = ['Identity', 'Education', 'Experience', 'Offer Letter', 'Other'] as const;

export const ATT_MODES = ['Office', 'WFH', 'Client site'] as const;
export const ATT_STATUS = ['Present', 'Half-day', 'Absent'] as const;
export const GPS_VERIFICATION_STATUSES = ['Verified', 'Outside Radius', 'Flagged', 'Unavailable', 'Not Required'] as const;
export const GPS_REVIEW_STATUSES = ['None', 'Pending', 'Approved', 'Rejected'] as const;
export const LEAVE_TYPES = ['CL', 'SL', 'EL', 'LOP'] as const;

export const EXPENSE_STATUS = ['Submitted', 'Approved', 'Rejected', 'Paid', 'Cancelled'] as const;

export const STAGES = ['Applied', 'Screening', 'Interview', 'Offer', 'Hired', 'Rejected'] as const;
export const RESUME_DRAFT_STATUSES = ['processing', 'ready', 'failed', 'saved', 'archived'] as const;
export const INTERVIEW_MODES = ['Online', 'Offline', 'Telephone'] as const;
export const INTERVIEW_ROUNDS = ['HR', 'Technical', 'Manager', 'Final'] as const;
export const INTERVIEW_STATUSES = ['Scheduled', 'Rescheduled', 'Completed', 'Cancelled', 'No Show'] as const;
export const INTERVIEW_RECOMMENDATIONS = [
  'Recommended for Selection',
  'Recommended for Rejection',
  'On Hold',
  'Next Interview Round',
  'Reschedule',
  'Candidate Did Not Attend',
] as const;

export const CASE_TYPES = ['HR query', 'Payroll query', 'IT', 'Facilities', 'Grievance', 'POSH complaint'] as const;
export const ASSET_STATUS = ['In stock', 'Assigned', 'Under repair', 'Retired'] as const;
export const POLICY_CATEGORIES = ['HR Policy', 'POSH', 'IT & Security', 'Leave & Attendance', 'Form / Handbook'] as const;

export const NOTIFICATION_TYPES = [
  'task_assigned',
  'task_completed',
  'task_reminder',
  'onboarding_task',
  'leave_decision',
  'announcement',
  'hr_update',
  'work_progress',
  'work_issue',
  'exit_update',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const TASK_PRIORITIES = ['Low', 'Medium', 'High'] as const;
export const TASK_STATUSES = ['Open', 'In Progress', 'Completed'] as const;

export const WORK_REPORT_KINDS = ['progress', 'issue'] as const;
export const WORK_REPORT_STATUSES = ['Pending', 'In Progress', 'Resolved'] as const;
export const ISSUE_CATEGORIES = [
  'Work Issue',
  'Blocker / Delay',
  'Resource / Material',
  'Technical Support',
  'Assistance Needed',
] as const;
