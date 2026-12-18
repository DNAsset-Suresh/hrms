import type { Request } from 'express';
import { and, eq, gt, gte, inArray, isNull, lt, lte, ne, or } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { employees, exits, expenses, payrollAdjustments, payrollLineExpenses, payrollLines, payrollRuns } from '../db/schema/index.js';
import { fromDbDate, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { eachDay, monthEnd, monthStart, todayIST } from '../utils/dates.js';
import { conflict, notFound, unprocessable } from '../utils/errors.js';
import { audit } from './audit.js';
import { loadCalendar } from './calendar.js';
import { revisionsByEmployee } from './compensation.js';
import { dayInfos } from './dayStatus.js';
import { calculateLine, employmentWindow, type EmpForPay } from './payrollEngine.js';
import { getSettings } from './settings.js';
import { rulesFor } from './statutory.js';
import { withTxn } from './txn.js';

const LOCKED_MSG = 'This payroll run is locked. Locked payroll cannot be edited or recalculated; use a payroll adjustment instead.';

/** Dates already paid through a full-and-final settlement, per employee. */
async function settledDates(empIds: string[], period: string) {
  if (!empIds.length) return new Map<string, Set<string>>();
  const db = getDb();
  const exitRows = await db
    .select({ employeeId: exits.employeeId, settlement: exits.settlement })
    .from(exits)
    .where(and(inArray(exits.employeeId, empIds), eq(exits.status, 'Settled')));
  const map = new Map<string, Set<string>>();
  for (const x of exitRows) {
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
  const db = getDb();
  const empId = emp.id ?? emp._id!;
  const empNormalized: EmpForPay = {
    ...emp,
    id: empId,
    doj: fromDbDate(emp.doj),
    lwd: emp.lwd ? fromDbDate(emp.lwd) : null,
  };
  const settings = opts.preloaded?.settings ?? (await getSettings());
  const win = employmentWindow(empNormalized, period);
  if (!win) return null;
  const from = opts.from && opts.from > win.from ? opts.from : win.from;
  const to = opts.to && opts.to < win.to ? opts.to : win.to;
  if (from > to) return null;
  const cal = opts.preloaded?.cal ?? (await loadCalendar(from, to, settings.weekendDays));
  const days = await dayInfos(empId, from, to, cal, todayIST());
  const rules = opts.preloaded?.rules ?? (await rulesFor(monthEnd(period)));
  const revs = opts.preloaded?.revs ?? ((await revisionsByEmployee([empId])).get(empId) || []);
  const [py, pm] = period.split('-').map(Number);
  const fyStart = pm >= 4 ? `${py}-04` : `${py - 1}-04`;
  const hyStart = pm >= 4 && pm <= 9 ? `${py}-04` : pm >= 10 ? `${py}-10` : `${py - 1}-10`;
  const priorLines =
    opts.preloaded?.priorLines ??
    (await db
      .select({
        period: payrollLines.period,
        grossPaise: payrollLines.grossPaise,
        deductions: payrollLines.deductions,
      })
      .from(payrollLines)
      .where(and(eq(payrollLines.employeeId, empId), gte(payrollLines.period, fyStart), lt(payrollLines.period, period))));
  const halfYearPriorGrossPaise = priorLines
    .filter((l: any) => l.period >= hyStart)
    .reduce((s, l: any) => s + (l.grossPaise || 0), 0);
  const fyPriorGrossPaise = priorLines.reduce((s, l: any) => s + (l.grossPaise || 0), 0);
  const fyPriorTdsPaise = priorLines.reduce((s, l: any) => s + (l.deductions?.tds || 0), 0);

  const line = calculateLine({
    emp: empNormalized,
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
  const db = getDb();
  const [existing] = await db
    .select()
    .from(payrollRuns)
    .where(and(eq(payrollRuns.period, period), eq(payrollRuns.kind, 'Regular')))
    .limit(1);
  if (existing?.status === 'Locked') throw conflict(LOCKED_MSG);

  const [later] = await db
    .select({ period: payrollRuns.period })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.kind, 'Regular'), eq(payrollRuns.status, 'Locked'), gt(payrollRuns.period, period)))
    .limit(1);
  if (later) throw unprocessable(`A later period (${later.period}) is already locked. Use adjustments for earlier periods.`);

  const a = monthStart(period);
  const b = monthEnd(period);
  const [py, pm] = period.split('-').map(Number);
  const fyStart = pm >= 4 ? `${py}-04` : `${py - 1}-04`;

  const [emps, settings, rules] = await Promise.all([
    db
      .select()
      .from(employees)
      .where(and(ne(employees.status, 'Inactive'), lte(employees.doj, b), or(isNull(employees.lwd), gte(employees.lwd, a)))),
    getSettings(),
    rulesFor(b),
  ]);

  const run =
    existing ??
    (
      await db
        .insert(payrollRuns)
        .values({
          period,
          kind: 'Regular',
          status: 'Draft',
          ruleSetId: rules.id ?? null,
          ruleSnapshot: { ...rules, rules: rules.rules },
        })
        .returning()
    )[0];

  const empIds = emps.map((e) => e.id);
  const [excludedMap, cal, revsMap, allExps, allAdjs, allPriorLines] = await Promise.all([
    settledDates(empIds, period),
    loadCalendar(a, b, settings.weekendDays),
    revisionsByEmployee(empIds),
    empIds.length
      ? db
          .select({ id: expenses.id, employeeId: expenses.employeeId, amountPaise: expenses.amountPaise })
          .from(expenses)
          .where(
            and(
              inArray(expenses.employeeId, empIds),
              eq(expenses.status, 'Approved'),
              isNull(expenses.paymentVia),
              or(isNull(expenses.reservedByRunId), eq(expenses.reservedByRunId, run.id)),
            ),
          )
      : [],
    empIds.length
      ? db
          .select({ id: payrollAdjustments.id, employeeId: payrollAdjustments.employeeId, amountPaise: payrollAdjustments.amountPaise })
          .from(payrollAdjustments)
          .where(and(inArray(payrollAdjustments.employeeId, empIds), eq(payrollAdjustments.status, 'Pending')))
      : [],
    empIds.length
      ? db
          .select({
            employeeId: payrollLines.employeeId,
            period: payrollLines.period,
            grossPaise: payrollLines.grossPaise,
            deductions: payrollLines.deductions,
          })
          .from(payrollLines)
          .where(and(inArray(payrollLines.employeeId, empIds), gte(payrollLines.period, fyStart), lt(payrollLines.period, period)))
      : [],
  ]);

  const expByEmp = new Map<string, typeof allExps>();
  for (const x of allExps) {
    const list = expByEmp.get(x.employeeId) || [];
    list.push(x);
    expByEmp.set(x.employeeId, list);
  }
  const adjByEmp = new Map<string, typeof allAdjs>();
  for (const x of allAdjs) {
    const list = adjByEmp.get(x.employeeId) || [];
    list.push(x);
    adjByEmp.set(x.employeeId, list);
  }
  const priorByEmp = new Map<string, typeof allPriorLines>();
  for (const x of allPriorLines) {
    const list = priorByEmp.get(x.employeeId) || [];
    list.push(x);
    priorByEmp.set(x.employeeId, list);
  }

  const computed = await Promise.all(
    emps.map(async (e) => {
      const k = e.id;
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
        row: {
          runId: run.id,
          period,
          kind: 'Regular',
          status: 'Draft',
          employeeId: e.id,
          snapshot: {
            code: e.code,
            name: e.name,
            dept: e.dept,
            designation: e.designation,
            state: e.state,
            doj: fromDbDate(e.doj),
            lwd: fromDbDate(e.lwd),
            pan: e.pan || '',
            uan: e.uan || '',
            esic: e.esic || '',
            bankAccount: e.bankAccount || '',
            ifsc: e.ifsc || '',
            annualCtcPaise: r.line.structure.annualCtcPaise,
            structure: r.line.structure,
            adjustmentIds: adjs.map((x) => x.id),
          },
          daysInPeriod: r.line.daysInPeriod,
          eligibleDays: r.line.eligibleDays,
          lopDays: r.line.lopDays,
          paidDays: r.line.paidDays,
          earnings: r.line.earnings,
          grossPaise: r.line.grossPaise,
          reimbursementPaise: r.line.reimbursementPaise,
          deductions: r.line.deductions,
          employer: r.line.employer,
          totalDeductionsPaise: r.line.totalDeductionsPaise,
          netPaise: r.line.netPaise,
          warnings: r.line.warnings,
        },
        expenseIds: exps.map((x) => x.id),
      };
    }),
  );

  const valid = computed.filter((l): l is NonNullable<typeof l> => l !== null);
  const lines = valid.map((v) => v.row);
  const totals = summarize(lines);

  // Commit atomically, and only while the run is still a Draft.
  await withTxn(async (tx) => {
    const [ok] = await tx
      .update(payrollRuns)
      .set({
        totals,
        calculatedAt: new Date(),
        calculatedBy: c.userId,
        ruleSetId: rules.id ?? null,
        ruleSnapshot: { ...rules },
        updatedAt: new Date(),
      })
      .where(and(eq(payrollRuns.id, run.id), eq(payrollRuns.status, 'Draft')))
      .returning({ id: payrollRuns.id });
    if (!ok) throw conflict(LOCKED_MSG);

    await tx
      .update(expenses)
      .set({ reservedByRunId: null, updatedAt: new Date() })
      .where(and(eq(expenses.reservedByRunId, run.id), eq(expenses.status, 'Approved')));

    const allExpIds = valid.flatMap((v) => v.expenseIds);
    if (allExpIds.length) {
      const updatedExps = await tx
        .update(expenses)
        .set({ reservedByRunId: run.id, updatedAt: new Date() })
        .where(and(inArray(expenses.id, allExpIds), eq(expenses.status, 'Approved'), isNull(expenses.reservedByRunId)))
        .returning({ id: expenses.id });
      if (updatedExps.length !== allExpIds.length) {
        throw conflict('Reimbursements changed during calculation. Please recalculate.');
      }
    }

    await tx.delete(payrollLines).where(eq(payrollLines.runId, run.id));
    if (valid.length) {
      const inserted = await tx
        .insert(payrollLines)
        .values(lines)
        .returning({ id: payrollLines.id, employeeId: payrollLines.employeeId });
      const lineIdByEmp = new Map(inserted.map((r) => [r.employeeId, r.id]));
      const linkRows: { payrollLineId: string; expenseId: string }[] = [];
      for (const v of valid) {
        const lid = lineIdByEmp.get(v.row.employeeId);
        if (!lid || !v.expenseIds.length) continue;
        for (const eid of v.expenseIds) {
          linkRows.push({ payrollLineId: lid, expenseId: eid });
        }
      }
      if (linkRows.length) await tx.insert(payrollLineExpenses).values(linkRows);
    }
  });

  await audit(req, existing ? 'Payroll recalculated' : 'Payroll calculated', 'PayrollRun', run.id, { period, employees: lines.length });
  const [saved] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, run.id)).limit(1);
  return saved ? withId(saved) : null;
}

export function summarize(lines: any[]) {
  const t = { employees: lines.length, gross: 0, net: 0, reimbursements: 0, adjustments: 0, pf: 0, esi: 0, pt: 0, tds: 0, employerEpf: 0, employerEps: 0, employerEsi: 0 };
  for (const l of lines) {
    t.gross += l.grossPaise || 0;
    t.net += l.netPaise || 0;
    t.reimbursements += l.reimbursementPaise || 0;
    t.adjustments += l.earnings?.adjustment || 0;
    t.pf += l.deductions?.pf || 0;
    t.esi += l.deductions?.esi || 0;
    t.pt += l.deductions?.pt || 0;
    t.tds += l.deductions?.tds || 0;
    t.employerEpf += l.employer?.epf || 0;
    t.employerEps += l.employer?.eps || 0;
    t.employerEsi += l.employer?.esi || 0;
  }
  return t;
}

/**
 * Locks a Draft run atomically: run status, line status, exactly-once expense
 * payment and adjustment application all commit together or not at all.
 */
export async function lockRun(req: Request, runId: string) {
  const c = ctx(req);
  return withTxn(async (tx) => {
    const now = new Date();
    const [run] = await tx
      .update(payrollRuns)
      .set({ status: 'Locked', lockedAt: now, lockedBy: c.userId, updatedAt: now })
      .where(and(eq(payrollRuns.id, runId), eq(payrollRuns.status, 'Draft')))
      .returning();
    if (!run) {
      const [r] = await tx.select({ id: payrollRuns.id }).from(payrollRuns).where(eq(payrollRuns.id, runId)).limit(1);
      if (!r) throw notFound('Payroll run');
      throw conflict('This payroll run is already locked.');
    }

    const lines = await tx.select().from(payrollLines).where(eq(payrollLines.runId, run.id));
    if (!lines.length) throw unprocessable('Nothing to lock: calculate the run first.');

    const lineIds = lines.map((l) => l.id);
    const expenseLinks = await tx
      .select()
      .from(payrollLineExpenses)
      .where(inArray(payrollLineExpenses.payrollLineId, lineIds));
    const expByLine = new Map<string, string[]>();
    for (const link of expenseLinks) {
      const list = expByLine.get(link.payrollLineId) || [];
      list.push(link.expenseId);
      expByLine.set(link.payrollLineId, list);
    }

    for (const l of lines) {
      const expIds = expByLine.get(l.id) || [];
      if (expIds.length) {
        const updatedExps = await tx
          .update(expenses)
          .set({
            status: 'Paid',
            paymentVia: 'payroll',
            paymentRef: `${run.period}`,
            paymentAt: now,
            paymentByUserId: c.userId,
            reservedByRunId: null,
            updatedAt: now,
          })
          .where(and(inArray(expenses.id, expIds), eq(expenses.status, 'Approved'), isNull(expenses.paymentVia)))
          .returning({ id: expenses.id });
        if (updatedExps.length !== expIds.length) {
          throw conflict('A reimbursement in this run was already paid or changed. Recalculate the run before locking.');
        }
      }

      const adjIds: string[] = (l.snapshot as any)?.adjustmentIds || [];
      if (adjIds.length) {
        const updatedAdjs = await tx
          .update(payrollAdjustments)
          .set({ status: 'Applied', appliedRunId: run.id, updatedAt: now })
          .where(and(inArray(payrollAdjustments.id, adjIds), eq(payrollAdjustments.status, 'Pending')))
          .returning({ id: payrollAdjustments.id });
        if (updatedAdjs.length !== adjIds.length) {
          throw conflict('A payroll adjustment changed. Recalculate the run before locking.');
        }
      }
    }

    await tx.update(payrollLines).set({ status: 'Locked', updatedAt: now }).where(eq(payrollLines.runId, run.id));
    await audit(req, 'Payroll locked', 'PayrollRun', run.id, { period: run.period, employees: lines.length }, tx);
    return withId(run);
  });
}
