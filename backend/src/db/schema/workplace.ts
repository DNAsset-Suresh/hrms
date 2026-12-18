import { sql } from 'drizzle-orm';
import {
  bigint,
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
import { storedFiles } from './system.js';

export const cases = pgTable(
  'cases',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    requesterId: uuid('requester_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    subject: text('subject').notNull(),
    details: text('details').notNull(),
    confidential: boolean('confidential').notNull().default(false),
    priority: text('priority').notNull().default('Medium'),
    assignedToUserId: uuid('assigned_to_user_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('Open'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_cases_code').on(t.code),
    index('idx_cases_requester_created').on(t.requesterId, t.createdAt),
  ],
);

export const caseNotes = pgTable(
  'case_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    byName: text('by_name'),
    text: text('text'),
    private: boolean('private').notNull().default(false),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_case_notes_case_id').on(t.caseId)],
);

export const caseAttachments = pgTable(
  'case_attachments',
  {
    caseId: uuid('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id')
      .notNull()
      .references((): AnyPgColumn => storedFiles.id, { onDelete: 'cascade' }),
  },
  (t) => [
    uniqueIndex('ux_case_attachments_pair').on(t.caseId, t.fileId),
    index('idx_case_attachments_file_id').on(t.fileId),
  ],
);

export const assets = pgTable(
  'assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    type: text('type').notNull(),
    model: text('model').notNull(),
    serial: text('serial').notNull(),
    purchaseDate: date('purchase_date', { mode: 'string' }),
    valuePaise: bigint('value_paise', { mode: 'number' }).notNull().default(0),
    status: text('status').notNull().default('In stock'),
    assignedTo: uuid('assigned_to').references(() => employees.id, { onDelete: 'set null' }),
    assignedOn: date('assigned_on', { mode: 'string' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_assets_code').on(t.code),
    uniqueIndex('ux_assets_serial_lower').on(sql`LOWER(${t.serial})`),
    index('idx_assets_assigned_to').on(t.assignedTo),
  ],
);

export const assetHistory = pgTable(
  'asset_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    action: text('action'),
    employeeId: uuid('employee_id').references(() => employees.id, { onDelete: 'set null' }),
    condition: text('condition'),
    note: text('note'),
    onDate: date('on_date', { mode: 'string' }),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_asset_history_asset_id').on(t.assetId)],
);

export const exits = pgTable(
  'exits',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    reason: text('reason').notNull(),
    remarks: text('remarks').notNull().default(''),
    initiatedBy: text('initiated_by').notNull(),
    submittedOn: date('submitted_on', { mode: 'string' }).notNull(),
    proposedLwd: date('proposed_lwd', { mode: 'string' }),
    expectedLwd: date('expected_lwd', { mode: 'string' }),
    lwd: date('lwd', { mode: 'string' }),
    actualLwd: date('actual_lwd', { mode: 'string' }),
    noticeDays: integer('notice_days'),
    noticeWaived: boolean('notice_waived').notNull().default(false),
    earlyReleaseApproved: boolean('early_release_approved').notNull().default(false),
    earlyReleaseBy: uuid('early_release_by').references(() => users.id, { onDelete: 'set null' }),
    earlyReleaseAt: timestamp('early_release_at', { withTimezone: true }),
    status: text('status').notNull().default('Submitted'),
    approvalStatus: text('approval_status').notNull().default('Pending'),
    processStatus: text('process_status').notNull().default('Initiated'),
    reviewerId: uuid('reviewer_id').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionReason: text('decision_reason'),
    cancellationReason: text('cancellation_reason'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by').references(() => users.id, { onDelete: 'set null' }),
    mgrRecDecision: text('mgr_rec_decision').notNull().default('None'),
    mgrRecNote: text('mgr_rec_note').notNull().default(''),
    mgrRecBy: uuid('mgr_rec_by').references(() => users.id, { onDelete: 'set null' }),
    mgrRecAt: timestamp('mgr_rec_at', { withTimezone: true }),
    exitInterview: jsonb('exit_interview').$type<Record<string, any> | null>(),
    settlementAdjustments: jsonb('settlement_adjustments').$type<Record<string, any> | null>(),
    settlementPaymentStatus: text('settlement_payment_status').notNull().default('Pending'),
    settlementPaymentRef: text('settlement_payment_ref').notNull().default(''),
    settlementPaymentPaidAt: timestamp('settlement_payment_paid_at', { withTimezone: true }),
    settlementPaymentPaidBy: uuid('settlement_payment_paid_by').references(() => users.id, { onDelete: 'set null' }),
    settlementPaymentApprovedAt: timestamp('settlement_payment_approved_at', { withTimezone: true }),
    settlementPaymentApprovedBy: uuid('settlement_payment_approved_by').references(() => users.id, { onDelete: 'set null' }),
    accessRevokedAt: timestamp('access_revoked_at', { withTimezone: true }),
    accessRevokedBy: uuid('access_revoked_by').references(() => users.id, { onDelete: 'set null' }),
    settlement: jsonb('settlement').$type<Record<string, any> | null>(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    settledBy: uuid('settled_by').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_exits_code').on(t.code),
    uniqueIndex('ux_exits_active_emp')
      .on(t.employeeId)
      .where(sql`${t.status} IN ('Submitted', 'Approved')`),
    index('idx_exits_status_lwd').on(t.status, t.lwd),
  ],
);

export const exitApprovalHistory = pgTable(
  'exit_approval_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    exitId: uuid('exit_id')
      .notNull()
      .references(() => exits.id, { onDelete: 'cascade' }),
    action: text('action'),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    byName: text('by_name'),
    role: text('role'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    note: text('note'),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
  },
  (t) => [index('idx_exit_approval_hist_exit_id').on(t.exitId)],
);

export const exitTasks = pgTable(
  'exit_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    exitId: uuid('exit_id')
      .notNull()
      .references(() => exits.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    key: text('key').notNull(),
    title: text('title').notNull(),
    department: text('department').notNull().default('HR'),
    owner: text('owner'),
    assignedTo: uuid('assigned_to').references(() => employees.id, { onDelete: 'set null' }),
    dueDate: date('due_date', { mode: 'string' }),
    status: text('status').notNull().default('Pending'),
    doneAt: timestamp('done_at', { withTimezone: true }),
    doneBy: uuid('done_by').references(() => users.id, { onDelete: 'set null' }),
    note: text('note'),
  },
  (t) => [
    uniqueIndex('ux_exit_tasks_exit_key').on(t.exitId, t.key),
    index('idx_exit_tasks_exit_order').on(t.exitId, t.sortOrder),
  ],
);

export const exitSupportingFiles = pgTable(
  'exit_supporting_files',
  {
    exitId: uuid('exit_id')
      .notNull()
      .references(() => exits.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id')
      .notNull()
      .references((): AnyPgColumn => storedFiles.id, { onDelete: 'cascade' }),
  },
  (t) => [uniqueIndex('ux_exit_supporting_files_pair').on(t.exitId, t.fileId)],
);

export const exitTaskSupportingFiles = pgTable(
  'exit_task_supporting_files',
  {
    exitTaskId: uuid('exit_task_id')
      .notNull()
      .references(() => exitTasks.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id')
      .notNull()
      .references((): AnyPgColumn => storedFiles.id, { onDelete: 'cascade' }),
  },
  (t) => [uniqueIndex('ux_exit_task_supporting_files_pair').on(t.exitTaskId, t.fileId)],
);

export const exitDocuments = pgTable(
  'exit_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    exitId: uuid('exit_id')
      .notNull()
      .references(() => exits.id, { onDelete: 'cascade' }),
    docType: text('doc_type').notNull(),
    title: text('title'),
    fileId: uuid('file_id').references((): AnyPgColumn => storedFiles.id, { onDelete: 'set null' }),
    uploadedBy: uuid('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_exit_documents_exit_id').on(t.exitId)],
);
