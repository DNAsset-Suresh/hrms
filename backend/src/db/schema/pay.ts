import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  doublePrecision,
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

export const statutoryRuleSets = pgTable(
  'statutory_rule_sets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    rules: jsonb('rules').$type<Record<string, any>>().notNull(),
    ruleMeta: jsonb('rule_meta').$type<Record<string, any> | null>(),
    source: text('source').notNull(),
    notes: text('notes').notNull().default(''),
    verified: boolean('verified').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_statutory_rule_sets_eff_from').on(t.effectiveFrom)],
);

export const payrollRuns = pgTable(
  'payroll_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    period: text('period').notNull(),
    kind: text('kind').notNull().default('Regular'),
    status: text('status').notNull().default('Draft'),
    runCode: text('run_code'),
    title: text('title'),
    paymentType: text('payment_type'),
    paymentDate: date('payment_date', { mode: 'string' }),
    amountMode: text('amount_mode'),
    reason: text('reason'),
    hrNotes: text('hr_notes'),
    attachmentFileId: uuid('attachment_file_id').references((): AnyPgColumn => storedFiles.id, { onDelete: 'set null' }),
    paymentRef: text('payment_ref'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    failureReason: text('failure_reason'),
    rejectionReason: text('rejection_reason'),
    ruleSetId: uuid('rule_set_id').references(() => statutoryRuleSets.id, { onDelete: 'set null' }),
    ruleSnapshot: jsonb('rule_snapshot').$type<Record<string, any> | null>(),
    totals: jsonb('totals').$type<Record<string, any> | null>(),
    calculatedAt: timestamp('calculated_at', { withTimezone: true }),
    calculatedBy: uuid('calculated_by').references(() => users.id, { onDelete: 'set null' }),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: uuid('locked_by').references(() => users.id, { onDelete: 'set null' }),
    note: text('note'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_payroll_runs_regular_period').on(t.period).where(sql`${t.kind} = 'Regular'`),
    index('idx_payroll_runs_kind_created').on(t.kind, t.createdAt),
    index('idx_payroll_runs_status_period').on(t.status, t.period),
  ],
);

export const payrollRunApprovalHistory = pgTable(
  'payroll_run_approval_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id, { onDelete: 'cascade' }),
    action: text('action'),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    byName: text('by_name'),
    at: timestamp('at', { withTimezone: true }),
    note: text('note'),
  },
  (t) => [index('idx_payroll_run_approval_hist_run_id').on(t.runId)],
);

export const payrollLines = pgTable(
  'payroll_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id, { onDelete: 'cascade' }),
    period: text('period').notNull(),
    kind: text('kind').notNull().default('Regular'),
    runCode: text('run_code'),
    title: text('title'),
    paymentType: text('payment_type'),
    paymentDate: text('payment_date'),
    paymentRef: text('payment_ref'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    amountMode: text('amount_mode'),
    outstandingBalancePaise: bigint('outstanding_balance_paise', { mode: 'number' }),
    status: text('status').notNull().default('Draft'),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    snapshot: jsonb('snapshot').$type<Record<string, any> | null>(),
    daysInPeriod: integer('days_in_period'),
    eligibleDays: integer('eligible_days'),
    lopDays: doublePrecision('lop_days'),
    paidDays: doublePrecision('paid_days'),
    earnings: jsonb('earnings').$type<Record<string, any> | null>(),
    grossPaise: bigint('gross_paise', { mode: 'number' }),
    reimbursementPaise: bigint('reimbursement_paise', { mode: 'number' }),
    deductions: jsonb('deductions').$type<Record<string, any> | null>(),
    employer: jsonb('employer').$type<Record<string, any> | null>(),
    totalDeductionsPaise: bigint('total_deductions_paise', { mode: 'number' }),
    netPaise: bigint('net_paise', { mode: 'number' }),
    warnings: text('warnings').array().notNull().default(sql`'{}'::text[]`),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_payroll_lines_run_emp').on(t.runId, t.employeeId),
    index('idx_payroll_lines_emp_period').on(t.employeeId, t.period),
  ],
);

export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    description: text('description').notNull(),
    receiptFileId: uuid('receipt_file_id').references((): AnyPgColumn => storedFiles.id, { onDelete: 'set null' }),
    warnings: text('warnings').array().notNull().default(sql`'{}'::text[]`),
    status: text('status').notNull().default('Submitted'),
    reviewerId: uuid('reviewer_id').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionReason: text('decision_reason'),
    paymentVia: text('payment_via'),
    paymentRef: text('payment_ref'),
    paymentAt: timestamp('payment_at', { withTimezone: true }),
    paymentByUserId: uuid('payment_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    reservedByRunId: uuid('reserved_by_run_id').references(() => payrollRuns.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_expenses_emp_status').on(t.employeeId, t.status),
    index('idx_expenses_status_created').on(t.status, t.createdAt),
    index('idx_expenses_reserved_run').on(t.reservedByRunId),
  ],
);

export const payrollLineExpenses = pgTable(
  'payroll_line_expenses',
  {
    payrollLineId: uuid('payroll_line_id')
      .notNull()
      .references(() => payrollLines.id, { onDelete: 'cascade' }),
    expenseId: uuid('expense_id')
      .notNull()
      .references(() => expenses.id, { onDelete: 'cascade' }),
  },
  (t) => [
    uniqueIndex('ux_payroll_line_expenses_pair').on(t.payrollLineId, t.expenseId),
    index('idx_payroll_line_expenses_expense_id').on(t.expenseId),
  ],
);

export const complianceFilings = pgTable(
  'compliance_filings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    period: text('period').notNull(),
    kind: text('kind').notNull(),
    label: text('label'),
    dueDate: date('due_date', { mode: 'string' }),
    status: text('status').notNull().default('Pending'),
    reference: text('reference'),
    filedOn: date('filed_on', { mode: 'string' }),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_compliance_filings_period_kind').on(t.period, t.kind)],
);

export const payrollAdjustments = pgTable(
  'payroll_adjustments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    sourcePeriod: text('source_period').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('Pending'),
    appliedRunId: uuid('applied_run_id').references(() => payrollRuns.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_payroll_adjustments_status_emp').on(t.status, t.employeeId)],
);
