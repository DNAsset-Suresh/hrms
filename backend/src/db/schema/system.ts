import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { employees } from './people.js';

export const storedFiles = pgTable(
  'stored_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    key: text('key').notNull(),
    ownerEmployeeId: uuid('owner_employee_id').references((): AnyPgColumn => employees.id, { onDelete: 'set null' }),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references((): AnyPgColumn => users.id, { onDelete: 'restrict' }),
    purpose: text('purpose').notNull(),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    status: text('status').notNull().default('pending'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_stored_files_key').on(t.key)],
);

export const settings = pgTable('settings', {
  id: text('id').primaryKey().default('company'),
  company: text('company').notNull().default('DNAsset'),
  tagline: text('tagline').notNull().default('The Signature in Real Estate'),
  address: text('address').notNull().default(''),
  logoFileId: uuid('logo_file_id').references(() => storedFiles.id, { onDelete: 'set null' }),
  departments: text('departments')
    .array()
    .notNull()
    .default(sql`ARRAY['Engineering', 'Sales', 'Human Resources', 'Finance', 'Administration']::text[]`),
  workStates: text('work_states')
    .array()
    .notNull()
    .default(
      sql`ARRAY['Karnataka', 'Maharashtra', 'Tamil Nadu', 'West Bengal', 'Telangana', 'Gujarat', 'Delhi', 'Haryana', 'Uttar Pradesh']::text[]`,
    ),
  weekendDays: integer('weekend_days').array().notNull().default(sql`ARRAY[0, 6]::integer[]`),
  noticeDays: integer('notice_days').notNull().default(60),
  minJoiningAge: integer('min_joining_age').notNull().default(18),
  leave: jsonb('leave')
    .$type<{ CL: number; SL: number; EL: number }>()
    .notNull()
    .default({ CL: 12, SL: 12, EL: 18 }),
  payroll: jsonb('payroll')
    .$type<{ basicPct: number; hraPctOfBasic: number }>()
    .notNull()
    .default({ basicPct: 40, hraPctOfBasic: 50 }),
  expensePolicy: jsonb('expense_policy')
    .$type<{ maxAgeDays: number; limitsPaise: Record<string, number> }>()
    .notNull()
    .default({
      maxAgeDays: 90,
      limitsPaise: {
        Travel: 1000000,
        Meals: 300000,
        Internet: 150000,
        Accommodation: 800000,
        'Client entertainment': 500000,
        Other: 500000,
      },
    }),
  appraisalCycle: text('appraisal_cycle').notNull().default('FY 2026-27'),
  appraisalCycles: text('appraisal_cycles').array().notNull().default(sql`ARRAY['FY 2026-27']::text[]`),
  recruitmentCooling: jsonb('recruitment_cooling')
    .$type<{
      enabled: boolean;
      durationDays: number;
      scope: 'all_jobs' | 'same_position';
      startTrigger: 'rejection_date' | 'last_interview_date';
      notificationMessage: string;
    }>()
    .notNull()
    .default({
      enabled: true,
      durationDays: 90,
      scope: 'all_jobs',
      startTrigger: 'rejection_date',
      notificationMessage:
        'Thank you for your interest in {company}. A candidate cooling-off period applies until {eligibleDate}. You are welcome to apply again after that date.',
    }),
  version: integer('version').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorLabel: text('actor_label'),
    action: text('action').notNull(),
    entity: text('entity'),
    entityId: text('entity_id'),
    detail: jsonb('detail').$type<Record<string, any> | null>(),
    requestId: text('request_id'),
  },
  (t) => [
    index('idx_audit_events_at').on(t.at),
    index('idx_audit_events_entity_id_at').on(t.entity, t.entityId, t.at),
    index('idx_audit_events_action_at').on(t.action, t.at),
  ],
);

export const hrPolicies = pgTable(
  'hr_policies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    title: text('title').notNull(),
    category: text('category').notNull().default('HR Policy'),
    version: text('version').notNull().default('1.0'),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    summary: text('summary').notNull().default(''),
    content: text('content').notNull(),
    requiresAcknowledgement: boolean('requires_acknowledgement').notNull().default(true),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_hr_policies_active_eff').on(t.active, t.effectiveFrom)],
);

export const hrPolicyAcknowledgements = pgTable(
  'hr_policy_acknowledgements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => hrPolicies.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }).notNull().defaultNow(),
    version: text('version').notNull(),
  },
  (t) => [uniqueIndex('ux_hr_policy_acks_policy_emp_ver').on(t.policyId, t.employeeId, t.version)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    recipientEmployeeId: uuid('recipient_employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    relatedEntity: text('related_entity').notNull().default(''),
    relatedId: text('related_id').notNull().default(''),
    actionUrl: text('action_url').notNull().default(''),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    read: boolean('read').notNull().default(false),
    readAt: timestamp('read_at', { withTimezone: true }),
    dedupeKey: text('dedupe_key'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_notifications_rec_created').on(t.recipientEmployeeId, t.createdAt),
    index('idx_notifications_rec_read_created').on(t.recipientEmployeeId, t.read, t.createdAt),
    uniqueIndex('ux_notifications_rec_dedupe')
      .on(t.recipientEmployeeId, t.dedupeKey)
      .where(sql`${t.dedupeKey} IS NOT NULL AND ${t.dedupeKey} <> ''`),
  ],
);

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    assignedTo: uuid('assigned_to')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    assignedByUserId: uuid('assigned_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    assignedByEmployeeId: uuid('assigned_by_employee_id').references(() => employees.id, { onDelete: 'set null' }),
    assignedByName: text('assigned_by_name').notNull(),
    assignedByRole: text('assigned_by_role').notNull(),
    assignedDate: date('assigned_date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    priority: text('priority').notNull().default('Medium'),
    status: text('status').notNull().default('Open'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_tasks_assigned_status_due').on(t.assignedTo, t.status, t.dueDate),
    index('idx_tasks_assigned_by_created').on(t.assignedByEmployeeId, t.createdAt),
    index('idx_tasks_created').on(t.createdAt),
  ],
);

export const workReports = pgTable(
  'work_reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    kind: text('kind').notNull(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    taskTitle: text('task_title').notNull().default(''),
    reportDate: date('report_date', { mode: 'string' }).notNull(),
    completionPct: integer('completion_pct'),
    remarks: text('remarks').notNull().default(''),
    issueCategory: text('issue_category').notNull().default(''),
    title: text('title').notNull().default(''),
    description: text('description').notNull(),
    attachmentFileId: uuid('attachment_file_id').references(() => storedFiles.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('Pending'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_work_reports_emp_created').on(t.employeeId, t.createdAt),
    index('idx_work_reports_kind_status_created').on(t.kind, t.status, t.createdAt),
    index('idx_work_reports_status_created').on(t.status, t.createdAt),
  ],
);

export const workReportResponses = pgTable(
  'work_report_responses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    reportId: uuid('report_id')
      .notNull()
      .references(() => workReports.id, { onDelete: 'cascade' }),
    byUserId: uuid('by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    byName: text('by_name').notNull(),
    byRole: text('by_role').notNull(),
    text: text('text').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_work_report_responses_report_id').on(t.reportId)],
);
