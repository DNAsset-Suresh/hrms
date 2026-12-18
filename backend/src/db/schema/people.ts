import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { workLocations } from './time.js';

export const bytea = customType<{ data: Buffer; notNull: false; default: false }>({
  dataType() {
    return 'bytea';
  },
});

export const employees = pgTable(
  'employees',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    personalEmail: text('personal_email').notNull().default(''),
    phone: text('phone').notNull().default(''),
    gender: text('gender').notNull().default(''),
    dob: date('dob', { mode: 'string' }),
    doj: date('doj', { mode: 'string' }).notNull(),
    dept: text('dept').notNull(),
    designation: text('designation').notNull(),
    employmentType: text('employment_type').notNull().default('Full-Time'),
    managerId: uuid('manager_id').references((): AnyPgColumn => employees.id, { onDelete: 'set null' }),
    role: text('role').notNull().default('employee'),
    state: text('state').notNull().default('Karnataka'),
    workLocationId: uuid('work_location_id').references((): AnyPgColumn => workLocations.id, { onDelete: 'set null' }),
    profilePhoto: text('profile_photo').notNull().default(''),
    emergencyContactName: text('emergency_contact_name').notNull().default(''),
    emergencyContactRelation: text('emergency_contact_relation').notNull().default(''),
    emergencyContactPhone: text('emergency_contact_phone').notNull().default(''),
    taxRegime: text('tax_regime').notNull().default('New'),
    taxDeclaredDeductionsPaise: bigint('tax_declared_deductions_paise', { mode: 'number' }).notNull().default(0),
    taxNotes: text('tax_notes').notNull().default(''),
    ctcPaise: bigint('ctc_paise', { mode: 'number' }).notNull(),
    pan: text('pan'),
    uan: text('uan'),
    esic: text('esic'),
    bankAccount: text('bank_account'),
    ifsc: text('ifsc'),
    address: text('address').notNull().default(''),
    status: text('status').notNull().default('Active'),
    probationMonths: integer('probation_months').notNull().default(6),
    probationEndDate: date('probation_end_date', { mode: 'string' }),
    confirmationDate: date('confirmation_date', { mode: 'string' }),
    lwd: date('lwd', { mode: 'string' }),
    exitedAt: timestamp('exited_at', { withTimezone: true }),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    deactivationReason: text('deactivation_reason').notNull().default(''),
    leaveLock: integer('leave_lock').notNull().default(0),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_employees_code').on(t.code),
    uniqueIndex('ux_employees_email').on(t.email),
    uniqueIndex('ux_employees_pan').on(t.pan).where(sql`${t.pan} IS NOT NULL AND ${t.pan} <> ''`),
    uniqueIndex('ux_employees_uan').on(t.uan).where(sql`${t.uan} IS NOT NULL AND ${t.uan} <> ''`),
    index('idx_employees_manager_status').on(t.managerId, t.status),
    index('idx_employees_dept_status').on(t.dept, t.status),
    index('idx_employees_work_location_id').on(t.workLocationId),
  ],
);

export const employeeProfileChangeRequests = pgTable(
  'employee_profile_change_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    field: text('field').notNull(),
    label: text('label').notNull(),
    currentValue: text('current_value').notNull().default(''),
    requestedValue: text('requested_value').notNull(),
    reason: text('reason').notNull().default(''),
    status: text('status').notNull().default('Pending'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: text('decided_by').notNull().default(''),
    decisionNote: text('decision_note').notNull().default(''),
  },
  (t) => [index('idx_emp_change_req_emp_status').on(t.employeeId, t.status)],
);

export const workforcePlans = pgTable(
  'workforce_plans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    dept: text('dept').notNull(),
    headcount: integer('headcount').notNull(),
    budgetPaise: bigint('budget_paise', { mode: 'number' }).notNull(),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_workforce_plans_dept').on(t.dept)],
);

export const salaryRevisions = pgTable(
  'salary_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    previousCtcPaise: bigint('previous_ctc_paise', { mode: 'number' }).notNull(),
    ctcPaise: bigint('ctc_paise', { mode: 'number' }).notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    reason: text('reason').notNull(),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_salary_revisions_emp_date').on(t.employeeId, t.effectiveFrom)],
);

export const benefitPlans = pgTable(
  'benefit_plans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('Insurance'),
    description: text('description'),
    employerCostPaise: bigint('employer_cost_paise', { mode: 'number' }).notNull().default(0),
    auto: boolean('auto').notNull().default(false),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_benefit_plans_name').on(t.name)],
);

export const benefitEnrollments = pgTable(
  'benefit_enrollments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => benefitPlans.id, { onDelete: 'cascade' }),
    since: date('since', { mode: 'string' }),
    status: text('status').notNull().default('Enrolled'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_benefit_enrollments_emp_plan').on(t.employeeId, t.planId)],
);

export const employeeDocuments = pgTable(
  'employee_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    title: text('title').notNull(),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    data: bytea('data').notNull(),
    expiryDate: date('expiry_date', { mode: 'string' }),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_employee_documents_emp_created').on(t.employeeId, t.createdAt)],
);
