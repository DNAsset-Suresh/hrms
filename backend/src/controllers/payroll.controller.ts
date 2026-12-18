import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { ComplianceFiling, Employee, PayrollAdjustment, PayrollLine, PayrollRun, StatutoryRuleSet } from '../models/index.js';
import { isHR, isSelf } from '../services/access.js';
import { audit } from '../services/audit.js';
import { calculateRun, lockRun } from '../services/payroll.js';
import {
  createOffcycleRun,
  createSupplementalRun,
  discardSpecialRun,
  OFFCYCLE_TYPES,
  previewOffcycle,
  previewSupplemental,
  SUPPLEMENTAL_TYPES,
  transitionSpecialRun,
  updateSpecialRun,
} from '../services/specialPayroll.js';
import { DEFAULT_RULE_META, DEFAULT_RULES, DEFAULT_RULES_SOURCE, evaluateOverallVerification, RULE_VERIFICATION_STATUSES, rulesFor, type RuleKey, type RuleMetaMap } from '../services/statutory.js';
import { monthEnd, shiftMonth, todayIST } from '../utils/dates.js';
import { badRequest, conflict, notFound, unprocessable } from '../utils/errors.js';
import { mask } from '../utils/mask.js';
import { dateStr, monthStr, objectId, parse, reqStr, str, z } from '../validators/common.js';

export function isPayrollProcessingWindowOpen(date = todayIST()): boolean {
  const day = Number(date.slice(8, 10));
  return day >= 30 || day <= 2;
}

export function assertPayrollProcessingWindowOpen(date = todayIST()) {
  if (process.env.NODE_ENV === 'test' && !process.env.ENFORCE_PAYROLL_WINDOW_IN_TEST) return;
  if (!isPayrollProcessingWindowOpen(date)) {
    throw unprocessable('Payroll processing is restricted to the 30th to 2nd of the month (IST) and is blocked on all other dates.');
  }
}

/** GET /api/v1/payroll/runs */
export const getRuns: RequestHandler = async (_req, res) => {
  const today = todayIST();
  res.json({
    items: await PayrollRun.find({ kind: 'Regular' }, { ruleSnapshot: 0 }).sort({ period: -1 }).limit(60).lean(),
    processingWindow: { open: isPayrollProcessingWindowOpen(today), today },
  });
};

/** POST /api/v1/payroll/runs */
export const postRuns: RequestHandler = async (req, res) => {
  assertPayrollProcessingWindowOpen();
  const b = parse(z.object({ period: monthStr }), req.body);
  if (b.period > todayIST().slice(0, 7)) throw badRequest('Payroll cannot be calculated for a future month.');
  res.json(await calculateRun(req, b.period));
};

/** GET /api/v1/payroll/runs/:id */
export const getRunsById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  let run = await PayrollRun.findById(id).lean();
  if (!run) throw notFound('Payroll run');
  const windowOpen = isPayrollProcessingWindowOpen();
  if (run.status === 'Draft' && windowOpen) {
    await calculateRun(req, run.period);
    run = (await PayrollRun.findById(id).lean()) || run;
  }
  const lines = await PayrollLine.find({ runId: run._id }).sort({ 'snapshot.code': 1 }).lean();
  res.json({
    run,
    processingWindow: { open: windowOpen, today: todayIST() },
    lines: lines.map((l) => ({ ...l, snapshot: { ...(l.snapshot as any), pan: mask((l.snapshot as any)?.pan), uan: mask((l.snapshot as any)?.uan), bankAccount: mask((l.snapshot as any)?.bankAccount), esic: mask((l.snapshot as any)?.esic) } })),
  });
};

/** Recalculate is the same POST; it is refused for locked runs.
 * POST /api/v1/payroll/runs/:id/recalculate
 */
export const postRunsByIdRecalculate: RequestHandler = async (req, res) => {
  assertPayrollProcessingWindowOpen();
  const run = await PayrollRun.findById(parse(objectId, req.params.id)).lean();
  if (!run) throw notFound('Payroll run');
  res.json(await calculateRun(req, run.period));
};

/** POST /api/v1/payroll/runs/:id/lock */
export const postRunsByIdLock: RequestHandler = async (req, res) => {
  assertPayrollProcessingWindowOpen();
  res.json(await lockRun(req, parse(objectId, req.params.id)));
};

/** DELETE /api/v1/payroll/runs/:id */
export const deleteRunsById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const run = await PayrollRun.findOneAndDelete({ _id: id, status: 'Draft' }).lean();
  if (!run) throw conflict('Only draft runs can be discarded.');
  await PayrollLine.deleteMany({ runId: id, status: 'Draft' });
  const { Expense } = await import('../models/index.js');
  await Expense.updateMany({ reservedByRunId: id }, { reservedByRunId: null });
  await audit(req, 'Payroll draft discarded', 'PayrollRun', id, { period: run.period });
  res.json({ ok: true });
};

// ---- Adjustments (the only way to correct locked payroll) ----
/** GET /api/v1/payroll/adjustments */
export const getAdjustments: RequestHandler = async (_req, res) => {
  res.json({ items: await PayrollAdjustment.find().sort({ createdAt: -1 }).limit(300).populate('employeeId', 'code name').lean() });
};

/** POST /api/v1/payroll/adjustments */
export const postAdjustments: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ employeeId: objectId, sourcePeriod: monthStr, amount: z.coerce.number().finite().refine((n) => n !== 0, 'Amount cannot be zero.'), reason: reqStr(300) }), req.body);
  if (isSelf(c, b.employeeId)) throw badRequest('You cannot create a payroll adjustment for yourself.');
  const locked = await PayrollRun.findOne({ period: b.sourcePeriod, status: 'Locked' }).lean();
  if (!locked) throw badRequest('Adjustments correct locked periods. That period is not locked; recalculate it instead.');
  const a = await PayrollAdjustment.create({ employeeId: b.employeeId, sourcePeriod: b.sourcePeriod, amountPaise: Math.round(b.amount * 100), reason: b.reason, createdBy: c.userId });
  await audit(req, 'Payroll adjustment created', 'PayrollAdjustment', a._id, { sourcePeriod: b.sourcePeriod, amountPaise: a.amountPaise });
  res.status(201).json(a.toObject());
};

/** PATCH /api/v1/payroll/adjustments/:id */
export const patchAdjustmentsById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      sourcePeriod: monthStr.optional(),
      amount: z.coerce.number().finite().refine((n) => n !== 0, 'Amount cannot be zero.').optional(),
      reason: reqStr(300).optional(),
      status: z.enum(['Pending', 'Cancelled']).optional(),
    }),
    req.body,
  );
  const existing = await PayrollAdjustment.findById(id);
  if (!existing) throw notFound('Adjustment');
  if (existing.status === 'Applied') throw conflict('Applied adjustments are locked in payroll and cannot be edited.');
  if (b.sourcePeriod !== undefined) {
    const locked = await PayrollRun.findOne({ period: b.sourcePeriod, status: 'Locked' }).lean();
    if (!locked) throw badRequest('Adjustments correct locked periods. That period is not locked; recalculate it instead.');
    existing.sourcePeriod = b.sourcePeriod;
  }
  if (b.amount !== undefined) existing.amountPaise = Math.round(b.amount * 100);
  if (b.reason !== undefined) existing.reason = b.reason;
  if (b.status !== undefined) existing.status = b.status;
  await existing.save();
  await audit(req, 'Payroll adjustment updated', 'PayrollAdjustment', id, { sourcePeriod: existing.sourcePeriod, amountPaise: existing.amountPaise, status: existing.status });
  res.json(existing.toObject());
};

/** POST /api/v1/payroll/adjustments/:id/cancel */
export const postAdjustmentsByIdCancel: RequestHandler = async (req, res) => {
  const a = await PayrollAdjustment.findOneAndUpdate({ _id: parse(objectId, req.params.id), status: 'Pending' }, { status: 'Cancelled' }, { returnDocument: 'after' });
  if (!a) throw conflict('Only pending adjustments can be cancelled.');
  await audit(req, 'Payroll adjustment cancelled', 'PayrollAdjustment', a._id, {});
  res.json(a.toObject());
};

/** DELETE /api/v1/payroll/adjustments/:id */
export const deleteAdjustmentsById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const a = await PayrollAdjustment.findOneAndDelete({ _id: id, status: 'Cancelled' }).lean();
  if (!a) throw conflict('Only cancelled adjustments can be deleted. Cancel a pending adjustment first.');
  await audit(req, 'Payroll adjustment deleted', 'PayrollAdjustment', id, { employeeId: a.employeeId, sourcePeriod: a.sourcePeriod, amountPaise: a.amountPaise });
  res.json({ ok: true, id: String(id) });
};

// ---- Payslips: employees see only their own locked lines ----
/** GET /api/v1/payroll/payslips */
export const getPayslips: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const lines = await PayrollLine.find(
    { employeeId: c.employeeId, status: { $in: ['Locked', 'Paid'] } },
    { period: 1, kind: 1, runCode: 1, title: 1, paymentType: 1, paymentDate: 1, paymentRef: 1, grossPaise: 1, netPaise: 1, paidDays: 1 },
  )
    .sort({ period: -1, createdAt: -1 })
    .lean();
  res.json({ items: lines });
};

/** GET /api/v1/payroll/payslips/:lineId */
export const getPayslipsByLineId: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const l = await PayrollLine.findById(parse(objectId, req.params.lineId)).lean();
  if (!l || !['Locked', 'Paid'].includes(l.status) || (!isHR(c) && !isSelf(c, l.employeeId))) throw notFound('Payslip');
  const snap = l.snapshot as any;
  await audit(req, 'Payslip viewed', 'PayrollLine', l._id, { period: l.period, kind: l.kind || 'Regular' });
  res.json({ ...l, snapshot: { ...snap, pan: mask(snap.pan), uan: mask(snap.uan), bankAccount: mask(snap.bankAccount), esic: mask(snap.esic) } });
};

// ---- Off-cycle & Supplemental Payroll ----
/** GET /api/v1/payroll/special */
export const getSpecialRuns: RequestHandler = async (req, res) => {
  const q = parse(
    z.object({
      kind: z.enum(['Off-cycle', 'Supplemental']).optional(),
      status: str(30).optional(),
      period: str(10).optional(),
      paymentType: str(60).optional(),
      q: str(80).optional(),
    }),
    req.query,
  );
  const f: any = { kind: q.kind ? q.kind : { $in: ['Off-cycle', 'Supplemental'] } };
  if (q.status) f.status = q.status;
  if (q.period) f.period = q.period;
  if (q.paymentType) f.paymentType = q.paymentType;

  const runs = await PayrollRun.find(f, { ruleSnapshot: 0 }).sort({ createdAt: -1 }).limit(120).lean();
  const runIds = runs.map((r) => r._id);
  const lines = await PayrollLine.find({ runId: { $in: runIds } }, { runId: 1, employeeId: 1, snapshot: 1, grossPaise: 1, totalDeductionsPaise: 1, netPaise: 1, outstandingBalancePaise: 1 }).lean();

  const linesByRun = new Map<string, any[]>();
  for (const l of lines) {
    const k = String(l.runId);
    if (!linesByRun.has(k)) linesByRun.set(k, []);
    linesByRun.get(k)!.push(l);
  }

  let items = runs.map((r: any) => {
    const rLines = linesByRun.get(String(r._id)) || [];
    const first = rLines[0]?.snapshot as any;
    const employeeLabel =
      rLines.length > 1
        ? `${rLines.length} employees`
        : first
          ? `${first.name} (${first.code})`
          : '—';
    const deptLabel = rLines.length > 1 ? 'Multiple' : first?.dept || '—';
    return { ...r, employeeLabel, deptLabel, employeeCount: rLines.length };
  });

  if (q.q?.trim()) {
    const term = q.q.trim().toLowerCase();
    items = items.filter(
      (it: any) =>
        String(it.runCode || '').toLowerCase().includes(term) ||
        String(it.title || '').toLowerCase().includes(term) ||
        String(it.employeeLabel || '').toLowerCase().includes(term) ||
        String(it.paymentType || '').toLowerCase().includes(term),
    );
  }

  const allSameKind = await PayrollRun.find({ kind: q.kind ? q.kind : { $in: ['Off-cycle', 'Supplemental'] } }, { status: 1, totals: 1 }).lean();
  const summary = {
    totalRuns: allSameKind.length,
    totalEmployees: allSameKind.reduce((s, x: any) => s + (x.totals?.employees || 0), 0),
    totalGrossPaise: allSameKind.reduce((s, x: any) => s + (x.totals?.gross || 0), 0),
    pendingApproval: allSameKind.filter((x: any) => x.status === 'Pending Approval').length,
    approved: allSameKind.filter((x: any) => x.status === 'Approved').length,
    processing: allSameKind.filter((x: any) => x.status === 'Processing').length,
    paid: allSameKind.filter((x: any) => x.status === 'Paid').length,
    failed: allSameKind.filter((x: any) => x.status === 'Failed').length,
  };

  res.json({ items, summary, offcycleTypes: OFFCYCLE_TYPES, supplementalTypes: SUPPLEMENTAL_TYPES });
};

/** GET /api/v1/payroll/special/:id */
export const getSpecialRunById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const run = await PayrollRun.findOne({ _id: id, kind: { $in: ['Off-cycle', 'Supplemental'] } }).lean();
  if (!run) throw notFound('Payroll run');
  const lines = await PayrollLine.find({ runId: run._id }).sort({ 'snapshot.code': 1 }).lean();
  res.json({
    run,
    lines: lines.map((l) => ({
      ...l,
      snapshot: {
        ...(l.snapshot as any),
        pan: mask((l.snapshot as any)?.pan),
        uan: mask((l.snapshot as any)?.uan),
        bankAccount: mask((l.snapshot as any)?.bankAccount),
        esic: mask((l.snapshot as any)?.esic),
      },
    })),
  });
};

/** POST /api/v1/payroll/special/preview-offcycle */
export const postPreviewOffcycle: RequestHandler = async (req, res) => {
  const b = parse(
    z.object({
      employeeId: objectId,
      period: monthStr,
      paymentType: z.enum(OFFCYCLE_TYPES),
      basic: z.coerce.number().finite().min(0).optional(),
      allowances: z.coerce.number().finite().min(0).optional(),
      extraDeductions: z.coerce.number().finite().min(0).optional(),
      applyStatutory: z.boolean().optional(),
    }),
    req.body,
  );
  res.json(
    await previewOffcycle({
      employeeId: b.employeeId,
      period: b.period,
      paymentType: b.paymentType,
      basicPaise: b.basic !== undefined ? Math.round(b.basic * 100) : undefined,
      allowancesPaise: b.allowances !== undefined ? Math.round(b.allowances * 100) : undefined,
      extraDeductionsPaise: b.extraDeductions !== undefined ? Math.round(b.extraDeductions * 100) : undefined,
      applyStatutory: b.applyStatutory,
    }),
  );
};

/** POST /api/v1/payroll/special/offcycle */
export const postOffcycleRun: RequestHandler = async (req, res) => {
  const b = parse(
    z.object({
      employeeId: objectId,
      period: monthStr,
      paymentType: z.enum(OFFCYCLE_TYPES),
      paymentDate: dateStr,
      basic: z.coerce.number().finite().min(0).optional(),
      allowances: z.coerce.number().finite().min(0).optional(),
      extraDeductions: z.coerce.number().finite().min(0).optional(),
      applyStatutory: z.boolean().optional(),
      reason: reqStr(500),
      hrNotes: str(500).optional(),
      submitForApproval: z.boolean().optional(),
    }),
    req.body,
  );
  res.status(201).json(
    await createOffcycleRun(req, {
      employeeId: b.employeeId,
      period: b.period,
      paymentType: b.paymentType,
      paymentDate: b.paymentDate,
      basicPaise: b.basic !== undefined ? Math.round(b.basic * 100) : undefined,
      allowancesPaise: b.allowances !== undefined ? Math.round(b.allowances * 100) : undefined,
      extraDeductionsPaise: b.extraDeductions !== undefined ? Math.round(b.extraDeductions * 100) : undefined,
      applyStatutory: b.applyStatutory,
      reason: b.reason,
      hrNotes: b.hrNotes,
      submitForApproval: b.submitForApproval,
    }),
  );
};

/** POST /api/v1/payroll/special/preview-supplemental */
export const postPreviewSupplemental: RequestHandler = async (req, res) => {
  const b = parse(
    z.object({
      employeeIds: z.array(objectId).min(1),
      period: monthStr,
      earningType: z.enum(SUPPLEMENTAL_TYPES),
      amountType: z.enum(['Fixed', 'Percentage']),
      amountValue: z.coerce.number().finite().positive('Amount must be greater than zero.'),
      extraDeductions: z.coerce.number().finite().min(0).optional(),
      applyTds: z.boolean().optional(),
    }),
    req.body,
  );
  res.json(
    await previewSupplemental({
      employeeIds: b.employeeIds,
      period: b.period,
      earningType: b.earningType,
      amountType: b.amountType,
      amountValue: b.amountValue,
      extraDeductionsPaise: b.extraDeductions !== undefined ? Math.round(b.extraDeductions * 100) : undefined,
      applyTds: b.applyTds,
    }),
  );
};

/** POST /api/v1/payroll/special/supplemental */
export const postSupplementalRun: RequestHandler = async (req, res) => {
  const b = parse(
    z.object({
      title: reqStr(150),
      earningType: z.enum(SUPPLEMENTAL_TYPES),
      employeeIds: z.array(objectId).min(1),
      period: monthStr,
      paymentDate: dateStr,
      amountType: z.enum(['Fixed', 'Percentage']),
      amountValue: z.coerce.number().finite().positive('Amount must be greater than zero.'),
      extraDeductions: z.coerce.number().finite().min(0).optional(),
      applyTds: z.boolean().optional(),
      reason: reqStr(500),
      hrNotes: str(500).optional(),
      submitForApproval: z.boolean().optional(),
    }),
    req.body,
  );
  res.status(201).json(
    await createSupplementalRun(req, {
      title: b.title,
      earningType: b.earningType,
      employeeIds: b.employeeIds,
      period: b.period,
      paymentDate: b.paymentDate,
      amountType: b.amountType,
      amountValue: b.amountValue,
      extraDeductionsPaise: b.extraDeductions !== undefined ? Math.round(b.extraDeductions * 100) : undefined,
      applyTds: b.applyTds,
      reason: b.reason,
      hrNotes: b.hrNotes,
      submitForApproval: b.submitForApproval,
    }),
  );
};

/** PATCH /api/v1/payroll/special/:id */
export const patchSpecialRun: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      title: reqStr(150).optional(),
      paymentType: str(60).optional(),
      paymentDate: dateStr.optional(),
      reason: reqStr(500).optional(),
      hrNotes: str(500).optional(),
    }),
    req.body,
  );
  res.json(await updateSpecialRun(req, id, b));
};

/** POST /api/v1/payroll/special/:id/:action */
export const postSpecialRunAction: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const action = parse(z.enum(['submit', 'approve', 'reject', 'process']), req.params.action);
  const b = parse(
    z.object({
      note: str(500).optional(),
      paymentRef: str(120).optional(),
      paymentDate: dateStr.optional(),
      simulateFail: z.boolean().optional(),
    }),
    req.body || {},
  );
  res.json(await transitionSpecialRun(req, id, action, b));
};

/** DELETE /api/v1/payroll/special/:id */
export const deleteSpecialRun: RequestHandler = async (req, res) => {
  res.json(await discardSpecialRun(req, parse(objectId, req.params.id)));
};

/** GET /api/v1/payroll/history */
export const getPayrollHistory: RequestHandler = async (req, res) => {
  const q = parse(z.object({ kind: str(30).optional(), period: str(10).optional() }), req.query);
  const f: any = { status: { $in: ['Locked', 'Paid', 'Approved', 'Processing', 'Pending Approval', 'Rejected', 'Failed'] } };
  if (q.kind) f.kind = q.kind;
  if (q.period) f.period = q.period;
  const items = await PayrollRun.find(f, { ruleSnapshot: 0 }).sort({ createdAt: -1 }).limit(200).lean();
  res.json({ items });
};

// ---- Statutory rule sets (effective-dated) ----
/** GET /api/v1/payroll/rules */
export const getRules: RequestHandler = async (_req, res) => {
  const [sets, activeEmployeeCount, current] = await Promise.all([
    StatutoryRuleSet.find().sort({ effectiveFrom: -1 }).lean(),
    Employee.countDocuments({ status: { $ne: 'Exited' } }),
    rulesFor(todayIST()),
  ]);
  res.json({
    items: sets,
    defaults: { rules: DEFAULT_RULES, ruleMeta: DEFAULT_RULE_META, source: DEFAULT_RULES_SOURCE },
    current,
    thresholdStatus: {
      activeEmployeeCount,
      epfThreshold: 20,
      epfReviewTriggered: activeEmployeeCount >= 20 && current.rules.pf?.enabled !== true,
      esiThreshold: 10,
      esiReviewTriggered: activeEmployeeCount >= 10 && current.rules.esi?.enabled !== true,
    },
  });
};

const ruleMetaItemSchema = z.object({
  ruleName: reqStr(160),
  registrationStatus: reqStr(160),
  applicable: z.boolean(),
  verificationStatus: z.enum(RULE_VERIFICATION_STATUSES),
  effectiveFrom: dateStr,
  effectiveTo: z.union([z.literal(''), dateStr]).optional(),
  sourceName: str(240).optional().default(''),
  sourceUrl: str(400).optional().default(''),
  verifiedAt: str(40).optional(),
  verifiedBy: str(120).optional(),
  notes: str(500).optional(),
  reason: str(600).optional().default(''),
});

/** POST /api/v1/payroll/rules */
export const postRules: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(
    z.object({
      effectiveFrom: dateStr,
      effectiveTo: z.union([z.literal(''), dateStr]).optional(),
      rules: z.record(z.string(), z.any()),
      ruleMeta: z.object({
        pf: ruleMetaItemSchema,
        esi: ruleMetaItemSchema,
        pt: ruleMetaItemSchema,
        tds: ruleMetaItemSchema,
      }).optional(),
      source: reqStr(500),
      notes: str(2000).optional(),
      verified: z.boolean().default(false),
    }),
    req.body,
  );
  const lockedAfter = await PayrollRun.findOne({ status: 'Locked', period: { $gte: b.effectiveFrom.slice(0, 7) } }).lean();
  if (lockedAfter) throw badRequest(`Payroll ${lockedAfter.period} is already locked; new rules must take effect after it.`);
  const merged = { ...DEFAULT_RULES, ...(b.rules as any) };
  for (const k of ['pf', 'esi', 'pt', 'tds', 'gratuity', 'filing']) if (typeof merged[k] !== 'object') throw badRequest(`Rule section "${k}" is missing.`);

  const mergedMeta: RuleMetaMap = b.ruleMeta ? ({ ...DEFAULT_RULE_META, ...b.ruleMeta } as RuleMetaMap) : { ...DEFAULT_RULE_META };
  const nowIso = new Date().toISOString().slice(0, 10);
  for (const k of ['pf', 'esi', 'pt', 'tds'] as RuleKey[]) {
    const m = mergedMeta[k];
    if (['Verified', 'Registration Completed', 'Not Applicable'].includes(m.verificationStatus)) {
      if (!m.sourceName?.trim() || !m.reason?.trim()) {
        throw badRequest(`${m.ruleName}: Official source name and reason are required before marking "${m.verificationStatus}".`);
      }
      if (['Verified', 'Registration Completed'].includes(m.verificationStatus) && !m.sourceUrl?.trim()) {
        throw badRequest(`${m.ruleName}: Official source URL is required before marking "${m.verificationStatus}".`);
      }
      if (!m.verifiedAt) m.verifiedAt = nowIso;
      if (!m.verifiedBy) m.verifiedBy = c.displayName;
    }
  }
  // Never deduct unverified or non-applicable PF/ESI automatically.
  if (!mergedMeta.pf.applicable || !['Verified', 'Registration Completed'].includes(mergedMeta.pf.verificationStatus)) {
    merged.pf = { ...merged.pf, enabled: false };
  }
  if (!mergedMeta.esi.applicable || !['Verified', 'Registration Completed'].includes(mergedMeta.esi.verificationStatus)) {
    merged.esi = { ...merged.esi, enabled: false };
  }

  const overallVerified = evaluateOverallVerification(mergedMeta);
  const r = await StatutoryRuleSet.create({
    effectiveFrom: b.effectiveFrom,
    effectiveTo: b.effectiveTo || '',
    source: b.source,
    notes: b.notes || '',
    rules: merged,
    ruleMeta: mergedMeta,
    verified: overallVerified,
    createdBy: c.userId,
  });
  await audit(req, 'Statutory rules added', 'StatutoryRuleSet', r._id, { effectiveFrom: b.effectiveFrom, verified: overallVerified });
  res.status(201).json(r.toObject());
};

// ---- Compliance (reads locked payroll only) ----
function dueList(period: string, filing: any) {
  const n = shiftMonth(period, 1);
  const mm = period.slice(5);
  const out = [
    { kind: 'pf', label: 'PF ECR and challan (EPFO)', dueDate: `${n}-${String(filing.pfDay).padStart(2, '0')}` },
    { kind: 'esi', label: 'ESI contribution (ESIC)', dueDate: `${n}-${String(filing.esiDay).padStart(2, '0')}` },
    { kind: 'tds', label: 'TDS deposit (challan ITNS 281)', dueDate: mm === '03' ? `${n.slice(0, 4)}-${filing.tdsMarchDue}` : `${n}-${String(filing.tdsDay).padStart(2, '0')}` },
    { kind: 'pt', label: 'Professional tax (state returns)', dueDate: monthEnd(n) },
  ];
  const q: Record<string, string> = { '06': '07-31', '09': '10-31', '12': '01-31', '03': '05-31' };
  if (q[mm]) out.push({ kind: '24q', label: 'Form 24Q quarterly TDS return', dueDate: `${mm === '12' ? +period.slice(0, 4) + 1 : period.slice(0, 4)}-${q[mm]}` });
  return out;
}

/** GET /api/v1/payroll/compliance */
export const getCompliance: RequestHandler = async (req, res) => {
  const q = parse(z.object({ period: monthStr }), req.query);
  const run = await PayrollRun.findOne({ period: q.period, kind: 'Regular' }).lean();
  const rules = await rulesFor(monthEnd(q.period));
  const filings = await ComplianceFiling.find({ period: q.period }).lean();
  const calendar = dueList(q.period, rules.rules.filing).map((d) => {
    const f = filings.find((x) => x.kind === d.kind);
    return { ...d, status: f?.status || 'Pending', reference: f?.reference || '', filedOn: f?.filedOn || '', overdue: !f?.status || f.status !== 'Filed' ? d.dueDate < todayIST() : false };
  });
  if (!run || run.status !== 'Locked') return res.json({ period: q.period, locked: false, calendar, rules: { verified: rules.verified, source: rules.source, effectiveFrom: rules.effectiveFrom }, message: 'Compliance reports use locked payroll only. Lock this period first.' });
  const lines = await PayrollLine.find({ runId: run._id }).lean();
  const emps = await Employee.find({ _id: { $in: lines.map((l) => l.employeeId) } }, { status: 1 }).lean();
  const pf = lines.filter((l: any) => l.deductions.pf > 0).map((l: any) => ({ code: l.snapshot.code, name: l.snapshot.name, uan: l.snapshot.uan, pfWage: l.employer.pfWage, employee: l.deductions.pf, eps: l.employer.eps, epf: l.employer.epf }));
  const esi = lines.filter((l: any) => l.deductions.esi > 0 || l.employer.esi > 0).map((l: any) => ({ code: l.snapshot.code, name: l.snapshot.name, esic: l.snapshot.esic, gross: l.grossPaise, paidDays: l.paidDays, employee: l.deductions.esi, employer: l.employer.esi }));
  const ptByState: Record<string, { count: number; amount: number }> = {};
  for (const l of lines as any[]) if (l.deductions.pt > 0) { const s = (ptByState[l.snapshot.state] ??= { count: 0, amount: 0 }); s.count++; s.amount += l.deductions.pt; }
  const tds = lines.filter((l: any) => l.deductions.tds > 0).map((l: any) => ({ code: l.snapshot.code, name: l.snapshot.name, pan: l.snapshot.pan, gross: l.grossPaise, tds: l.deductions.tds }));
  const checks: { code: string; name: string; issue: string }[] = [];
  for (const l of lines as any[]) for (const w of l.warnings || []) if (!w.includes('attendance')) checks.push({ code: l.snapshot.code, name: l.snapshot.name, issue: w });
  void emps;
  res.json({ period: q.period, locked: true, calendar, totals: run.totals, pf, esi, pt: ptByState, tds, checks, rules: { verified: rules.verified, source: rules.source, effectiveFrom: rules.effectiveFrom } });
};

/** POST /api/v1/payroll/compliance/:period/:kind/filed */
export const postComplianceByPeriodByKindFiled: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const period = parse(monthStr, req.params.period);
  const kind = parse(z.enum(['pf', 'esi', 'tds', 'pt', '24q']), req.params.kind);
  const b = parse(z.object({ reference: reqStr(100), filedOn: dateStr }), req.body);
  const run = await PayrollRun.findOne({ period, status: 'Locked' }).lean();
  if (!run) throw badRequest('Lock payroll for this period before recording filings.');
  if (b.filedOn > todayIST()) throw badRequest('Filing date cannot be in the future.');
  const f = await ComplianceFiling.findOneAndUpdate({ period, kind }, { status: 'Filed', reference: b.reference, filedOn: b.filedOn, byUserId: c.userId }, { upsert: true, returnDocument: 'after' });
  await audit(req, 'Statutory filing recorded', 'ComplianceFiling', f._id, { period, kind, filedOn: b.filedOn });
  res.json({ ...f.toObject(), note: 'Recorded in DNAsset HRMS only. No filing or payment was submitted to any government portal.' });
};

/** CSV exports from locked payroll (HR only). Full identifiers are needed by the portals and are audited.
 * GET /api/v1/payroll/compliance/:period/export/:kind
 */
export const getComplianceByPeriodExportByKind: RequestHandler = async (req, res) => {
  const period = parse(monthStr, req.params.period);
  const kind = parse(z.enum(['pf', 'esi', 'tds', 'register']), req.params.kind);
  const run = await PayrollRun.findOne({ period, status: 'Locked' }).lean();
  if (!run) throw badRequest('Exports are available for locked payroll only.');
  const lines = (await PayrollLine.find({ runId: run._id }).sort({ 'snapshot.code': 1 }).lean()) as any[];
  const r = (p: number) => (p / 100).toFixed(2);
  let rows: (string | number)[][] = [];
  if (kind === 'pf') rows = [['Employee code', 'Name', 'UAN', 'EPF wages', 'EE share', 'EPS', 'ER EPF'], ...lines.filter((l) => l.deductions.pf > 0).map((l) => [l.snapshot.code, l.snapshot.name, l.snapshot.uan, r(l.employer.pfWage), r(l.deductions.pf), r(l.employer.eps), r(l.employer.epf)])];
  if (kind === 'esi') rows = [['Employee code', 'Name', 'IP number', 'Paid days', 'Gross', 'EE', 'ER'], ...lines.filter((l) => l.deductions.esi > 0).map((l) => [l.snapshot.code, l.snapshot.name, l.snapshot.esic, l.paidDays, r(l.grossPaise), r(l.deductions.esi), r(l.employer.esi)])];
  if (kind === 'tds') rows = [['Employee code', 'Name', 'PAN', 'Gross', 'TDS'], ...lines.filter((l) => l.deductions.tds > 0).map((l) => [l.snapshot.code, l.snapshot.name, l.snapshot.pan, r(l.grossPaise), r(l.deductions.tds)])];
  if (kind === 'register') rows = [['Employee code', 'Name', 'Department', 'Paid days', 'LOP', 'Basic', 'HRA', 'Special', 'Gross', 'Reimbursement', 'Adjustment', 'PF', 'ESI', 'PT', 'TDS', 'Net'], ...lines.map((l) => [l.snapshot.code, l.snapshot.name, l.snapshot.dept, l.paidDays, l.lopDays, r(l.earnings.basic), r(l.earnings.hra), r(l.earnings.special), r(l.grossPaise), r(l.reimbursementPaise), r(l.earnings.adjustment || 0), r(l.deductions.pf), r(l.deductions.esi), r(l.deductions.pt), r(l.deductions.tds), r(l.netPaise)])];
  const csv = rows.map((row) => row.map((v) => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; }).join(',')).join('\r\n');
  await audit(req, 'Compliance export downloaded', 'PayrollRun', run._id, { period, kind });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${kind}-${period}.csv"`);
  res.send('﻿' + csv);
};
