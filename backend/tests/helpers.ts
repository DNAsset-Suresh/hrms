import path from 'node:path';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { connectDb, disconnectDb, getDb, getPool } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { benefitPlans, courses, settings, statutoryRuleSets, users } from '../src/db/schema/index.js';
import { createEmployeeRecords } from '../src/services/employees.js';
import { hashPassword } from '../src/services/auth.js';
import { withTxn } from '../src/services/txn.js';
import { DEFAULT_RULES, DEFAULT_RULES_SOURCE } from '../src/services/statutory.js';

export const PASSWORD = 'Test-Pass-2026x';
let app: Express;
let migrated = false;

export function getApp() {
  return (app ??= createApp());
}

/** Truncates and reseeds the test database. Guarded so it can never touch a non-test database. */
export async function resetDb() {
  const env = loadEnv();
  const name = new URL(env.databaseUrl).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) throw new Error(`Refusing to reset ${name}`);
  const db = await connectDb();
  if (!migrated) {
    await migrate(db, { migrationsFolder: path.resolve(process.cwd(), 'drizzle') });
    migrated = true;
  }
  const pool = getPool();
  const { rows } = await pool.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '__drizzle_migrations'`,
  );
  if (rows.length) {
    const quoted = rows.map((r) => `"${r.tablename.replace(/"/g, '""')}"`).join(', ');
    await pool.query(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
  }
  await db.insert(settings).values({ id: 'company' }).onConflictDoNothing();
  await db.insert(statutoryRuleSets).values({
    effectiveFrom: '2024-04-01',
    rules: DEFAULT_RULES,
    source: DEFAULT_RULES_SOURCE,
    verified: false,
  });
  await db.insert(benefitPlans).values({
    name: 'Group medical',
    kind: 'Insurance',
    employerCostPaise: 100000,
    auto: true,
  });
  await db.insert(courses).values({
    title: 'POSH awareness',
    category: 'Compliance',
    mode: 'E-learning',
    hours: 2,
    mandatory: true,
  });
}

type P = { name: string; email: string; role: 'hr' | 'manager' | 'employee'; dept?: string; ctc?: number; doj?: string; managerId?: string | null; state?: string; permissions?: string[] };
export async function person(p: P) {
  const { emp, user } = await withTxn((tx) =>
    createEmployeeRecords(null, { name: p.name, email: p.email, dept: p.dept || 'Engineering', designation: 'Staff', role: p.role, ctcPaise: (p.ctc ?? 1200000) * 100, doj: p.doj || '2024-01-01', dob: '1990-01-01', state: p.state || 'Karnataka', managerId: p.managerId ?? null } as any, tx),
  );
  await getDb()
    .update(users)
    .set({ passwordHash: await hashPassword(PASSWORD), status: 'active', permissions: p.permissions || [] })
    .where(eq(users.id, user.id));
  return { id: emp.id, userId: user.id, code: emp.code, email: p.email };
}

/** Standard cast: HR (with case access), HR2 (no case access), a manager with two reports, and an outsider. */
export async function world() {
  const hr = await person({ name: 'Hema HR', email: 'hema@example.in', role: 'hr', dept: 'Human Resources', permissions: ['cases'] });
  const hr2 = await person({ name: 'Hari HR', email: 'hari@example.in', role: 'hr', dept: 'Human Resources' });
  const mgr = await person({ name: 'Manoj Manager', email: 'manoj@example.in', role: 'manager', ctc: 3000000 });
  const e1 = await person({ name: 'Esha One', email: 'esha@example.in', role: 'employee', managerId: mgr.id });
  const e2 = await person({ name: 'Eshan Two', email: 'eshan@example.in', role: 'employee', managerId: mgr.id });
  const other = await person({ name: 'Omar Other', email: 'omar@example.in', role: 'employee', dept: 'Sales' });
  return { hr, hr2, mgr, e1, e2, other };
}

export type Agent = Awaited<ReturnType<typeof login>>;
/** Signs in through the real login endpoint and returns helpers that send the cookie and CSRF token. */
export async function login(email: string, password = PASSWORD) {
  const a = request.agent(getApp());
  const r = await a.post('/api/v1/auth/login').send({ email, password });
  if (r.status !== 200) throw new Error(`login ${email} failed: ${r.status} ${JSON.stringify(r.body)}`);
  const csrf = r.body.csrfToken as string;
  return {
    raw: a,
    get: (p: string) => a.get('/api/v1' + p),
    post: (p: string, body: object = {}) => a.post('/api/v1' + p).set('x-csrf-token', csrf).send(body),
    put: (p: string, body: object = {}) => a.put('/api/v1' + p).set('x-csrf-token', csrf).send(body),
    patch: (p: string, body: object = {}) => a.patch('/api/v1' + p).set('x-csrf-token', csrf).send(body),
    del: (p: string) => a.delete('/api/v1' + p).set('x-csrf-token', csrf),
  };
}
export const disconnect = () => disconnectDb();
