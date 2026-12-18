import type { Request } from 'express';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { assets, employees, exitApprovalHistory, exits, exitTasks, expenses, payrollLines, payrollRuns, users } from '../db/schema/index.js';
import { fromDbDate, withId, withIds } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { addDays, diffDays, monthEnd, shiftMonth, todayIST } from '../utils/dates.js';
import { conflict, notFound, unprocessable } from '../utils/errors.js';
import { roundRupee } from '../utils/money.js';
import { audit } from './audit.js';
import { revokeAllSessions } from './auth.js';
import { ctcAt, revisionsByEmployee } from './compensation.js';
import { balances } from './leave.js';
import { computeForEmployee } from './payroll.js';
import { getSettings } from './settings.js';
import { gratuityFor, rulesFor, structureFor } from './statutory.js';
import { withTxn } from './txn.js';

/**
 * Full-and-final settlement preview. Salary is computed only for days not
 * already paid by a locked regular payroll run, month by month, so a payroll
 * that covered only part of the final month is never assumed to settle it.
 */
export async function previewSettlement(exitId: string) {
  const db = getDb();
  const [x] = await db.select().from(exits).where(eq(exits.id, exitId)).limit(1);
  if (!x) throw notFound('Exit');
  const [e] = await db.select().from(employees).where(eq(employees.id, x.employeeId)).limit(1);
  if (!e) throw notFound('Employee');
  const taskRows = await db.select().from(exitTasks).where(eq(exitTasks.exitId, x.id)).orderBy(asc(exitTasks.sortOrder));
  const lwd = fromDbDate(x.actualLwd || x.lwd || x.proposedLwd);
  if (!lwd) throw unprocessable('Set the last working day first.');
  const settings = await getSettings();
  const rules = (await rulesFor(lwd)).rules;
  const revs = (await revisionsByEmployee([e.id])).get(e.id) || [];
  const st = structureFor(rules, ctcAt(e.ctcPaise, revs, lwd), settings.payroll as any);

  const empDoj = fromDbDate(e.doj);
  const [lastLockedLine] = await db
    .select({ period: payrollLines.period })
    .from(payrollLines)
    .where(and(eq(payrollLines.employeeId, e.id), eq(payrollLines.status, 'Locked')))
    .orderBy(desc(payrollLines.period))
    .limit(1);
  const paidThrough = lastLockedLine ? monthEnd(lastLockedLine.period) : addDays(empDoj, -1);
  const salaryFrom = addDays(paidThrough, 1) > empDoj ? addDays(paidThrough, 1) : empDoj;
  const months: any[] = [];
  const coverage: { from: string; to: string; period: string }[] = [];
  let salary = 0;
  let deductions = 0;
  if (salaryFrom <= lwd) {
    for (let p = salaryFrom.slice(0, 7); p <= lwd.slice(0, 7); p = shiftMonth(p, 1)) {
      const r = await computeForEmployee({ ...e, lwd }, p, { from: salaryFrom, to: lwd });
      if (!r) continue;
      const from = salaryFrom > `${p}-01` ? salaryFrom : `${p}-01`;
      const to = lwd < monthEnd(p) ? lwd : monthEnd(p);
      coverage.push({ period: p, from, to });
      months.push({
        period: p,
        from,
        to,
        paidDays: r.line.paidDays,
        lopDays: r.line.lopDays,
        gross: r.line.grossPaise,
        deductions: r.line.deductions,
        total: r.line.totalDeductionsPaise,
      });
      salary += r.line.grossPaise;
      deductions += r.line.totalDeductionsPaise;
    }
  }
  const bal = await balances(e.id, +lwd.slice(0, 4));
  const elDays = Math.max(0, bal.EL.balance ?? 0);
  const encashment = roundRupee((elDays * st.basic) / 26);
  const g = gratuityFor(rules, empDoj, lwd, st.basic);
  const served = Math.max(0, diffDays(fromDbDate(x.submittedOn), lwd));
  const required = x.noticeDays ?? settings.noticeDays;
  const shortfall = x.type === 'Resignation' && !x.noticeWaived ? Math.max(0, required - served) : 0;
  const noticeRecovery = roundRupee((st.gross / 30) * shortfall);
  const claims = await db
    .select({ id: expenses.id, amountPaise: expenses.amountPaise, reservedByRunId: expenses.reservedByRunId })
    .from(expenses)
    .where(and(eq(expenses.employeeId, e.id), eq(expenses.status, 'Approved'), isNull(expenses.paymentVia)));
  const reimbursements = claims.reduce((s, c) => s + c.amountPaise, 0);
  const assignedAssets = await db.select().from(assets).where(eq(assets.assignedTo, e.id));
  const adj = (x.settlementAdjustments as any) || {};
  const arrearsPaise = Math.max(0, Number(adj.arrearsPaise) || 0);
  const incentivesPaise = Math.max(0, Number(adj.incentivesPaise) || 0);
  const advancesLoansPaise = Math.max(0, Number(adj.advancesLoansPaise) || 0);
  const assetRecoveryPaise = Math.max(0, Number(adj.assetRecoveryPaise) || 0);
  const otherAdjustmentsPaise = Number(adj.otherAdjustmentsPaise) || 0;
  const otherAdjustmentsNote = String(adj.otherAdjustmentsNote || '');
  const effectiveNoticeRecovery =
    typeof adj.noticeRecoveryOverridePaise === 'number' && adj.noticeRecoveryOverridePaise >= 0
      ? adj.noticeRecoveryOverridePaise
      : noticeRecovery;
  const lopDaysTotal = months.reduce((s, m) => s + (m.lopDays || 0), 0);
  const net =
    salary -
    deductions +
    encashment +
    g.amountPaise +
    reimbursements +
    arrearsPaise +
    incentivesPaise +
    otherAdjustmentsPaise -
    effectiveNoticeRecovery -
    advancesLoansPaise -
    assetRecoveryPaise;
  return {
    exit: {
      ...withId(x),
      submittedOn: fromDbDate(x.submittedOn),
      proposedLwd: fromDbDate(x.proposedLwd),
      expectedLwd: fromDbDate(x.expectedLwd),
      lwd: fromDbDate(x.lwd),
      actualLwd: fromDbDate(x.actualLwd),
      tasks: withIds(taskRows),
    },
    employee: { id: e.id, code: e.code, name: e.name, dept: e.dept, designation: e.designation, doj: empDoj },
    lwd,
    salaryFrom,
    salaryMonths: months,
    salaryCoverage: coverage,
    salaryPaise: salary,
    salaryDeductionsPaise: deductions,
    lopDaysTotal,
    leaveEncashment: { elDays, amountPaise: encashment, basis: 'EL balance x monthly basic / 26' },
    gratuity: g,
    notice: {
      requiredDays: required,
      servedDays: served,
      shortfallDays: shortfall,
      waived: !!x.noticeWaived,
      recoveryPaise: effectiveNoticeRecovery,
      calculatedRecoveryPaise: noticeRecovery,
    },
    reimbursements: { claimIds: claims.map((c) => c.id), amountPaise: reimbursements },
    adjustments: {
      arrearsPaise,
      incentivesPaise,
      advancesLoansPaise,
      assetRecoveryPaise,
      otherAdjustmentsPaise,
      otherAdjustmentsNote,
      noticeRecoveryOverridePaise: adj.noticeRecoveryOverridePaise,
    },
    pendingAssets: assignedAssets.map((a) => ({ id: a.id, code: a.code, type: a.type, serial: a.serial })),
    netPaise: net,
    structure: st,
    ruleNote: 'Calculated with configured statutory rules; verify before payment.',
  };
}

export async function settle(req: Request, exitId: string) {
  const c = ctx(req);
  const db = getDb();
  const pv = await previewSettlement(exitId);
  if (pv.exit.status !== 'Approved') throw conflict('Only an approved separation can be settled.');
  const open = (pv.exit.tasks || []).filter((t: any) => !t.doneAt);
  if (open.length) throw unprocessable(`Clearance incomplete: ${open.map((t: any) => t.title).join(', ')}.`);
  if (pv.pendingAssets.length) throw unprocessable('Assets are still assigned to this employee.');
  if (pv.lwd > todayIST()) throw unprocessable('Settlement can be completed on or after the last working day.');
  const covPeriods = pv.salaryCoverage.map((s) => s.period);
  if (covPeriods.length) {
    const [draft] = await db
      .select({ period: payrollRuns.period })
      .from(payrollRuns)
      .where(and(eq(payrollRuns.status, 'Draft'), inArray(payrollRuns.period, covPeriods)))
      .limit(1);
    if (draft) throw unprocessable(`Payroll ${draft.period} is in draft and may include this employee. Lock or recalculate it after settlement.`);
  }

  const settled = await withTxn(async (tx) => {
    const snapshot = { ...pv, exit: undefined, settledAt: new Date().toISOString() };
    const now = new Date();
    const [upd] = await tx
      .update(exits)
      .set({
        status: 'Settled',
        approvalStatus: 'Approved',
        processStatus: 'Closed',
        settlement: snapshot,
        settledAt: now,
        settledBy: c.userId,
        settlementPaymentStatus: 'Approved',
        settlementPaymentApprovedAt: now,
        settlementPaymentApprovedBy: c.userId,
        updatedAt: now,
      })
      .where(and(eq(exits.id, exitId), eq(exits.status, 'Approved'), isNull(exits.settlement)))
      .returning();
    if (!upd) throw conflict('This separation was already settled.');

    await tx.insert(exitApprovalHistory).values({
      exitId: upd.id,
      action: 'Full & Final Settlement Approved & Closed',
      byUserId: c.userId,
      byName: c.displayName,
      role: c.role,
      at: now,
      note: `Net payable ${pv.netPaise} paise`,
      fromStatus: pv.exit.processStatus || 'F&F Pending',
      toStatus: 'Closed',
    });

    if (pv.reimbursements.claimIds.length) {
      const updatedClaims = await tx
        .update(expenses)
        .set({
          status: 'Paid',
          paymentVia: 'settlement',
          paymentRef: upd.code,
          paymentAt: now,
          paymentByUserId: c.userId,
          reservedByRunId: null,
          updatedAt: now,
        })
        .where(and(inArray(expenses.id, pv.reimbursements.claimIds), eq(expenses.status, 'Approved'), isNull(expenses.paymentVia)))
        .returning({ id: expenses.id });
      if (updatedClaims.length !== pv.reimbursements.claimIds.length) {
        throw conflict('A reimbursement was paid elsewhere. Refresh the settlement.');
      }
    }

    await tx
      .update(employees)
      .set({ status: 'Exited', exitedAt: now, lwd: pv.lwd, updatedAt: now })
      .where(eq(employees.id, pv.exit.employeeId));
    await tx.update(users).set({ status: 'disabled', updatedAt: now }).where(eq(users.employeeId, pv.exit.employeeId));
    await audit(req, 'Exit settled', 'Exit', exitId, { netPaise: pv.netPaise }, tx);
    return withId(upd);
  });

  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.employeeId, pv.exit.employeeId)).limit(1);
  if (u) await revokeAllSessions(u.id);
  return settled;
}
