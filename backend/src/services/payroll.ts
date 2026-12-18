import type { Request } from 'express';
import type { Types } from 'mongoose';
import { Employee, Exit, Expense, PayrollAdjustment, PayrollLine, PayrollRun } from '../models/index.js';
import { getSettings } from './settings.js';
import { loadCalendar } from './calendar.js';
import { dayInfos } from './dayStatus.js';
import { rulesFor } from './statutory.js';
import { revisionsByEmployee } from './compensation.js';
import { calculateLine, employmentWindow, type EmpForPay } from './payrollEngine.js';
import { withTxn } from './txn.js';
import { audit } from './audit.js';
import { conflict, notFound, unprocessable } from '../utils/errors.js';
import { eachDay, monthEnd, monthStart, todayIST } from '../utils/dates.js';
import { ctx } from '../middleware/context.js';

const LOCKED_MSG = 'This payroll run is locked. Locked payroll cannot be edited or recalculated; use a payroll adjustment instead.';

/** Dates already paid through a full-and-final settlement, per employee. */
async function settledDates(empIds: Types.ObjectId[], period: string) {
  const exits = await Exit.find({ employeeId: { $in: empIds }, status: 'Settled' }, { employeeId: 1, settlement: 1 }).lean();
  const map = new Map<string, Set<string>>();
  for (const x of exits) {
    const ranges: { from: string; to: string }[] = (x.settlement as any)?.salaryCoverage || [];
    for (const r of ranges) {
      const a = r.from > monthStart(period) ? r.from : monthStart(period);
      const b = r.to < monthEnd(period) ? r.to : monthEnd(period);
      if (a > b) continue;
      const k = String(x.employeeId);
      if (!map.has(k)) map.set(k, new Set());
      for (const d of eachDay(a, b)) map.get(k)!.add(d);
    }
  }
  return map;
}

export async function computeForEmployee(
  emp: EmpForPay,
  period: string,
  opts: {
    from?: string;
    to?: string;
    excluded?: Set<string>;
    reimbursementPaise?: number;
    adjustmentPaise?: number;
    preloaded?: {
      settings?: Awaited<ReturnType<typeof getSettings>>;
      rules?: Awaited<ReturnType<typeof rulesFor>>;
      cal?: Awaited<ReturnType<typeof loadCalendar>>;
      revs?: any[];
      priorLines?: any[];
    };
  } = {},
) {
  const settings = opts.preloaded?.settings ?? (await getSettings());
  const win = employmentWindow(emp, period);
  if (!win) return null;
  const from = opts.from && opts.from > win.from ? opts.from : win.from;
  const to = opts.to && opts.to < win.to ? opts.to : win.to;
  if (from > to) return null;
  const cal = opts.preloaded?.cal ?? (await loadCalendar(from, to, settings.weekendDays));
  const days = await dayInfos(emp._id, from, to, cal, todayIST());
  const rules = opts.preloaded?.rules ?? (await rulesFor(monthEnd(period)));
  const revs = opts.preloaded?.revs ?? ((await revisionsByEmployee([emp._id])).get(String(emp._id)) || []);
  const [py, pm] = period.split('-').map(Number);
  const fyStart = pm >= 4 ? `${py}-04` : `${py - 1}-04`;
  const hyStart = pm >= 4 && pm <= 9 ? `${py}-04` : pm >= 10 ? `${py}-10` : `${py - 1}-10`;
  const priorLines =
    opts.preloaded?.priorLines ??
    (await PayrollLine.find(
      { employeeId: emp._id, period: { $gte: fyStart, $lt: period } },
      { period: 1, grossPaise: 1, 'deductions.tds': 1 },
    ).lean());
  const halfYearPriorGrossPaise = priorLines
    .filter((l: any) => l.period >= hyStart)
    .reduce((s, l: any) => s + (l.grossPaise || 0), 0);
  const fyPriorGrossPaise = priorLines.reduce((s, l: any) => s + (l.grossPaise || 0), 0);
  const fyPriorTdsPaise = priorLines.reduce((s, l: any) => s + (l.deductions?.tds || 0), 0);

  const line = calculateLine({
    emp,
    period,
    from,
    to,
    days,
    excludedDates: opts.excluded,
    revisions: revs,
    rules: rules.rules,
    payroll: settings.payroll as any,
    reimbursementPaise: opts.reimbursementPaise || 0,
    adjustmentPaise: opts.adjustmentPaise || 0,
    halfYearPriorGrossPaise,
    fyPriorGrossPaise,
    fyPriorTdsPaise,
  });
  if (line.eligibleDays === 0) return null;
  return { line, rules };
}

/** Creates or recalculates a Draft run. Never touches a Locked run. */
export async function calculateRun(req: Request, period: string) {
  const c = ctx(req);
  const existing = await PayrollRun.findOne({ period, kind: 'Regular' });
  if (existing?.status === 'Locked') throw conflict(LOCKED_MSG);
  const later = await PayrollRun.findOne({ kind: 'Regular', status: 'Locked', period: { $gt: period } }).lean();
  if (later) throw unprocessable(`A later period (${later.period}) is already locked. Use adjustments for earlier periods.`);

  const a = monthStart(period);
  const b = monthEnd(period);
  const [py, pm] = period.split('-').map(Number);
  const fyStart = pm >= 4 ? `${py}-04` : `${py - 1}-04`;

  const [emps, settings, rules] = await Promise.all([
    Employee.find({ status: { $ne: 'Inactive' }, doj: { $lte: b }, $or: [{ lwd: '' }, { lwd: null }, { lwd: { $gte: a } }] }).lean() as unknown as Promise<EmpForPay[]>,
    getSettings(),
    rulesFor(b),
  ]);

  const run =
    existing ??
    (await PayrollRun.create({ period, kind: 'Regular', status: 'Draft', ruleSetId: rules.id ?? undefined, ruleSnapshot: { ...rules, rules: rules.rules } }));

  const empIds = emps.map((e) => e._id);
  const [excludedMap, cal, revsMap, allExps, allAdjs, allPriorLines] = await Promise.all([
    settledDates(empIds, period),
    loadCalendar(a, b, settings.weekendDays),
    revisionsByEmployee(empIds),
    Expense.find({ employeeId: { $in: empIds }, status: 'Approved', 'payment.via': { $exists: false }, reservedByRunId: { $in: [null, run._id] } }, { _id: 1, employeeId: 1, amountPaise: 1 }).lean(),
    PayrollAdjustment.find({ employeeId: { $in: empIds }, status: 'Pending' }, { employeeId: 1, amountPaise: 1 }).lean(),
    PayrollLine.find({ employeeId: { $in: empIds }, period: { $gte: fyStart, $lt: period } }, { employeeId: 1, period: 1, grossPaise: 1, 'deductions.tds': 1 }).lean(),
  ]);

  const expByEmp = new Map<string, any[]>();
  for (const x of allExps) {
    const k = String(x.employeeId);
    if (!expByEmp.has(k)) expByEmp.set(k, []);
    expByEmp.get(k)!.push(x);
  }
  const adjByEmp = new Map<string, any[]>();
  for (const x of allAdjs) {
    const k = String(x.employeeId);
    if (!adjByEmp.has(k)) adjByEmp.set(k, []);
    adjByEmp.get(k)!.push(x);
  }
  const priorByEmp = new Map<string, any[]>();
  for (const x of allPriorLines) {
    const k = String(x.employeeId);
    if (!priorByEmp.has(k)) priorByEmp.set(k, []);
    priorByEmp.get(k)!.push(x);
  }

  const computed = await Promise.all(
    emps.map(async (e) => {
      const k = String(e._id);
      const exps = expByEmp.get(k) || [];
      const adjs = adjByEmp.get(k) || [];
      const r = await computeForEmployee(e, period, {
        excluded: excludedMap.get(k),
        reimbursementPaise: exps.reduce((s, x) => s + x.amountPaise, 0),
        adjustmentPaise: adjs.reduce((s, x) => s + x.amountPaise, 0),
        preloaded: {
          settings,
          rules,
          cal,
          revs: revsMap.get(k) || [],
          priorLines: priorByEmp.get(k) || [],
        },
      });
      if (!r) return null;
      return {
        runId: run._id,
        period,
        status: 'Draft',
        employeeId: e._id,
        snapshot: { code: e.code, name: e.name, dept: e.dept, designation: e.designation, state: e.state, doj: e.doj, lwd: e.lwd || '', pan: e.pan || '', uan: e.uan || '', esic: e.esic || '', bankAccount: e.bankAccount || '', ifsc: e.ifsc || '', annualCtcPaise: r.line.structure.annualCtcPaise, structure: r.line.structure, adjustmentIds: adjs.map((x) => x._id) },
        ...r.line,
        expenseIds: exps.map((x) => x._id),
      };
    }),
  );
  const lines = computed.filter((l): l is NonNullable<typeof l> => l !== null);
  const totals = summarize(lines);
  // Commit atomically, and only while the run is still a Draft.
  await withTxn(async (session) => {
    const ok = await PayrollRun.findOneAndUpdate({ _id: run._id, status: 'Draft' }, { totals, calculatedAt: new Date(), calculatedBy: c.userId, ruleSetId: rules.id ?? undefined, ruleSnapshot: { ...rules } }, { session });
    if (!ok) throw conflict(LOCKED_MSG);
    await Expense.updateMany({ reservedByRunId: run._id, status: 'Approved' }, { reservedByRunId: null }, { session });
    const expIds = lines.flatMap((l) => l.expenseIds);
    if (expIds.length) {
      const res = await Expense.updateMany({ _id: { $in: expIds }, status: 'Approved', reservedByRunId: null }, { reservedByRunId: run._id }, { session });
      if (res.modifiedCount !== expIds.length) throw conflict('Reimbursements changed during calculation. Please recalculate.');
    }
    await PayrollLine.deleteMany({ runId: run._id }, { session });
    if (lines.length) await PayrollLine.insertMany(lines, { session });
  });
  await audit(req, existing ? 'Payroll recalculated' : 'Payroll calculated', 'PayrollRun', run._id, { period, employees: lines.length });
  return PayrollRun.findById(run._id).lean();
}

export function summarize(lines: any[]) {
  const t = { employees: lines.length, gross: 0, net: 0, reimbursements: 0, adjustments: 0, pf: 0, esi: 0, pt: 0, tds: 0, employerEpf: 0, employerEps: 0, employerEsi: 0 };
  for (const l of lines) {
    t.gross += l.grossPaise;
    t.net += l.netPaise;
    t.reimbursements += l.reimbursementPaise || 0;
    t.adjustments += l.earnings?.adjustment || 0;
    t.pf += l.deductions.pf;
    t.esi += l.deductions.esi;
    t.pt += l.deductions.pt;
    t.tds += l.deductions.tds;
    t.employerEpf += l.employer.epf;
    t.employerEps += l.employer.eps;
    t.employerEsi += l.employer.esi;
  }
  return t;
}

/**
 * Locks a Draft run atomically: run status, line status, exactly-once expense
 * payment and adjustment application all commit together or not at all.
 */
export async function lockRun(req: Request, runId: string) {
  const c = ctx(req);
  return withTxn(async (session) => {
    const run = await PayrollRun.findOneAndUpdate({ _id: runId, status: 'Draft' }, { status: 'Locked', lockedAt: new Date(), lockedBy: c.userId }, { session, returnDocument: 'after' });
    if (!run) {
      const r = await PayrollRun.findById(runId).session(session).lean();
      if (!r) throw notFound('Payroll run');
      throw conflict('This payroll run is already locked.');
    }
    const lines = await PayrollLine.find({ runId: run._id }).session(session);
    if (!lines.length) throw unprocessable('Nothing to lock: calculate the run first.');
    for (const l of lines) {
      if (l.expenseIds?.length) {
        const res = await Expense.updateMany(
          { _id: { $in: l.expenseIds }, status: 'Approved', 'payment.via': { $exists: false } },
          { status: 'Paid', payment: { via: 'payroll', ref: `${run.period}`, at: new Date(), byUserId: c.userId }, reservedByRunId: null },
          { session },
        );
        if (res.modifiedCount !== l.expenseIds.length) throw conflict('A reimbursement in this run was already paid or changed. Recalculate the run before locking.');
      }
      const adjIds = (l.snapshot as any)?.adjustmentIds || [];
      if (adjIds.length) {
        const res = await PayrollAdjustment.updateMany({ _id: { $in: adjIds }, status: 'Pending' }, { status: 'Applied', appliedRunId: run._id }, { session });
        if (res.modifiedCount !== adjIds.length) throw conflict('A payroll adjustment changed. Recalculate the run before locking.');
      }
    }
    await PayrollLine.updateMany({ runId: run._id }, { status: 'Locked' }, { session });
    await audit(req, 'Payroll locked', 'PayrollRun', run._id, { period: run.period, employees: lines.length }, session);
    return run.toObject();
  });
}
