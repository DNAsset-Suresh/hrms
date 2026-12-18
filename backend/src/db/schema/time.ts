import { sql } from 'drizzle-orm';
import {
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

export type GpsPointJson = {
  latitude?: number | null;
  longitude?: number | null;
  accuracyMeters?: number | null;
  capturedAt?: string | Date;
  distanceMeters?: number | null;
  verificationStatus: string;
  exceptionReason?: string;
};

export type WorkLocationSnapshotJson = {
  name?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  radiusMeters?: number;
};

export const workLocations = pgTable(
  'work_locations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    address: text('address').notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    radiusMeters: integer('radius_meters').notNull().default(150),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    updatedBy: uuid('updated_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_work_locations_name').on(t.name),
    index('idx_work_locations_active_name').on(t.active, t.name),
  ],
);

export const attendances = pgTable(
  'attendances',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    date: date('date', { mode: 'string' }).notNull(),
    inAt: timestamp('in_at', { withTimezone: true }),
    outAt: timestamp('out_at', { withTimezone: true }),
    inTime: text('in_time'),
    outTime: text('out_time'),
    mode: text('mode').notNull().default('Office'),
    status: text('status').notNull().default('Present'),
    source: text('source').notNull().default('punch'),
    minutes: integer('minutes').notNull().default(0),
    assignedWorkLocationId: uuid('assigned_work_location_id').references(() => workLocations.id, { onDelete: 'set null' }),
    workLocationSnapshot: jsonb('work_location_snapshot').$type<WorkLocationSnapshotJson | null>(),
    inLocation: jsonb('in_location').$type<GpsPointJson | null>(),
    outLocation: jsonb('out_location').$type<GpsPointJson | null>(),
    gpsStatus: text('gps_status').notNull().default('Not Required'),
    distanceMeters: doublePrecision('distance_meters'),
    gpsAccuracyMeters: doublePrecision('gps_accuracy_meters'),
    exceptionReason: text('exception_reason').notNull().default(''),
    gpsReviewStatus: text('gps_review_status').notNull().default('None'),
    gpsReviewBy: uuid('gps_review_by').references(() => users.id, { onDelete: 'set null' }),
    gpsReviewAt: timestamp('gps_review_at', { withTimezone: true }),
    gpsReviewNote: text('gps_review_note').notNull().default(''),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_attendances_emp_date').on(t.employeeId, t.date),
    index('idx_attendances_date').on(t.date),
    index('idx_attendances_gps_status_date').on(t.gpsStatus, t.date),
    index('idx_attendances_gps_review_status').on(t.gpsReviewStatus),
  ],
);

export const attendanceCorrections = pgTable(
  'attendance_corrections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    date: date('date', { mode: 'string' }).notNull(),
    inTime: text('in_time').notNull(),
    outTime: text('out_time').notNull(),
    mode: text('mode').notNull().default('Office'),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('Pending'),
    reviewerId: uuid('reviewer_id').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionReason: text('decision_reason'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_att_corr_emp_date_pending').on(t.employeeId, t.date).where(sql`${t.status} = 'Pending'`),
    index('idx_att_corr_status_created').on(t.status, t.createdAt),
  ],
);

export const attendanceCorrectionHistory = pgTable(
  'attendance_correction_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    correctionId: uuid('correction_id')
      .notNull()
      .references(() => attendanceCorrections.id, { onDelete: 'cascade' }),
    action: text('action'),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    byName: text('by_name'),
    role: text('role'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    note: text('note'),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
  },
  (t) => [index('idx_att_corr_hist_corr_id').on(t.correctionId)],
);

export const leaves = pgTable(
  'leaves',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    from: date('from', { mode: 'string' }).notNull(),
    to: date('to', { mode: 'string' }).notNull(),
    days: doublePrecision('days').notNull(),
    halfDay: boolean('half_day').notNull().default(false),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('Pending'),
    reviewerId: uuid('reviewer_id').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionReason: text('decision_reason'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_leaves_emp_from_to').on(t.employeeId, t.from, t.to),
    index('idx_leaves_status_from').on(t.status, t.from),
  ],
);

export const leaveYearSplits = pgTable(
  'leave_year_splits',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    leaveId: uuid('leave_id')
      .notNull()
      .references(() => leaves.id, { onDelete: 'cascade' }),
    year: integer('year').notNull(),
    days: doublePrecision('days').notNull(),
  },
  (t) => [
    uniqueIndex('ux_leave_year_splits_leave_year').on(t.leaveId, t.year),
    index('idx_leave_year_splits_year').on(t.year),
  ],
);

export const leaveHistory = pgTable(
  'leave_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    leaveId: uuid('leave_id')
      .notNull()
      .references(() => leaves.id, { onDelete: 'cascade' }),
    action: text('action'),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    byName: text('by_name'),
    role: text('role'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    note: text('note'),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
  },
  (t) => [index('idx_leave_history_leave_id').on(t.leaveId)],
);

export const holidays = pgTable(
  'holidays',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    date: date('date', { mode: 'string' }).notNull(),
    name: text('name').notNull(),
    optional: boolean('optional').notNull().default(false),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_holidays_date').on(t.date)],
);
