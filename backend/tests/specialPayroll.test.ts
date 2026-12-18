import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '../src/config/db.js';
import { payrollLines, payrollRuns } from '../src/db/schema/index.js';
import { disconnect, login, resetDb, world, type Agent } from './helpers.js';

let w: Awaited<ReturnType<typeof world>>;
let hr: Agent, e1: Agent, e2: Agent;

beforeAll(async () => {
  await resetDb();
  w = await world();
  [hr, e1, e2] = await Promise.all([login(w.hr.email), login(w.e1.email), login(w.e2.email)]);
});
afterAll(disconnect);

describe('Off-cycle & Supplemental Payroll', () => {
  it('supports Off-cycle missed salary, partial balance tracking, duplicate guard, failed retry, and payslip RBAC', async () => {
    const period = '2026-10';
    // 1. Preview & create Off-cycle missed salary for e1
    const prev = await hr
      .post('/payroll/special/preview-offcycle')
      .send({ employeeId: w.e1.id, period, paymentType: 'Missed Salary' })
      .expect(200);
    expect(prev.body.grossPaise).toBeGreaterThan(0);

    const created = await hr
      .post('/payroll/special/offcycle')
      .send({
        employeeId: w.e1.id,
        period,
        paymentType: 'Missed Salary',
        paymentDate: '2026-11-05',
        reason: 'October salary missed in regular cycle',
        submitForApproval: true,
      })
      .expect(201);
    const runId = created.body._id;
    expect(created.body.status).toBe('Pending Approval');

    // 2. Duplicate missed salary payment is blocked
    await hr
      .post('/payroll/special/offcycle')
      .send({
        employeeId: w.e1.id,
        period,
        paymentType: 'Missed Salary',
        paymentDate: '2026-11-05',
        reason: 'Duplicate attempt',
        submitForApproval: true,
      })
      .expect(409);

    // 3. Reject & resubmit workflow
    await hr.post(`/payroll/special/${runId}/reject`).send({ note: 'Verify bank details' }).expect(200);
    await hr.patch(`/payroll/special/${runId}`).send({ hrNotes: 'Bank verified' }).expect(200);
    await hr.post(`/payroll/special/${runId}/submit`).send({}).expect(200);
    await hr.post(`/payroll/special/${runId}/approve`).send({}).expect(200);

    // 4. Failed payment & retry without duplicating PayrollLine
    const failed = await hr
      .post(`/payroll/special/${runId}/process`)
      .send({ simulateFail: true, note: 'NEFT timeout' })
      .expect(200);
    expect(failed.body.status).toBe('Failed');

    const paid = await hr
      .post(`/payroll/special/${runId}/process`)
      .send({ paymentRef: 'UTR-OC-9901', paymentDate: '2026-11-06' })
      .expect(200);
    expect(paid.body.status).toBe('Paid');

    const lines = await getDb().select().from(payrollLines).where(eq(payrollLines.runId, runId));
    expect(lines).toHaveLength(1);

    // 5. Employee payslip RBAC: e1 sees own off-cycle payslip; e2 gets 404
    const e1Slips = await e1.get('/payroll/payslips').expect(200);
    const ocSlip = e1Slips.body.items.find((x: any) => x.kind === 'Off-cycle');
    expect(ocSlip).toBeTruthy();
    await e1.get(`/payroll/payslips/${ocSlip._id}`).expect(200);
    await e2.get(`/payroll/payslips/${ocSlip._id}`).expect(404);

    // 6. Partial payment tracks remaining balance
    const partialPrev = await hr
      .post('/payroll/special/preview-offcycle')
      .send({ employeeId: w.e2.id, period, paymentType: 'Pending Salary', basic: 10000, allowances: 2000 })
      .expect(200);
    expect(partialPrev.body.grossPaise).toBe(1200000);
    expect(partialPrev.body.remainingBalancePaise).toBeGreaterThanOrEqual(0);
  });

  it('supports Supplemental Payroll for single and multiple employees with duplicate guard and untouched Regular runs', async () => {
    const period = '2026-11';
    // Lock a Regular run for 2026-11
    const reg = await hr.post('/payroll/runs').send({ period }).expect(200);
    await hr.post(`/payroll/runs/${reg.body._id}/lock`).send({}).expect(200);

    // Create multi-employee Supplemental bonus (Percentage)
    const sup = await hr
      .post('/payroll/special/supplemental')
      .send({
        title: 'Annual Performance Bonus',
        earningType: 'Performance Bonus',
        employeeIds: [w.e1.id, w.e2.id],
        period,
        paymentDate: '2026-12-05',
        amountType: 'Percentage',
        amountValue: 10,
        reason: 'Q4 bonus payout',
        submitForApproval: true,
      })
      .expect(201);
    expect(sup.body.totals.employees).toBe(2);
    expect(sup.body.totals.gross).toBeGreaterThan(0);

    // Duplicate supplemental payment for same employee + earningType + period is blocked
    await hr
      .post('/payroll/special/supplemental')
      .send({
        title: 'Duplicate Bonus',
        earningType: 'Performance Bonus',
        employeeIds: [w.e1.id],
        period,
        paymentDate: '2026-12-05',
        amountType: 'Fixed',
        amountValue: 5000,
        reason: 'Duplicate',
        submitForApproval: true,
      })
      .expect(409);

    await hr.post(`/payroll/special/${sup.body._id}/approve`).send({}).expect(200);
    await hr
      .post(`/payroll/special/${sup.body._id}/process`)
      .send({ paymentRef: 'UTR-SUP-5501' })
      .expect(200);

    // Locked regular payroll remains unchanged
    const [regAfter] = await getDb().select().from(payrollRuns).where(eq(payrollRuns.id, reg.body._id)).limit(1);
    expect(regAfter?.status).toBe('Locked');
    expect(regAfter?.kind).toBe('Regular');

    // Payroll history includes both Regular and Supplemental
    const hist = await hr.get('/payroll/history').expect(200);
    expect(hist.body.items.some((r: any) => r.kind === 'Regular')).toBe(true);
    expect(hist.body.items.some((r: any) => r.kind === 'Supplemental')).toBe(true);
  });
});
