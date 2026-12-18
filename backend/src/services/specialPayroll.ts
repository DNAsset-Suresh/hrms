import type { Request } from 'express';
import { Employee, PayrollLine, PayrollRun } from '../models/index.js';
import { ctx } from '../middleware/context.js';
import { audit } from './audit.js';
import { computeForEmployee } from './payroll.js';
import { type EmpForPay } from './payrollEngine.js';
import { esiFor, monthlyTdsFor, pfFor, professionalTax, rulesFor, structureFor } from './statutory.js';
import { getSettings } from './settings.js';
import { ctcAt, revisionsByEmployee } from './compensation.js';
import { daysInMonth, monthEnd } from '../utils/dates.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';
import { roundRupee } from '../utils/money.js';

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

async function getPriorStatsForPeriod(employeeId: any, period: string) {
  const lines = await PayrollLine.find({
    employeeId,
    period,
    status: { $in: ['Locked', 'Paid', 'Approved', 'Processing', 'Pending Approval'] },
  }).lean();
  const regularLine = lines.find((l: any) => !l.kind || l.kind === 'Regular');
  const offcycleLines = lines.filter((l: any) => l.kind === 'Off-cycle');
  const offcyclePaidPaise = offcycleLines.reduce((s: number, l: any) => s + (l.netPaise || 0), 0);
  return {
    regularPaid: !!regularLine,
    regularNetPaise: regularLine?.netPaise || 0,
    regularGrossPaise: regularLine?.grossPaise || 0,
    offcyclePaidPaise,
    offcycleCount: offcycleLines.length,
  };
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
  const emp = (await Employee.findById(input.employeeId).lean()) as EmpForPay | null;
  if (!emp) throw notFound('Employee');
  const [settings, rules, prior, revsMap] = await Promise.all([
    getSettings(),
    rulesFor(monthEnd(input.period)),
    getPriorStatsForPeriod(emp._id, input.period),
    revisionsByEmployee([emp._id]),
  ]);

  const computed = await computeForEmployee(emp, input.period, {
    preloaded: { settings, rules, revs: revsMap.get(String(emp._id)) || [] },
  });
  const baseLine = computed?.line;
  const fullMonth = structureFor(
    rules.rules,
    ctcAt(emp.ctcPaise, revsMap.get(String(emp._id)) || [], monthEnd(input.period)),
    settings.payroll as any,
  );

  const defaultBasic = baseLine?.earnings?.basic ?? fullMonth.basic;
  const defaultAllowances = baseLine
    ? baseLine.earnings.hra + baseLine.earnings.special
    : fullMonth.hra + fullMonth.special;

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
          taxProfile: emp.taxProfile,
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
    employee: { id: String(emp._id), code: emp.code, name: emp.name, dept: emp.dept, designation: emp.designation, state: emp.state },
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
  const emp = (await Employee.findById(input.employeeId).lean()) as EmpForPay | null;
  if (!emp) throw notFound('Employee');

  const prior = await getPriorStatsForPeriod(emp._id, input.period);
  if (prior.regularPaid && input.paymentType === 'Missed Salary') {
    throw conflict(`Cannot create a Missed Salary payment: Regular payroll for ${input.period} was already processed for ${emp.name}. Use Arrears or Correction instead.`);
  }

  const dupRun = await PayrollRun.findOne({
    kind: 'Off-cycle',
    period: input.period,
    paymentType: input.paymentType,
    status: { $in: ACTIVE_OR_PAID },
  }).lean();
  if (dupRun) {
    const dupLine = await PayrollLine.findOne({ runId: dupRun._id, employeeId: emp._id }).lean();
    if (dupLine) {
      throw conflict(`An active or paid ${input.paymentType} off-cycle run (${dupRun.runCode || dupRun.period}) already exists for ${emp.name} in ${input.period}.`);
    }
  }

  const prev = await previewOffcycle(input);
  if (prev.grossPaise <= 0) throw badRequest('Gross earnings must be greater than zero.');

  const initialStatus = input.submitForApproval ? 'Pending Approval' : 'Draft';
  const runCode = nextCode('OC', input.period);
  const run = await PayrollRun.create({
    period: input.period,
    kind: 'Off-cycle',
    status: initialStatus,
    runCode,
    title: `${input.paymentType} · ${emp.name}`,
    paymentType: input.paymentType,
    paymentDate: input.paymentDate,
    amountMode: input.basicPaise !== undefined || input.allowancesPaise !== undefined ? 'Partial' : 'Full',
    reason: input.reason,
    hrNotes: input.hrNotes || '',
    ruleSetId: prev.rules.id,
    ruleSnapshot: prev.rules.rules,
    totals: {
      employees: 1,
      gross: prev.grossPaise,
      deductions: prev.totalDeductionsPaise,
      net: prev.netPaise,
      reimbursements: 0,
    },
    calculatedAt: new Date(),
    calculatedBy: c.userId,
    approvalHistory: [
      {
        action: input.submitForApproval ? 'Submitted for Approval' : 'Created Draft',
        by: c.userId,
        byName: c.displayName,
        at: new Date(),
        note: input.reason,
      },
    ],
  });

  await PayrollLine.create({
    runId: run._id,
    period: input.period,
    kind: 'Off-cycle',
    runCode,
    title: run.title,
    paymentType: input.paymentType,
    paymentDate: input.paymentDate,
    amountMode: run.amountMode,
    outstandingBalancePaise: prev.remainingBalancePaise,
    status: initialStatus,
    employeeId: emp._id,
    snapshot: {
      code: emp.code,
      name: emp.name,
      dept: emp.dept,
      designation: emp.designation,
      state: emp.state,
      pan: emp.pan || '',
      uan: emp.uan || '',
      esic: emp.esic || '',
      bankAccount: emp.bankAccount || '',
      ifsc: emp.ifsc || '',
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

  await audit(req, 'Off-cycle payroll created', 'PayrollRun', run._id, {
    runCode,
    employeeId: String(emp._id),
    period: input.period,
    paymentType: input.paymentType,
    netPaise: prev.netPaise,
    status: initialStatus,
  });

  return run.toObject();
}

export async function previewSupplemental(input: {
  employeeIds: string[];
  period: string;
  earningType: string;
  amountType: 'Fixed' | 'Percentage';
  amountValue: number; // rupees if Fixed, percent if Percentage
  extraDeductionsPaise?: number;
  applyTds?: boolean;
}) {
  if (!input.employeeIds.length) throw badRequest('Select at least one employee.');
  const emps = (await Employee.find({ _id: { $in: input.employeeIds }, status: { $ne: 'Exited' } }).lean()) as EmpForPay[];
  if (!emps.length) throw badRequest('No eligible employees found.');

  const [settings, rules, revsMap] = await Promise.all([
    getSettings(),
    rulesFor(monthEnd(input.period)),
    revisionsByEmployee(emps.map((e) => e._id)),
  ]);
  const [, pm] = input.period.split('-').map(Number);

  const lines = emps.map((emp) => {
    const fullMonth = structureFor(
      rules.rules,
      ctcAt(emp.ctcPaise, revsMap.get(String(emp._id)) || [], monthEnd(input.period)),
      settings.payroll as any,
    );
    const gross =
      input.amountType === 'Percentage'
        ? roundRupee((fullMonth.gross * input.amountValue) / 100)
        : roundRupee(input.amountValue * 100);
    const tds =
      input.applyTds !== false && gross > 0
        ? Math.max(
            0,
            monthlyTdsFor({
              rules: rules.rules,
              projectedAnnualGrossPaise: fullMonth.gross * 12 + gross,
              month: pm,
              tdsDeductedYtdPaise: 0,
              taxProfile: emp.taxProfile,
            }) -
              monthlyTdsFor({
                rules: rules.rules,
                projectedAnnualGrossPaise: fullMonth.gross * 12,
                month: pm,
                tdsDeductedYtdPaise: 0,
                taxProfile: emp.taxProfile,
              }),
          )
        : 0;
    const extraDed = Math.max(0, roundRupee(input.extraDeductionsPaise || 0));
    const totalDeductions = tds + extraDed;
    const net = Math.max(0, gross - totalDeductions);
    return {
      employeeId: String(emp._id),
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
  const prev = await previewSupplemental(input);

  // Duplicate supplemental payment guard for same employee + earningType + period
  const existingRuns = await PayrollRun.find({
    kind: 'Supplemental',
    period: input.period,
    paymentType: input.earningType,
    status: { $in: ACTIVE_OR_PAID },
  }).lean();
  if (existingRuns.length) {
    const dupLine = await PayrollLine.findOne({
      runId: { $in: existingRuns.map((r) => r._id) },
      employeeId: { $in: prev.rawLines.map((l) => l.emp._id) },
    }).lean();
    if (dupLine) {
      throw conflict(`A ${input.earningType} supplemental payment already exists for ${(dupLine.snapshot as any)?.name || 'an employee'} in ${input.period}.`);
    }
  }

  const initialStatus = input.submitForApproval ? 'Pending Approval' : 'Draft';
  const runCode = nextCode('SUP', input.period);
  const run = await PayrollRun.create({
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
    ruleSetId: prev.rules.id,
    ruleSnapshot: prev.rules.rules,
    totals: {
      employees: prev.totals.employees,
      gross: prev.totals.gross,
      deductions: prev.totals.deductions,
      net: prev.totals.net,
      reimbursements: 0,
    },
    calculatedAt: new Date(),
    calculatedBy: c.userId,
    approvalHistory: [
      {
        action: input.submitForApproval ? 'Submitted for Approval' : 'Created Draft',
        by: c.userId,
        byName: c.displayName,
        at: new Date(),
        note: input.reason,
      },
    ],
  });

  await PayrollLine.insertMany(
    prev.rawLines.map((l) => ({
      runId: run._id,
      period: input.period,
      kind: 'Supplemental',
      runCode,
      title: input.title,
      paymentType: input.earningType,
      paymentDate: input.paymentDate,
      amountMode: input.amountType,
      status: initialStatus,
      employeeId: l.emp._id,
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

  await audit(req, 'Supplemental payroll created', 'PayrollRun', run._id, {
    runCode,
    title: input.title,
    earningType: input.earningType,
    period: input.period,
    employees: prev.totals.employees,
    netPaise: prev.totals.net,
    status: initialStatus,
  });

  return run.toObject();
}

export async function transitionSpecialRun(
  req: Request,
  id: string,
  action: 'submit' | 'approve' | 'reject' | 'process',
  opts: { note?: string; paymentRef?: string; paymentDate?: string; simulateFail?: boolean } = {},
) {
  const c = ctx(req);
  const run = await PayrollRun.findOne({ _id: id, kind: { $in: ['Off-cycle', 'Supplemental'] } });
  if (!run) throw notFound('Payroll run');

  if (action === 'submit') {
    if (!['Draft', 'Rejected'].includes(run.status)) throw conflict('Only Draft or Rejected runs can be submitted.');
    run.status = 'Pending Approval';
    run.rejectionReason = '';
    run.approvalHistory.push({ action: 'Submitted for Approval', by: c.userId, byName: c.displayName, at: new Date(), note: opts.note || '' });
  } else if (action === 'approve') {
    if (run.status !== 'Pending Approval') throw conflict('Only runs Pending Approval can be approved.');
    run.status = 'Approved';
    run.approvalHistory.push({ action: 'Approved', by: c.userId, byName: c.displayName, at: new Date(), note: opts.note || '' });
  } else if (action === 'reject') {
    if (run.status !== 'Pending Approval') throw conflict('Only runs Pending Approval can be rejected.');
    if (!opts.note?.trim()) throw badRequest('Provide a reason when rejecting.');
    run.status = 'Rejected';
    run.rejectionReason = opts.note.trim();
    run.approvalHistory.push({ action: 'Rejected', by: c.userId, byName: c.displayName, at: new Date(), note: opts.note.trim() });
  } else if (action === 'process') {
    if (!['Approved', 'Failed', 'Processing'].includes(run.status)) {
      throw conflict('Only Approved or Failed runs can be processed for payment.');
    }
    if (opts.simulateFail) {
      run.status = 'Failed';
      run.failureReason = opts.note || 'Payment gateway / bank transfer failed. Retry safely without duplicating payroll.';
      run.approvalHistory.push({ action: 'Payment Failed', by: c.userId, byName: c.displayName, at: new Date(), note: run.failureReason });
    } else {
      if (!opts.paymentRef?.trim()) throw badRequest('Payment reference (e.g., UTR / Batch ID) is required.');
      run.status = 'Paid';
      run.paymentRef = opts.paymentRef.trim();
      run.paidAt = new Date();
      if (opts.paymentDate) run.paymentDate = opts.paymentDate;
      run.failureReason = '';
      run.approvalHistory.push({
        action: 'Paid',
        by: c.userId,
        byName: c.displayName,
        at: new Date(),
        note: `Ref: ${run.paymentRef}`,
      });
    }
  }

  await run.save();
  await PayrollLine.updateMany(
    { runId: run._id },
    {
      status: run.status,
      ...(run.status === 'Paid' ? { paymentRef: run.paymentRef, paidAt: run.paidAt, paymentDate: run.paymentDate } : {}),
    },
  );

  await audit(req, `Special payroll ${action}`, 'PayrollRun', run._id, {
    kind: run.kind,
    runCode: run.runCode,
    status: run.status,
    paymentRef: run.paymentRef || undefined,
  });

  return run.toObject();
}

export async function updateSpecialRun(
  req: Request,
  id: string,
  patchData: { title?: string; paymentType?: string; paymentDate?: string; reason?: string; hrNotes?: string },
) {
  const c = ctx(req);
  const run = await PayrollRun.findOne({ _id: id, kind: { $in: ['Off-cycle', 'Supplemental'] } });
  if (!run) throw notFound('Payroll run');
  if (!['Draft', 'Rejected'].includes(run.status)) {
    throw conflict('Only Draft or Rejected payroll runs can be edited.');
  }
  if (patchData.title !== undefined) run.title = patchData.title;
  if (patchData.paymentType !== undefined) run.paymentType = patchData.paymentType;
  if (patchData.paymentDate !== undefined) run.paymentDate = patchData.paymentDate;
  if (patchData.reason !== undefined) run.reason = patchData.reason;
  if (patchData.hrNotes !== undefined) run.hrNotes = patchData.hrNotes;
  run.approvalHistory.push({ action: 'Edited', by: c.userId, byName: c.displayName, at: new Date(), note: '' });
  await run.save();
  await PayrollLine.updateMany(
    { runId: run._id },
    {
      ...(patchData.title !== undefined ? { title: patchData.title } : {}),
      ...(patchData.paymentType !== undefined ? { paymentType: patchData.paymentType } : {}),
      ...(patchData.paymentDate !== undefined ? { paymentDate: patchData.paymentDate } : {}),
    },
  );
  await audit(req, 'Special payroll updated', 'PayrollRun', run._id, { runCode: run.runCode });
  return run.toObject();
}

export async function discardSpecialRun(req: Request, id: string) {
  const run = await PayrollRun.findOneAndDelete({
    _id: id,
    kind: { $in: ['Off-cycle', 'Supplemental'] },
    status: { $in: ['Draft', 'Rejected'] },
  }).lean();
  if (!run) throw conflict('Only Draft or Rejected runs can be deleted.');
  await PayrollLine.deleteMany({ runId: id });
  await audit(req, 'Special payroll discarded', 'PayrollRun', id, { runCode: run.runCode, kind: run.kind });
  return { ok: true };
}
