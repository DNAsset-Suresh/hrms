import type { Request } from 'express';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { employees, payrollLines, payrollRunApprovalHistory, payrollRuns } from '../db/schema/index.js';
import { withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { daysInMonth, monthEnd } from '../utils/dates.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';
import { roundRupee } from '../utils/money.js';
import { audit } from './audit.js';
import { ctcAt, revisionsByEmployee } from './compensation.js';
import { computeForEmployee } from './payroll.js';
import { type EmpForPay } from './payrollEngine.js';
import { getSettings } from './settings.js';
import { esiFor, monthlyTdsFor, pfFor, professionalTax, rulesFor, structureFor } from './statutory.js';
import { withTxn } from './txn.js';

export const OFFCYCLE_TYPES = [
  'Missed Salary',
  'Pending Salary',
  'Arrears',
  'Correction',
  'Retroactive',
  'Final Settlement',
  'Other',
] as const;

export const SUPPLEMENTAL_TYPES = [
  'Performance Bonus',
  'Festival Bonus',
  'Sales Commission',
  'Employee Incentive',
  'Referral Bonus',
  'Special Reward',
  'One-time Allowance',
  'Other',
] as const;

const ACTIVE_OR_PAID = ['Pending Approval', 'Approved', 'Processing', 'Paid', 'Locked'] as const;

function nextCode(prefix: 'OC' | 'SUP', period: string) {
  const ym = period.replace('-', '');
  const rand = Math.floor(100 + Math.random() * 900);
  return `${prefix}-${ym}-${rand}`;
}

async function getPriorStatsForPeriod(employeeId: string, period: string) {
  const db = getDb();
  const lines = await db
    .select()
    .from(payrollLines)
    .where(and(eq(payrollLines.employeeId, employeeId), eq(payrollLines.period, period), inArray(payrollLines.status, [...ACTIVE_OR_PAID])));
  const regularLine = lines.find((l) => !l.kind || l.kind === 'Regular');
  const offcycleLines = lines.filter((l) => l.kind === 'Off-cycle');
  const offcyclePaidPaise = offcycleLines.reduce((s, l) => s + (l.netPaise || 0), 0);
  return {
    regularPaid: !!regularLine,
    regularNetPaise: regularLine?.netPaise || 0,
    regularGrossPaise: regularLine?.grossPaise || 0,
    offcyclePaidPaise,
    offcycleCount: offcycleLines.length,
  };
}

function empTaxProfile(emp: EmpForPay) {
  return (
    emp.taxProfile ?? {
      regime: (emp.taxRegime === 'Old' ? 'Old' : 'New') as 'New' | 'Old',
      declaredDeductionsPaise: emp.taxDeclaredDeductionsPaise ?? 0,
    }
  );
}

export async function previewOffcycle(input: {
  employeeId: string;
  period: string;
  paymentType: string;
  basicPaise?: number;
  allowancesPaise?: number;
  extraDeductionsPaise?: number;
  applyStatutory?: boolean;
}) {
  const db = getDb();
  const [empRow] = await db.select().from(employees).where(eq(employees.id, input.employeeId)).limit(1);
  if (!empRow) throw notFound('Employee');
  const emp = empRow as unknown as EmpForPay;
  const [settings, rules, prior, revsMap] = await Promise.all([
    getSettings(),
    rulesFor(monthEnd(input.period)),
    getPriorStatsForPeriod(emp.id, input.period),
    revisionsByEmployee([emp.id]),
  ]);

  const computed = await computeForEmployee(emp, input.period, {
    preloaded: { settings, rules, revs: revsMap.get(emp.id) || [] },
  });
  const baseLine = computed?.line;
  const fullMonth = structureFor(
    rules.rules,
    ctcAt(emp.ctcPaise, revsMap.get(emp.id) || [], monthEnd(input.period)),
    settings.payroll as any,
  );

  const defaultBasic = baseLine?.earnings?.basic ?? fullMonth.basic;
  const defaultAllowances = baseLine ? baseLine.earnings.hra + baseLine.earnings.special : fullMonth.hra + fullMonth.special;

  const basic = input.basicPaise !== undefined ? roundRupee(input.basicPaise) : defaultBasic;
  const allowances = input.allowancesPaise !== undefined ? roundRupee(input.allowancesPaise) : defaultAllowances;
  const gross = Math.max(0, basic + allowances);

  const hra = defaultAllowances > 0 ? Math.round((allowances * (baseLine?.earnings?.hra ?? fullMonth.hra)) / defaultAllowances) : 0;
  const special = allowances - hra;

  const useStatutory = input.applyStatutory !== false;
  const [, pm] = input.period.split('-').map(Number);
  const pf = useStatutory ? pfFor(rules.rules, basic).employee : 0;
  const esi = useStatutory ? esiFor(rules.rules, fullMonth.gross, gross).employee : 0;
  const pt = useStatutory && gross > 0 ? professionalTax(rules.rules, emp.state, gross, pm, gross) : 0;
  const tds =
    useStatutory && gross > 0
      ? monthlyTdsFor({
          rules: rules.rules,
          projectedAnnualGrossPaise: fullMonth.gross * 12,
          month: pm,
          tdsDeductedYtdPaise: 0,
          taxProfile: empTaxProfile(emp),
        })
      : 0;
  const extraDed = Math.max(0, roundRupee(input.extraDeductionsPaise || 0));
  const totalDeductions = pf + esi + pt + tds + extraDed;
  const net = Math.max(0, gross - totalDeductions);

  const expectedFullNet = baseLine?.netPaise ?? Math.max(0, fullMonth.gross - pfFor(rules.rules, fullMonth.basic).employee);
  const alreadyCovered = prior.regularNetPaise + prior.offcyclePaidPaise;
  const remainingBalancePaise = Math.max(0, expectedFullNet - alreadyCovered - net);

  const warnings: string[] = [];
  if (prior.regularPaid && (input.paymentType === 'Missed Salary' || input.paymentType === 'Pending Salary')) {
    warnings.push(`Regular payroll for ${input.period} is already locked/paid (Net ₹${Math.round(prior.regularNetPaise / 100)}).`);
  }
  if (!rules.verified) {
    warnings.push('Statutory rules are unverified; PF/ESI remain disabled unless configured.');
  }

  return {
    employee: { id: emp.id, code: emp.code, name: emp.name, dept: emp.dept, designation: emp.designation, state: emp.state },
    period: input.period,
    prior,
    daysInPeriod: baseLine?.daysInPeriod ?? daysInMonth(Number(input.period.slice(0, 4)), pm),
    eligibleDays: baseLine?.eligibleDays ?? daysInMonth(Number(input.period.slice(0, 4)), pm),
    lopDays: baseLine?.lopDays ?? 0,
    paidDays: baseLine?.paidDays ?? daysInMonth(Number(input.period.slice(0, 4)), pm),
    earnings: { basic, hra, special, adjustment: 0 },
    grossPaise: gross,
    deductions: { pf, esi, pt, tds, extra: extraDed },
    employer: baseLine?.employer ?? { pfWage: 0, epf: 0, eps: 0, esi: 0 },
    totalDeductionsPaise: totalDeductions,
    netPaise: net,
    remainingBalancePaise,
    warnings,
    rules,
  };
}

export async function createOffcycleRun(
  req: Request,
  input: {
    employeeId: string;
    period: string;
    paymentType: string;
    paymentDate: string;
    basicPaise?: number;
    allowancesPaise?: number;
    extraDeductionsPaise?: number;
    applyStatutory?: boolean;
    reason: string;
    hrNotes?: string;
    submitForApproval?: boolean;
  },
) {
  const c = ctx(req);
  const db = getDb();
  const [empRow] = await db.select().from(employees).where(eq(employees.id, input.employeeId)).limit(1);
  if (!empRow) throw notFound('Employee');

  const prior = await getPriorStatsForPeriod(empRow.id, input.period);
  if (prior.regularPaid && input.paymentType === 'Missed Salary') {
    throw conflict(`Cannot create a Missed Salary payment: Regular payroll for ${input.period} was already processed for ${empRow.name}. Use Arrears or Correction instead.`);
  }

  const [dup] = await db
    .select({ runCode: payrollRuns.runCode, period: payrollRuns.period })
    .from(payrollLines)
    .innerJoin(payrollRuns, eq(payrollLines.runId, payrollRuns.id))
    .where(
      and(
        eq(payrollRuns.kind, 'Off-cycle'),
        eq(payrollRuns.period, input.period),
        eq(payrollRuns.paymentType, input.paymentType),
        inArray(payrollRuns.status, [...ACTIVE_OR_PAID]),
        eq(payrollLines.employeeId, empRow.id),
      ),
    )
    .limit(1);
  if (dup) {
    throw conflict(`An active or paid ${input.paymentType} off-cycle run (${dup.runCode || dup.period}) already exists for ${empRow.name} in ${input.period}.`);
  }

  const prev = await previewOffcycle(input);
  if (prev.grossPaise <= 0) throw badRequest('Gross earnings must be greater than zero.');

  const initialStatus = input.submitForApproval ? 'Pending Approval' : 'Draft';
  const runCode = nextCode('OC', input.period);
  const amountMode = input.basicPaise !== undefined || input.allowancesPaise !== undefined ? 'Partial' : 'Full';
  const title = `${input.paymentType} · ${empRow.name}`;

  return withTxn(async (tx) => {
    const now = new Date();
    const [run] = await tx
      .insert(payrollRuns)
      .values({
        period: input.period,
        kind: 'Off-cycle',
        status: initialStatus,
        runCode,
        title,
        paymentType: input.paymentType,
        paymentDate: input.paymentDate,
        amountMode,
        reason: input.reason,
        hrNotes: input.hrNotes || '',
        ruleSetId: prev.rules.id ?? null,
        ruleSnapshot: prev.rules.rules,
        totals: {
          employees: 1,
          gross: prev.grossPaise,
          deductions: prev.totalDeductionsPaise,
          net: prev.netPaise,
          reimbursements: 0,
        },
        calculatedAt: now,
        calculatedBy: c.userId,
      })
      .returning();

    const [hist] = await tx
      .insert(payrollRunApprovalHistory)
      .values({
        runId: run.id,
        action: input.submitForApproval ? 'Submitted for Approval' : 'Created Draft',
        byUserId: c.userId,
        byName: c.displayName,
        at: now,
        note: input.reason,
      })
      .returning();

    await tx.insert(payrollLines).values({
      runId: run.id,
      period: input.period,
      kind: 'Off-cycle',
      runCode,
      title: run.title,
      paymentType: input.paymentType,
      paymentDate: input.paymentDate,
      amountMode: run.amountMode,
      outstandingBalancePaise: prev.remainingBalancePaise,
      status: initialStatus,
      employeeId: empRow.id,
      snapshot: {
        code: empRow.code,
        name: empRow.name,
        dept: empRow.dept,
        designation: empRow.designation,
        state: empRow.state,
        pan: empRow.pan || '',
        uan: empRow.uan || '',
        esic: empRow.esic || '',
        bankAccount: empRow.bankAccount || '',
        ifsc: empRow.ifsc || '',
      },
      daysInPeriod: prev.daysInPeriod,
      eligibleDays: prev.eligibleDays,
      lopDays: prev.lopDays,
      paidDays: prev.paidDays,
      earnings: prev.earnings,
      grossPaise: prev.grossPaise,
      reimbursementPaise: 0,
      deductions: prev.deductions,
      employer: prev.employer,
      totalDeductionsPaise: prev.totalDeductionsPaise,
      netPaise: prev.netPaise,
      warnings: prev.warnings,
    });

    await audit(req, 'Off-cycle payroll created', 'PayrollRun', run.id, {
      runCode,
      employeeId: empRow.id,
      period: input.period,
      paymentType: input.paymentType,
      netPaise: prev.netPaise,
      status: initialStatus,
    }, tx);

    return { ...withId(run), approvalHistory: [withId(hist)] };
  });
}

export async function previewSupplemental(input: {
  employeeIds: string[];
  period: string;
  earningType: string;
  amountType: 'Fixed' | 'Percentage';
  amountValue: number;
  extraDeductionsPaise?: number;
  applyTds?: boolean;
}) {
  if (!input.employeeIds.length) throw badRequest('Select at least one employee.');
  const db = getDb();
  const emps = (await db
    .select()
    .from(employees)
    .where(and(inArray(employees.id, input.employeeIds), ne(employees.status, 'Exited')))) as unknown as EmpForPay[];
  if (!emps.length) throw badRequest('No eligible employees found.');

  const [settings, rules, revsMap] = await Promise.all([
    getSettings(),
    rulesFor(monthEnd(input.period)),
    revisionsByEmployee(emps.map((e) => e.id)),
  ]);
  const [, pm] = input.period.split('-').map(Number);

  const lines = emps.map((emp) => {
    const fullMonth = structureFor(
      rules.rules,
      ctcAt(emp.ctcPaise, revsMap.get(emp.id) || [], monthEnd(input.period)),
      settings.payroll as any,
    );
    const gross =
      input.amountType === 'Percentage'
        ? roundRupee((fullMonth.gross * input.amountValue) / 100)
        : roundRupee(input.amountValue * 100);
    const taxProfile = empTaxProfile(emp);
    const tds =
      input.applyTds !== false && gross > 0
        ? Math.max(
            0,
            monthlyTdsFor({
              rules: rules.rules,
              projectedAnnualGrossPaise: fullMonth.gross * 12 + gross,
              month: pm,
              tdsDeductedYtdPaise: 0,
              taxProfile,
            }) -
              monthlyTdsFor({
                rules: rules.rules,
                projectedAnnualGrossPaise: fullMonth.gross * 12,
                month: pm,
                tdsDeductedYtdPaise: 0,
                taxProfile,
              }),
          )
        : 0;
    const extraDed = Math.max(0, roundRupee(input.extraDeductionsPaise || 0));
    const totalDeductions = tds + extraDed;
    const net = Math.max(0, gross - totalDeductions);
    return {
      employeeId: emp.id,
      emp,
      grossPaise: gross,
      deductions: { pf: 0, esi: 0, pt: 0, tds, extra: extraDed },
      totalDeductionsPaise: totalDeductions,
      netPaise: net,
    };
  });

  return {
    period: input.period,
    earningType: input.earningType,
    amountType: input.amountType,
    amountValue: input.amountValue,
    rules,
    lines: lines.map((l) => ({
      employeeId: l.employeeId,
      code: l.emp.code,
      name: l.emp.name,
      dept: l.emp.dept,
      designation: l.emp.designation,
      grossPaise: l.grossPaise,
      deductions: l.deductions,
      totalDeductionsPaise: l.totalDeductionsPaise,
      netPaise: l.netPaise,
    })),
    rawLines: lines,
    totals: {
      employees: lines.length,
      gross: lines.reduce((s, l) => s + l.grossPaise, 0),
      deductions: lines.reduce((s, l) => s + l.totalDeductionsPaise, 0),
      net: lines.reduce((s, l) => s + l.netPaise, 0),
    },
  };
}

export async function createSupplementalRun(
  req: Request,
  input: {
    title: string;
    earningType: string;
    employeeIds: string[];
    period: string;
    paymentDate: string;
    amountType: 'Fixed' | 'Percentage';
    amountValue: number;
    extraDeductionsPaise?: number;
    applyTds?: boolean;
    reason: string;
    hrNotes?: string;
    submitForApproval?: boolean;
  },
) {
  const c = ctx(req);
  const db = getDb();
  const prev = await previewSupplemental(input);

  const empIds = prev.rawLines.map((l) => l.emp.id);
  if (empIds.length) {
    const [dupLine] = await db
      .select({ snapshot: payrollLines.snapshot })
      .from(payrollLines)
      .innerJoin(payrollRuns, eq(payrollLines.runId, payrollRuns.id))
      .where(
        and(
          eq(payrollRuns.kind, 'Supplemental'),
          eq(payrollRuns.period, input.period),
          eq(payrollRuns.paymentType, input.earningType),
          inArray(payrollRuns.status, [...ACTIVE_OR_PAID]),
          inArray(payrollLines.employeeId, empIds),
        ),
      )
      .limit(1);
    if (dupLine) {
      throw conflict(`A ${input.earningType} supplemental payment already exists for ${(dupLine.snapshot as any)?.name || 'an employee'} in ${input.period}.`);
    }
  }

  const initialStatus = input.submitForApproval ? 'Pending Approval' : 'Draft';
  const runCode = nextCode('SUP', input.period);

  return withTxn(async (tx) => {
    const now = new Date();
    const [run] = await tx
      .insert(payrollRuns)
      .values({
        period: input.period,
        kind: 'Supplemental',
        status: initialStatus,
        runCode,
        title: input.title,
        paymentType: input.earningType,
        paymentDate: input.paymentDate,
        amountMode: input.amountType,
        reason: input.reason,
        hrNotes: input.hrNotes || '',
        ruleSetId: prev.rules.id ?? null,
        ruleSnapshot: prev.rules.rules,
        totals: {
          employees: prev.totals.employees,
          gross: prev.totals.gross,
          deductions: prev.totals.deductions,
          net: prev.totals.net,
          reimbursements: 0,
        },
        calculatedAt: now,
        calculatedBy: c.userId,
      })
      .returning();

    const [hist] = await tx
      .insert(payrollRunApprovalHistory)
      .values({
        runId: run.id,
        action: input.submitForApproval ? 'Submitted for Approval' : 'Created Draft',
        byUserId: c.userId,
        byName: c.displayName,
        at: now,
        note: input.reason,
      })
      .returning();

    if (prev.rawLines.length) {
      await tx.insert(payrollLines).values(
        prev.rawLines.map((l) => ({
          runId: run.id,
          period: input.period,
          kind: 'Supplemental',
          runCode,
          title: input.title,
          paymentType: input.earningType,
          paymentDate: input.paymentDate,
          amountMode: input.amountType,
          status: initialStatus,
          employeeId: l.emp.id,
          snapshot: {
            code: l.emp.code,
            name: l.emp.name,
            dept: l.emp.dept,
            designation: l.emp.designation,
            state: l.emp.state,
            pan: l.emp.pan || '',
            uan: l.emp.uan || '',
            esic: l.emp.esic || '',
            bankAccount: l.emp.bankAccount || '',
            ifsc: l.emp.ifsc || '',
          },
          daysInPeriod: 0,
          eligibleDays: 0,
          lopDays: 0,
          paidDays: 0,
          earnings: { basic: 0, hra: 0, special: 0, bonus: l.grossPaise },
          grossPaise: l.grossPaise,
          reimbursementPaise: 0,
          deductions: l.deductions,
          employer: { pfWage: 0, epf: 0, eps: 0, esi: 0 },
          totalDeductionsPaise: l.totalDeductionsPaise,
          netPaise: l.netPaise,
          warnings: [],
        })),
      );
    }

    await audit(req, 'Supplemental payroll created', 'PayrollRun', run.id, {
      runCode,
      title: input.title,
      earningType: input.earningType,
      period: input.period,
      employees: prev.totals.employees,
      netPaise: prev.totals.net,
      status: initialStatus,
    }, tx);

    return { ...withId(run), approvalHistory: [withId(hist)] };
  });
}

export async function transitionSpecialRun(
  req: Request,
  id: string,
  action: 'submit' | 'approve' | 'reject' | 'process',
  opts: { note?: string; paymentRef?: string; paymentDate?: string; simulateFail?: boolean } = {},
) {
  const c = ctx(req);
  return withTxn(async (tx) => {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.id, id), inArray(payrollRuns.kind, ['Off-cycle', 'Supplemental'])))
      .limit(1);
    if (!run) throw notFound('Payroll run');

    const now = new Date();
    const runPatch: Partial<typeof payrollRuns.$inferInsert> = { updatedAt: now };
    let histAction = '';
    let histNote = '';

    if (action === 'submit') {
      if (!['Draft', 'Rejected'].includes(run.status)) throw conflict('Only Draft or Rejected runs can be submitted.');
      runPatch.status = 'Pending Approval';
      runPatch.rejectionReason = '';
      histAction = 'Submitted for Approval';
      histNote = opts.note || '';
    } else if (action === 'approve') {
      if (run.status !== 'Pending Approval') throw conflict('Only runs Pending Approval can be approved.');
      runPatch.status = 'Approved';
      histAction = 'Approved';
      histNote = opts.note || '';
    } else if (action === 'reject') {
      if (run.status !== 'Pending Approval') throw conflict('Only runs Pending Approval can be rejected.');
      if (!opts.note?.trim()) throw badRequest('Provide a reason when rejecting.');
      runPatch.status = 'Rejected';
      runPatch.rejectionReason = opts.note.trim();
      histAction = 'Rejected';
      histNote = opts.note.trim();
    } else if (action === 'process') {
      if (!['Approved', 'Failed', 'Processing'].includes(run.status)) {
        throw conflict('Only Approved or Failed runs can be processed for payment.');
      }
      if (opts.simulateFail) {
        const failMsg = opts.note || 'Payment gateway / bank transfer failed. Retry safely without duplicating payroll.';
        runPatch.status = 'Failed';
        runPatch.failureReason = failMsg;
        histAction = 'Payment Failed';
        histNote = failMsg;
      } else {
        if (!opts.paymentRef?.trim()) throw badRequest('Payment reference (e.g., UTR / Batch ID) is required.');
        const ref = opts.paymentRef.trim();
        runPatch.status = 'Paid';
        runPatch.paymentRef = ref;
        runPatch.paidAt = now;
        if (opts.paymentDate) runPatch.paymentDate = opts.paymentDate;
        runPatch.failureReason = '';
        histAction = 'Paid';
        histNote = `Ref: ${ref}`;
      }
    }

    const [updated] = await tx.update(payrollRuns).set(runPatch).where(eq(payrollRuns.id, run.id)).returning();
    await tx.insert(payrollRunApprovalHistory).values({
      runId: run.id,
      action: histAction,
      byUserId: c.userId,
      byName: c.displayName,
      at: now,
      note: histNote,
    });

    await tx
      .update(payrollLines)
      .set({
        status: updated.status,
        ...(updated.status === 'Paid' ? { paymentRef: updated.paymentRef, paidAt: updated.paidAt, paymentDate: updated.paymentDate } : {}),
        updatedAt: now,
      })
      .where(eq(payrollLines.runId, run.id));

    const hist = await tx
      .select()
      .from(payrollRunApprovalHistory)
      .where(eq(payrollRunApprovalHistory.runId, run.id))
      .orderBy(asc(payrollRunApprovalHistory.at));

    await audit(req, `Special payroll ${action}`, 'PayrollRun', run.id, {
      kind: updated.kind,
      runCode: updated.runCode,
      status: updated.status,
      paymentRef: updated.paymentRef || undefined,
    }, tx);

    return { ...withId(updated), approvalHistory: hist.map((h) => ({ ...withId(h), by: h.byUserId })) };
  });
}

export async function updateSpecialRun(
  req: Request,
  id: string,
  patchData: { title?: string; paymentType?: string; paymentDate?: string; reason?: string; hrNotes?: string },
) {
  const c = ctx(req);
  return withTxn(async (tx) => {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.id, id), inArray(payrollRuns.kind, ['Off-cycle', 'Supplemental'])))
      .limit(1);
    if (!run) throw notFound('Payroll run');
    if (!['Draft', 'Rejected'].includes(run.status)) {
      throw conflict('Only Draft or Rejected payroll runs can be edited.');
    }

    const now = new Date();
    const runPatch: Partial<typeof payrollRuns.$inferInsert> = { updatedAt: now };
    if (patchData.title !== undefined) runPatch.title = patchData.title;
    if (patchData.paymentType !== undefined) runPatch.paymentType = patchData.paymentType;
    if (patchData.paymentDate !== undefined) runPatch.paymentDate = patchData.paymentDate;
    if (patchData.reason !== undefined) runPatch.reason = patchData.reason;
    if (patchData.hrNotes !== undefined) runPatch.hrNotes = patchData.hrNotes;

    const [updated] = await tx.update(payrollRuns).set(runPatch).where(eq(payrollRuns.id, run.id)).returning();
    await tx.insert(payrollRunApprovalHistory).values({
      runId: run.id,
      action: 'Edited',
      byUserId: c.userId,
      byName: c.displayName,
      at: now,
      note: '',
    });

    if (patchData.title !== undefined || patchData.paymentType !== undefined || patchData.paymentDate !== undefined) {
      await tx
        .update(payrollLines)
        .set({
          ...(patchData.title !== undefined ? { title: patchData.title } : {}),
          ...(patchData.paymentType !== undefined ? { paymentType: patchData.paymentType } : {}),
          ...(patchData.paymentDate !== undefined ? { paymentDate: patchData.paymentDate } : {}),
          updatedAt: now,
        })
        .where(eq(payrollLines.runId, run.id));
    }

    const hist = await tx
      .select()
      .from(payrollRunApprovalHistory)
      .where(eq(payrollRunApprovalHistory.runId, run.id))
      .orderBy(asc(payrollRunApprovalHistory.at));

    await audit(req, 'Special payroll updated', 'PayrollRun', run.id, { runCode: run.runCode }, tx);
    return { ...withId(updated), approvalHistory: hist.map((h) => ({ ...withId(h), by: h.byUserId })) };
  });
}

export async function discardSpecialRun(req: Request, id: string) {
  return withTxn(async (tx) => {
    const [run] = await tx
      .delete(payrollRuns)
      .where(and(eq(payrollRuns.id, id), inArray(payrollRuns.kind, ['Off-cycle', 'Supplemental']), inArray(payrollRuns.status, ['Draft', 'Rejected'])))
      .returning();
    if (!run) throw conflict('Only Draft or Rejected runs can be deleted.');
    await tx.delete(payrollLines).where(eq(payrollLines.runId, id));
    await audit(req, 'Special payroll discarded', 'PayrollRun', id, { runCode: run.runCode, kind: run.kind }, tx);
    return { ok: true };
  });
}
