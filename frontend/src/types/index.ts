/** Shared frontend domain types hydrated from FastAPI v1 contracts. */
export type Role = 'hr' | 'manager' | 'employee';

export type PermissionAction = 'view' | 'create' | 'edit' | 'delete' | 'approve';
export type PermissionModule =
  | 'employees'
  | 'recruitment'
  | 'onboarding_offboarding'
  | 'attendance'
  | 'leave'
  | 'payroll'
  | 'tasks'
  | 'reports_analytics'
  | 'documents'
  | 'helpdesk'
  | 'hr_settings';
export type ModulePermissions = Partial<Record<PermissionModule, Partial<Record<PermissionAction, boolean>>>>;

/** Normalized signed-in session context derived from GET /api/v1/auth/me. */
export type Me = {
  user: {
    id: string;
    email: string;
    role: Role;
    displayName: string;
    permissions: string[];
    modulePermissions?: ModulePermissions;
    isSuperAdmin?: boolean;
  };
  employee: null | { id: string; code: string; name: string; dept: string; designation: string; status: string };
  directReports: number;
  csrfToken: string;
  companyId?: string;
  roles?: string[];
  allowedClasses?: string[];
  explicitDenies?: string[];
  assignedBranchIds?: string[];
  mfaVerified?: boolean;
};

/** Lightweight employee entry from GET /api/v1/employees/options. */
export type EmployeeOption = { id: string; code: string; name: string; dept: string; role: string; managerId: string | null };

/** Paged list responses. */
export type ListResponse<T> = { items: T[] };
