import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import type { ModulePermissions } from './common.js';
import { employees } from './people.js';

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash'),
    role: text('role').notNull(),
    employeeId: uuid('employee_id').references((): AnyPgColumn => employees.id, { onDelete: 'set null' }),
    displayName: text('display_name').notNull(),
    status: text('status').notNull().default('invited'),
    permissions: text('permissions').array().notNull().default(sql`'{}'::text[]`),
    modulePermissions: jsonb('module_permissions').$type<ModulePermissions | undefined>(),
    inviteTokenHash: text('invite_token_hash'),
    inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
    passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_users_email').on(t.email),
    uniqueIndex('ux_users_employee_id').on(t.employeeId).where(sql`${t.employeeId} IS NOT NULL`),
    index('idx_users_invite_token_hash').on(t.inviteTokenHash).where(sql`${t.inviteTokenHash} IS NOT NULL`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tokenHash: text('token_hash').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [
    uniqueIndex('ux_sessions_token_hash').on(t.tokenHash),
    index('idx_sessions_user_id').on(t.userId),
    index('idx_sessions_expires_at').on(t.expiresAt),
  ],
);

export const loginThrottles = pgTable(
  'login_throttles',
  {
    key: text('key').primaryKey(),
    count: integer('count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('idx_login_throttles_expires_at').on(t.expiresAt)],
);

export const counters = pgTable('counters', {
  key: text('key').primaryKey(),
  seq: integer('seq').notNull().default(0),
});

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    key: text('key').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    response: jsonb('response'),
    status: integer('status'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_idempotency_keys_key').on(t.key),
    index('idx_idempotency_keys_created_at').on(t.createdAt),
  ],
);
