import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '../src/config/db.js';
import { employees, expenses, leaves, leaveYearSplits, payrollLines } from '../src/db/schema/index.js';
import { disconnect, login, person, resetDb, world, type Agent } from './helpers.js';

const P = '2026-10'; // 31 days, in the past relative to the test data
let w: Awaited<ReturnType<typeof world>>;
let hr: Agent, hr2: Agent, mgr: Agent, e1: Agent;
let joiner: Awaited<ReturnType<typeof person>>, leaver: Awaited<ReturnType<typeof person>>, gone: Awaited<ReturnType<typeof person>>, revised: Awaited<ReturnType<typeof person>>;
const line = async (id: string): Promise<any> => {
  const [row] = await getDb()
    .select()
    .from(payrollLines)
    .where(and(eq(payrollLines.period, P), eq(payrollLines.employeeId, id)))
    .limit(1);
  return row ?? null;
};

beforeAll(async () => {
  await resetDb();
  w = await world();
  joiner = await person({ name: 'Jaya Joiner', email: 'jaya@example.in', role: 'employee', doj: '2026-10-16' });
  leaver = await person({ name: 'Lalit Leaver', email: 'lalit@example.in', role: 'employee' });
  gone = await person({ name: 'Gita Gone', email: 'gita@example.in', role: 'employee' });
  revised = await person({ name: 'Ravi Revised', email: 'ravi@example.in', role: 'employee', ctc: 1200000 });
  await getDb().update(employees).set({ status: 'Notice', lwd: '2026-10-15' }).where(eq(employees.id, leaver.id));
  await getDb().update(employees).set({ status: 'Exited', lwd: '2026-09-30' }).where(eq(employees.id, gone.id));
  [hr, hr2, mgr, e1] = await Promise.all([login(w.hr.email), login(w.hr2.email), login(w.mgr.email), login(w.e1.email)]);
});
afterAll(disconnect);

describe('payroll calculation', () => {
  let runId: string;
  let expenseId: string;
  it('setup: an approved reimbursement, an LOP leave and a mid-month revision', async () => {
    const x = await e1.post('/expenses', { category: 'Travel', date: '2026-10-20', amount: 1200, description: 'Client visit' });
    await mgr.post(`/expenses/${x.body._id}/approve`).expect(200);
    expenseId = x.body._id;
    // Directly in the past, so HR records it on the employee's behalf via the table.
    const [lv] = await getDb()
      .insert(leaves)
      .values({ employeeId: w.e2.id, type: 'LOP', from: '2026-10-05', to: '2026-10-06', days: 2, reason: 'Personal', status: 'Approved' })
      .returning();
    await getDb().insert(leaveYearSplits).values({ leaveId: lv!.id, year: 2026, days: 2 });
    const r = await hr.post('/compensation/revisions', { employeeId: revised.id, ctc: 2400000, effectiveFrom: '2026-10-16', reason: 'Promotion' });
    expect(r.status).toBe(201);
  });
  it('calculates a draft run', async () => {
    const r = await hr.post('/payroll/runs', { period: P });
    expect(r.status).toBe(200);
    runId = r.body._id;
    expect(r.body.status).toBe('Draft');
  });
  it('prorates a mid-month joiner from the joining date', async () => {
    const l = await line(joiner.id);
    const full = await line(w.e2.id);
    expect(l.paidDays).toBe(16);
    expect(Math.abs(l.grossPaise - Math.round((l.snapshot.structure.gross * 16) / 31))).toBeLessThanOrEqual(200);
    expect(full).toBeTruthy();
  });
  it('stops pay at the last working day and excludes people who left earlier', async () => {
    expect((await line(leaver.id)).paidDays).toBe(15);
    expect(await line(gone.id)).toBeNull();
  });
  it('applies approved loss-of-pay leave', async () => {
    const l = await line(w.e2.id);
    expect(l.lopDays).toBe(2);
    expect(l.paidDays).toBe(29);
  });
  it('splits pay across a salary revision day by day', async () => {
    const l = await line(revised.id);
    // 15 days at ₹12L and 16 days at ₹24L: gross must sit strictly between the two full-month grosses.
    const low = await line(w.e1.id); // ₹12L full month
    expect(l.grossPaise).toBeGreaterThan(low.grossPaise);
    expect(l.grossPaise).toBeLessThan(low.grossPaise * 2);
  });
  it('includes the approved reimbursement and reserves it for this run', async () => {
    const l = await line(w.e1.id);
    expect(l.reimbursementPaise).toBe(120000);
    const [exp] = await getDb().select().from(expenses).where(eq(expenses.id, expenseId)).limit(1);
    expect(String(exp!.reservedByRunId)).toBe(runId);
  });
  it('recalculating is idempotent for totals', async () => {
    const a = await hr.get(`/payroll/runs/${runId}`);
    await hr.post(`/payroll/runs/${runId}/recalculate`).expect(200);
    const b = await hr.get(`/payroll/runs/${runId}`);
    expect(b.body.run.totals).toEqual(a.body.run.totals);
    expect(b.body.lines.length).toBe(a.body.lines.length);
  });
  it('locks once under concurrency and pays the reimbursement exactly once', async () => {
    const [x, y] = await Promise.all([hr.post(`/payroll/runs/${runId}/lock`), hr2.post(`/payroll/runs/${runId}/lock`)]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    const [e] = await getDb().select().from(expenses).where(eq(expenses.id, expenseId)).limit(1);
    expect(e!.status).toBe('Paid');
    expect(e!.paymentVia).toBe('payroll');
    expect((await hr2.post(`/expenses/${expenseId}/mark-paid`, { reference: 'UTR9' })).status).toBe(409);
  });
  it('refuses recalculation, discard or new drafts for a locked period', async () => {
    expect((await hr.post(`/payroll/runs/${runId}/recalculate`)).status).toBe(409);
    expect((await hr.del(`/payroll/runs/${runId}`)).status).toBe(409);
    expect((await hr.post('/payroll/runs', { period: P })).status).toBe(409);
    expect((await hr.post('/payroll/runs', { period: '2026-09' })).status).toBe(422);
    const locked = await getDb().select().from(payrollLines).where(eq(payrollLines.runId, runId));
    expect(locked.every((l) => l.status === 'Locked')).toBe(true);
  });
  it('does not include an already-paid claim in the next run', async () => {
    const r = await hr.post('/payroll/runs', { period: '2026-11' });
    expect(r.status).toBe(200);
    const [l] = await getDb()
      .select()
      .from(payrollLines)
      .where(and(eq(payrollLines.period, '2026-11'), eq(payrollLines.employeeId, w.e1.id)))
      .limit(1);
    expect(l!.reimbursementPaise).toBe(0);
    await hr.del(`/payroll/runs/${r.body._id}`).expect(200);
  });
  it('lets employees see only their own payslips', async () => {
    const mine = await e1.get('/payroll/payslips');
    expect(mine.status).toBe(200);
    expect(mine.body.items.length).toBe(1);
    const other = await line(w.e2.id);
    expect((await e1.get(`/payroll/payslips/${other.id}`)).status).toBe(404);
    expect((await mgr.get(`/payroll/payslips/${other.id}`)).status).toBe(404);
  });
});

describe('expense payment races', () => {
  it('a claim marked paid directly cannot then be paid by a draft run lock', async () => {
    const x = await e1.post('/expenses', { category: 'Meals', date: '2026-11-20', amount: 300, description: 'Team lunch' });
    await mgr.post(`/expenses/${x.body._id}/approve`).expect(200);
    const run = await hr.post('/payroll/runs', { period: '2026-11' });
    const [beforeRecalc] = await getDb()
      .select()
      .from(payrollLines)
      .where(and(eq(payrollLines.period, '2026-11'), eq(payrollLines.employeeId, w.e1.id)))
      .limit(1);
    expect(beforeRecalc!.reimbursementPaise).toBe(30000);
    await hr2.post(`/expenses/${x.body._id}/mark-paid`, { reference: 'UTR-77' }).expect(200);
    const lock = await hr.post(`/payroll/runs/${run.body._id}/lock`);
    expect(lock.status).toBe(409);
    expect((await hr.get(`/payroll/runs/${run.body._id}`)).body.run.status).toBe('Draft');
    await hr.post(`/payroll/runs/${run.body._id}/recalculate`).expect(200);
    const [afterRecalc] = await getDb()
      .select()
      .from(payrollLines)
      .where(and(eq(payrollLines.period, '2026-11'), eq(payrollLines.employeeId, w.e1.id)))
      .limit(1);
    expect(afterRecalc!.reimbursementPaise).toBe(0);
  });
  it('concurrent mark-paid succeeds once', async () => {
    const x = await e1.post('/expenses', { category: 'Internet', date: '2026-11-21', amount: 900, description: 'Broadband' });
    await mgr.post(`/expenses/${x.body._id}/approve`).expect(200);
    const [a, b] = await Promise.all([hr.post(`/expenses/${x.body._id}/mark-paid`, { reference: 'A' }), hr2.post(`/expenses/${x.body._id}/mark-paid`, { reference: 'B' })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
});
