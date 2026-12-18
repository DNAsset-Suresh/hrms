import type { Request } from 'express';
import { Asset, Employee, Exit, Expense, PayrollLine, PayrollRun, User } from '../models/index.js';
import { computeForEmployee } from './payroll.js';
import { balances } from './leave.js';
import { gratuityFor, rulesFor, structureFor } from './statutory.js';
import { ctcAt } from './compensation.js';
import { revisionsByEmployee } from './compensation.js';
import { getSettings } from './settings.js';
import { withTxn } from './txn.js';
import { audit } from './audit.js';
import { revokeAllSessions } from './auth.js';
import { conflict, notFound, unprocessable } from '../utils/errors.js';
import { addDays, diffDays, monthEnd, shiftMonth, todayIST } from '../utils/dates.js';
import { roundRupee } from '../utils/money.js';
import { ctx } from '../middleware/context.js';

/**
 * Full-and-final settlement preview. Salary is computed only for days not
 * already paid by a locked regular payroll run, month by month, so a payroll
 * that covered only part of the final month is never assumed to settle it.
 */
export async function previewSettlement(exitId: string) {
  const x = await Exit.findById(exitId).lean();
  if (!x) throw notFound('Exit');
  const e = await Employee.findById(x.employeeId).lean();
  if (!e) throw notFound('Employee');
  const lwd = x.actualLwd || x.lwd || x.proposedLwd;
  if (!lwd) throw unprocessable('Set the last working day first.');
  const settings = await getSettings();
  const rules = (await rulesFor(lwd)).rules;
  const revs = (await revisionsByEmployee([e._id])).get(String(e._id)) || [];
  const st = structureFor(rules, ctcAt(e.ctcPaise, revs, lwd), settings.payroll as any);

  // Last date already paid via locked payroll lines for this employee.
  const lockedLines = await PayrollLine.find({ employeeId: e._id, status: 'Locked' }, { period: 1 }).sort({ period: -1 }).limit(1).lean();
  const paidThrough = lockedLines[0] ? monthEnd(lockedLines[0].period) : addDays(e.doj, -1);
  const salaryFrom = addDays(paidThrough, 1) > e.doj ? addDays(paidThrough, 1) : e.doj;
  const months: any[] = [];
  const coverage: { from: string; to: string; period: string }[] = [];
  let salary = 0, deductions = 0;
  if (salaryFrom <= lwd) {
    for (let p = salaryFrom.slice(0, 7); p <= lwd.slice(0, 7); p = shiftMonth(p, 1)) {
      const r = await computeForEmployee({ ...(e as any), lwd }, p, { from: salaryFrom, to: lwd });
      if (!r) continue;
      const from = salaryFrom > `${p}-01` ? salaryFrom : `${p}-01`;
      const to = lwd < monthEnd(p) ? lwd : monthEnd(p);
      coverage.push({ period: p, from, to });
      months.push({ period: p, from, to, paidDays: r.line.paidDays, lopDays: r.line.lopDays, gross: r.line.grossPaise, deductions: r.line.deductions, total: r.line.totalDeductionsPaise });
      salary += r.line.grossPaise;
      deductions += r.line.totalDeductionsPaise;
    }
  }
  const bal = await balances(e._id, +lwd.slice(0, 4));
  const elDays = Math.max(0, bal.EL.balance ?? 0);
  const encashment = roundRupee((elDays * st.basic) / 26);
  const g = gratuityFor(rules, e.doj, lwd, st.basic);
  const served = Math.max(0, diffDays(x.submittedOn, lwd));
  const required = x.noticeDays ?? settings.noticeDays;
  const shortfall = x.type === 'Resignation' && !x.noticeWaived ? Math.max(0, required - served) : 0;
  const noticeRecovery = roundRupee((st.gross / 30) * shortfall);
  const claims = await Expense.find({ employeeId: e._id, status: 'Approved', 'payment.via': { $exists: false } }, { _id: 1, amountPaise: 1, reservedByRunId: 1 }).lean();
  const reimbursements = claims.reduce((s, c) => s + c.amountPaise, 0);
  const assets = await Asset.find({ assignedTo: e._id }).lean();
  const adj = (x as any).settlementAdjustments || {};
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
    exit: x,
    employee: { id: String(e._id), code: e.code, name: e.name, dept: e.dept, designation: e.designation, doj: e.doj },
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
    reimbursements: { claimIds: claims.map((c) => String(c._id)), amountPaise: reimbursements },
    adjustments: {
      arrearsPaise,
      incentivesPaise,
      advancesLoansPaise,
      assetRecoveryPaise,
      otherAdjustmentsPaise,
      otherAdjustmentsNote,
      noticeRecoveryOverridePaise: adj.noticeRecoveryOverridePaise,
    },
    pendingAssets: assets.map((a) => ({ id: String(a._id), code: a.code, type: a.type, serial: a.serial })),
    netPaise: net,
    structure: st,
    ruleNote: 'Calculated with configured statutory rules; verify before payment.',
  };
}

export async function settle(req: Request, exitId: string) {
  const c = ctx(req);
  const pv = await previewSettlement(exitId);
  if (pv.exit.status !== 'Approved') throw conflict('Only an approved separation can be settled.');
  const open = (pv.exit.tasks || []).filter((t: any) => !t.doneAt);
  if (open.length) throw unprocessable(`Clearance incomplete: ${open.map((t: any) => t.title).join(', ')}.`);
  if (pv.pendingAssets.length) throw unprocessable('Assets are still assigned to this employee.');
  if (pv.lwd > todayIST()) throw unprocessable('Settlement can be completed on or after the last working day.');
  const draft = await PayrollRun.findOne({ status: 'Draft', period: { $in: pv.salaryCoverage.map((s) => s.period) } }).lean();
  if (draft) throw unprocessable(`Payroll ${draft.period} is in draft and may include this employee. Lock or recalculate it after settlement.`);

  return withTxn(async (session) => {
    const snapshot = { ...pv, exit: undefined, settledAt: new Date().toISOString() };
    const now = new Date();
    const upd = await Exit.findOneAndUpdate(
      { _id: exitId, status: 'Approved', settlement: null },
      {
        status: 'Settled',
        approvalStatus: 'Approved',
        processStatus: 'Closed',
        settlement: snapshot,
        settledAt: now,
        settledBy: c.userId,
        'settlementPayment.status': 'Approved',
        'settlementPayment.approvedAt': now,
        'settlementPayment.approvedBy': c.userId,
        $push: {
          approvalHistory: {
            action: 'Full & Final Settlement Approved & Closed',
            by: c.userId,
            byName: c.displayName,
            role: c.role,
            at: now,
            note: `Net payable ${pv.netPaise} paise`,
            fromStatus: pv.exit.processStatus || 'F&F Pending',
            toStatus: 'Closed',
          },
        },
      },
      { session, returnDocument: 'after' },
    );
    if (!upd) throw conflict('This separation was already settled.');
    if (pv.reimbursements.claimIds.length) {
      const res = await Expense.updateMany(
        { _id: { $in: pv.reimbursements.claimIds }, status: 'Approved', 'payment.via': { $exists: false } },
        { status: 'Paid', payment: { via: 'settlement', ref: upd.code, at: new Date(), byUserId: c.userId }, reservedByRunId: null },
        { session },
      );
      if (res.modifiedCount !== pv.reimbursements.claimIds.length) throw conflict('A reimbursement was paid elsewhere. Refresh the settlement.');
    }
    await Employee.updateOne({ _id: pv.exit.employeeId }, { status: 'Exited', exitedAt: new Date(), lwd: pv.lwd }, { session });
    await User.updateOne({ employeeId: pv.exit.employeeId }, { status: 'disabled' }, { session });
    await audit(req, 'Exit settled', 'Exit', exitId, { netPaise: pv.netPaise }, session);
    return upd.toObject();
  }).then(async (r) => {
    const u = await User.findOne({ employeeId: pv.exit.employeeId }, { _id: 1 }).lean();
    if (u) await revokeAllSessions(u._id);
    return r;
  });
}
