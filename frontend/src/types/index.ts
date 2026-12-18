/** Shared frontend types. API payloads are typed loosely (any) at call sites; these are the stable shapes. */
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

/** The signed-in user, from GET /api/v1/auth/me. */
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
};

/** Lightweight employee entry from GET /api/v1/employees/options. */
export type EmployeeOption = { id: string; code: string; name: string; dept: string; role: string; managerId: string | null };

/** Paged list responses. */
export type ListResponse<T> = { items: T[] };
