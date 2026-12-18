import { Schema } from 'mongoose';
export const { ObjectId } = Schema.Types;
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
export const dateOnly = { type: String, match: /^\d{4}-\d{2}-\d{2}$/ };
export const opts = { timestamps: true, versionKey: 'version', optimisticConcurrency: true } as const;
