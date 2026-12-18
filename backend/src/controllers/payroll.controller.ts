import type { RequestHandler } from 'express';
import { and, asc, desc, eq, gte, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import {
  complianceFilings,
  employees,
  expenses,
  payrollAdjustments,
  payrollLines,
  payrollRunApprovalHistory,
  payrollRuns,
  statutoryRuleSets,
} from '../db/schema/index.js';
import { fromDbDate, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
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
import {
  DEFAULT_RULE_META,
  DEFAULT_RULES,
  DEFAULT_RULES_SOURCE,
  evaluateOverallVerification,
  RULE_VERIFICATION_STATUSES,
  rulesFor,
  type RuleKey,
  type RuleMetaMap,
} from '../services/statutory.js';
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

function maskLineSnapshot<T extends { snapshot: Record<string, any> | null }>(l: T) {
  const snap = l.snapshot || {};
  return {
    ...l,
    snapshot: {
      ...snap,
      pan: mask(snap.pan || ''),
      uan: mask(snap.uan || ''),
      bankAccount: mask(snap.bankAccount || ''),
      esic: mask(snap.esic || ''),
    },
  };
}

/** GET /api/v1/payroll/runs */
export const getRuns: RequestHandler = async (_req, res) => {
  const db = getDb();
  const today = todayIST();
  const runs = await db
    .select()
    .from(payrollRuns)
    .where(eq(payrollRuns.kind, 'Regular'))
    .orderBy(desc(payrollRuns.period))
    .limit(60);
  res.json({
    items: runs.map((r) => {
      const { ruleSnapshot: _rs, ...rest } = r;
      return withId(rest);
    }),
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
  const db = getDb();
  const id = parse(objectId, req.params.id);
  let [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, id)).limit(1);
  if (!run) throw notFound('Payroll run');
  const windowOpen = isPayrollProcessingWindowOpen();
  if (run.status === 'Draft' && windowOpen) {
    await calculateRun(req, run.period);
    run = (await db.select().from(payrollRuns).where(eq(payrollRuns.id, id)).limit(1))[0] || run;
  }
  const lines = await db
    .select()
    .from(payrollLines)
    .where(eq(payrollLines.runId, run.id))
    .orderBy(sql`${payrollLines.snapshot}->>'code' ASC`);
  res.json({
    run: withId(run),
    processingWindow: { open: windowOpen, today: todayIST() },
    lines: lines.map((l) => maskLineSnapshot(withId(l))),
  });
};

/** Recalculate is the same POST; it is refused for locked runs.
 * POST /api/v1/payroll/runs/:id/recalculate
 */
export const postRunsByIdRecalculate: RequestHandler = async (req, res) => {
  assertPayrollProcessingWindowOpen();
  const db = getDb();
  const [run] = await db.select({ period: payrollRuns.period }).from(payrollRuns).where(eq(payrollRuns.id, parse(objectId, req.params.id))).limit(1);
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
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [run] = await db
    .delete(payrollRuns)
    .where(and(eq(payrollRuns.id, id), eq(payrollRuns.status, 'Draft')))
    .returning();
  if (!run) throw conflict('Only draft runs can be discarded.');
  await db.delete(payrollLines).where(and(eq(payrollLines.runId, id), eq(payrollLines.status, 'Draft')));
  await db.update(expenses).set({ reservedByRunId: null, updatedAt: new Date() }).where(eq(expenses.reservedByRunId, id));
  await audit(req, 'Payroll draft discarded', 'PayrollRun', id, { period: run.period });
  res.json({ ok: true });
};

// ---- Adjustments (the only way to correct locked payroll) ----
/** GET /api/v1/payroll/adjustments */
export const getAdjustments: RequestHandler = async (_req, res) => {
  const db = getDb();
  const rows = await db
    .select({
      adj: payrollAdjustments,
      emp: { id: employees.id, code: employees.code, name: employees.name },
    })
    .from(payrollAdjustments)
    .leftJoin(employees, eq(payrollAdjustments.employeeId, employees.id))
    .orderBy(desc(payrollAdjustments.createdAt))
    .limit(300);
  res.json({
    items: rows.map(({ adj, emp }) => ({
      ...withId(adj),
      employeeId: emp ? { id: emp.id, _id: emp.id, code: emp.code, name: emp.name } : adj.employeeId,
    })),
  });
};

/** POST /api/v1/payroll/adjustments */
export const postAdjustments: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(
    z.object({
      employeeId: objectId,
      sourcePeriod: monthStr,
      amount: z.coerce.number().finite().refine((n) => n !== 0, 'Amount cannot be zero.'),
      reason: reqStr(300),
    }),
    req.body,
  );
  if (isSelf(c, b.employeeId)) throw badRequest('You cannot create a payroll adjustment for yourself.');
  const [locked] = await db
    .select({ id: payrollRuns.id })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.period, b.sourcePeriod), eq(payrollRuns.status, 'Locked')))
    .limit(1);
  if (!locked) throw badRequest('Adjustments correct locked periods. That period is not locked; recalculate it instead.');
  const [a] = await db
    .insert(payrollAdjustments)
    .values({
      employeeId: b.employeeId,
      sourcePeriod: b.sourcePeriod,
      amountPaise: Math.round(b.amount * 100),
      reason: b.reason,
      createdBy: c.userId,
    })
    .returning();
  await audit(req, 'Payroll adjustment created', 'PayrollAdjustment', a.id, { sourcePeriod: b.sourcePeriod, amountPaise: a.amountPaise });
  res.status(201).json(withId(a));
};

/** PATCH /api/v1/payroll/adjustments/:id */
export const patchAdjustmentsById: RequestHandler = async (req, res) => {
  const db = getDb();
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
  const [existing] = await db.select().from(payrollAdjustments).where(eq(payrollAdjustments.id, id)).limit(1);
  if (!existing) throw notFound('Adjustment');
  if (existing.status === 'Applied') throw conflict('Applied adjustments are locked in payroll and cannot be edited.');
  const patch: Partial<typeof payrollAdjustments.$inferInsert> = { updatedAt: new Date() };
  if (b.sourcePeriod !== undefined) {
    const [locked] = await db
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(and(eq(payrollRuns.period, b.sourcePeriod), eq(payrollRuns.status, 'Locked')))
      .limit(1);
    if (!locked) throw badRequest('Adjustments correct locked periods. That period is not locked; recalculate it instead.');
    patch.sourcePeriod = b.sourcePeriod;
  }
  if (b.amount !== undefined) patch.amountPaise = Math.round(b.amount * 100);
  if (b.reason !== undefined) patch.reason = b.reason;
  if (b.status !== undefined) patch.status = b.status;

  const [updated] = await db.update(payrollAdjustments).set(patch).where(eq(payrollAdjustments.id, id)).returning();
  await audit(req, 'Payroll adjustment updated', 'PayrollAdjustment', id, {
    sourcePeriod: updated.sourcePeriod,
    amountPaise: updated.amountPaise,
    status: updated.status,
  });
  res.json(withId(updated));
};

/** POST /api/v1/payroll/adjustments/:id/cancel */
export const postAdjustmentsByIdCancel: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [a] = await db
    .update(payrollAdjustments)
    .set({ status: 'Cancelled', updatedAt: new Date() })
    .where(and(eq(payrollAdjustments.id, id), eq(payrollAdjustments.status, 'Pending')))
    .returning();
  if (!a) throw conflict('Only pending adjustments can be cancelled.');
  await audit(req, 'Payroll adjustment cancelled', 'PayrollAdjustment', a.id, {});
  res.json(withId(a));
};

/** DELETE /api/v1/payroll/adjustments/:id */
export const deleteAdjustmentsById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [a] = await db
    .delete(payrollAdjustments)
    .where(and(eq(payrollAdjustments.id, id), eq(payrollAdjustments.status, 'Cancelled')))
    .returning();
  if (!a) throw conflict('Only cancelled adjustments can be deleted. Cancel a pending adjustment first.');
  await audit(req, 'Payroll adjustment deleted', 'PayrollAdjustment', id, {
    employeeId: a.employeeId,
    sourcePeriod: a.sourcePeriod,
    amountPaise: a.amountPaise,
  });
  res.json({ ok: true, id });
};

// ---- Payslips: employees see only their own locked lines ----
/** GET /api/v1/payroll/payslips */
export const getPayslips: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) return res.json({ items: [] });
  const lines = await db
    .select({
      id: payrollLines.id,
      period: payrollLines.period,
      kind: payrollLines.kind,
      runCode: payrollLines.runCode,
      title: payrollLines.title,
      paymentType: payrollLines.paymentType,
      paymentDate: payrollLines.paymentDate,
      paymentRef: payrollLines.paymentRef,
      grossPaise: payrollLines.grossPaise,
      netPaise: payrollLines.netPaise,
      paidDays: payrollLines.paidDays,
    })
    .from(payrollLines)
    .where(and(eq(payrollLines.employeeId, c.employeeId), inArray(payrollLines.status, ['Locked', 'Paid'])))
    .orderBy(desc(payrollLines.period), desc(payrollLines.createdAt));
  res.json({ items: lines.map((l) => withId(l)) });
};

/** GET /api/v1/payroll/payslips/:lineId */
export const getPayslipsByLineId: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const [l] = await db.select().from(payrollLines).where(eq(payrollLines.id, parse(objectId, req.params.lineId))).limit(1);
  if (!l || !['Locked', 'Paid'].includes(l.status) || (!isHR(c) && !isSelf(c, l.employeeId))) throw notFound('Payslip');
  await audit(req, 'Payslip viewed', 'PayrollLine', l.id, { period: l.period, kind: l.kind || 'Regular' });
  res.json(maskLineSnapshot(withId(l)));
};

// ---- Off-cycle & Supplemental Payroll ----
/** GET /api/v1/payroll/special */
export const getSpecialRuns: RequestHandler = async (req, res) => {
  const db = getDb();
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
  const kindFilter = q.kind ? eq(payrollRuns.kind, q.kind) : inArray(payrollRuns.kind, ['Off-cycle', 'Supplemental']);
  const conds: SQL[] = [kindFilter];
  if (q.status) conds.push(eq(payrollRuns.status, q.status));
  if (q.period) conds.push(eq(payrollRuns.period, q.period));
  if (q.paymentType) conds.push(eq(payrollRuns.paymentType, q.paymentType));

  const runs = await db
    .select()
    .from(payrollRuns)
    .where(and(...conds))
    .orderBy(desc(payrollRuns.createdAt))
    .limit(120);
  const runIds = runs.map((r) => r.id);
  const [lines, histRows] = await Promise.all([
    runIds.length
      ? db
          .select({
            runId: payrollLines.runId,
            employeeId: payrollLines.employeeId,
            snapshot: payrollLines.snapshot,
            grossPaise: payrollLines.grossPaise,
            totalDeductionsPaise: payrollLines.totalDeductionsPaise,
            netPaise: payrollLines.netPaise,
            outstandingBalancePaise: payrollLines.outstandingBalancePaise,
          })
          .from(payrollLines)
          .where(inArray(payrollLines.runId, runIds))
      : [],
    runIds.length
      ? db
          .select()
          .from(payrollRunApprovalHistory)
          .where(inArray(payrollRunApprovalHistory.runId, runIds))
          .orderBy(asc(payrollRunApprovalHistory.at))
      : [],
  ]);

  const linesByRun = new Map<string, typeof lines>();
  for (const l of lines) {
    const list = linesByRun.get(l.runId) || [];
    list.push(l);
    linesByRun.set(l.runId, list);
  }
  const histByRun = new Map<string, any[]>();
  for (const h of histRows) {
    const list = histByRun.get(h.runId) || [];
    list.push({ ...withId(h), by: h.byUserId });
    histByRun.set(h.runId, list);
  }

  let items = runs.map((r) => {
    const { ruleSnapshot: _rs, ...rest } = r;
    const rLines = linesByRun.get(r.id) || [];
    const first = rLines[0]?.snapshot as any;
    const employeeLabel = rLines.length > 1 ? `${rLines.length} employees` : first ? `${first.name} (${first.code})` : '—';
    const deptLabel = rLines.length > 1 ? 'Multiple' : first?.dept || '—';
    return {
      ...withId(rest),
      approvalHistory: histByRun.get(r.id) || [],
      employeeLabel,
      deptLabel,
      employeeCount: rLines.length,
    };
  });

  if (q.q?.trim()) {
    const term = q.q.trim().toLowerCase();
    items = items.filter(
      (it) =>
        String(it.runCode || '').toLowerCase().includes(term) ||
        String(it.title || '').toLowerCase().includes(term) ||
        String(it.employeeLabel || '').toLowerCase().includes(term) ||
        String(it.paymentType || '').toLowerCase().includes(term),
    );
  }

  const allSameKind = await db
    .select({ status: payrollRuns.status, totals: payrollRuns.totals })
    .from(payrollRuns)
    .where(kindFilter);
  const summary = {
    totalRuns: allSameKind.length,
    totalEmployees: allSameKind.reduce((s, x) => s + ((x.totals as any)?.employees || 0), 0),
    totalGrossPaise: allSameKind.reduce((s, x) => s + ((x.totals as any)?.gross || 0), 0),
    pendingApproval: allSameKind.filter((x) => x.status === 'Pending Approval').length,
    approved: allSameKind.filter((x) => x.status === 'Approved').length,
    processing: allSameKind.filter((x) => x.status === 'Processing').length,
    paid: allSameKind.filter((x) => x.status === 'Paid').length,
    failed: allSameKind.filter((x) => x.status === 'Failed').length,
  };

  res.json({ items, summary, offcycleTypes: OFFCYCLE_TYPES, supplementalTypes: SUPPLEMENTAL_TYPES });
};

/** GET /api/v1/payroll/special/:id */
export const getSpecialRunById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [run] = await db
    .select()
    .from(payrollRuns)
    .where(and(eq(payrollRuns.id, id), inArray(payrollRuns.kind, ['Off-cycle', 'Supplemental'])))
    .limit(1);
  if (!run) throw notFound('Payroll run');
  const [lines, hist] = await Promise.all([
    db
      .select()
      .from(payrollLines)
      .where(eq(payrollLines.runId, run.id))
      .orderBy(sql`${payrollLines.snapshot}->>'code' ASC`),
    db
      .select()
      .from(payrollRunApprovalHistory)
      .where(eq(payrollRunApprovalHistory.runId, run.id))
      .orderBy(asc(payrollRunApprovalHistory.at)),
  ]);
  res.json({
    run: { ...withId(run), approvalHistory: hist.map((h) => ({ ...withId(h), by: h.byUserId })) },
    lines: lines.map((l) => maskLineSnapshot(withId(l))),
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
  const db = getDb();
  const q = parse(z.object({ kind: str(30).optional(), period: str(10).optional() }), req.query);
  const conds: SQL[] = [inArray(payrollRuns.status, ['Locked', 'Paid', 'Approved', 'Processing', 'Pending Approval', 'Rejected', 'Failed'])];
  if (q.kind) conds.push(eq(payrollRuns.kind, q.kind));
  if (q.period) conds.push(eq(payrollRuns.period, q.period));
  const items = await db
    .select()
    .from(payrollRuns)
    .where(and(...conds))
    .orderBy(desc(payrollRuns.createdAt))
    .limit(200);
  res.json({
    items: items.map((r) => {
      const { ruleSnapshot: _rs, ...rest } = r;
      return withId(rest);
    }),
  });
};

// ---- Statutory rule sets (effective-dated) ----
/** GET /api/v1/payroll/rules */
export const getRules: RequestHandler = async (_req, res) => {
  const db = getDb();
  const [sets, activeCountRows, current] = await Promise.all([
    db.select().from(statutoryRuleSets).orderBy(desc(statutoryRuleSets.effectiveFrom)),
    db.select({ count: sql<number>`count(*)::int` }).from(employees).where(ne(employees.status, 'Exited')),
    rulesFor(todayIST()),
  ]);
  const activeEmployeeCount = activeCountRows[0]?.count ?? 0;
  res.json({
    items: sets.map((s) => ({
      ...withId(s),
      effectiveFrom: fromDbDate(s.effectiveFrom),
      effectiveTo: fromDbDate(s.effectiveTo),
    })),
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
  const db = getDb();
  const b = parse(
    z.object({
      effectiveFrom: dateStr,
      effectiveTo: z.union([z.literal(''), dateStr]).optional(),
      rules: z.record(z.string(), z.any()),
      ruleMeta: z
        .object({
          pf: ruleMetaItemSchema,
          esi: ruleMetaItemSchema,
          pt: ruleMetaItemSchema,
          tds: ruleMetaItemSchema,
        })
        .optional(),
      source: reqStr(500),
      notes: str(2000).optional(),
      verified: z.boolean().default(false),
    }),
    req.body,
  );
  const [lockedAfter] = await db
    .select({ period: payrollRuns.period })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.status, 'Locked'), gte(payrollRuns.period, b.effectiveFrom.slice(0, 7))))
    .limit(1);
  if (lockedAfter) throw badRequest(`Payroll ${lockedAfter.period} is already locked; new rules must take effect after it.`);
  const merged = { ...DEFAULT_RULES, ...(b.rules as any) };
  for (const k of ['pf', 'esi', 'pt', 'tds', 'gratuity', 'filing']) {
    if (typeof merged[k] !== 'object') throw badRequest(`Rule section "${k}" is missing.`);
  }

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
  const [r] = await db
    .insert(statutoryRuleSets)
    .values({
      effectiveFrom: b.effectiveFrom,
      effectiveTo: b.effectiveTo || null,
      source: b.source,
      notes: b.notes || '',
      rules: merged,
      ruleMeta: mergedMeta,
      verified: overallVerified,
      createdBy: c.userId,
    })
    .returning();
  await audit(req, 'Statutory rules added', 'StatutoryRuleSet', r.id, { effectiveFrom: b.effectiveFrom, verified: overallVerified });
  res.status(201).json({ ...withId(r), effectiveFrom: fromDbDate(r.effectiveFrom), effectiveTo: fromDbDate(r.effectiveTo) });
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
  const db = getDb();
  const q = parse(z.object({ period: monthStr }), req.query);
  const [run] = await db
    .select()
    .from(payrollRuns)
    .where(and(eq(payrollRuns.period, q.period), eq(payrollRuns.kind, 'Regular')))
    .limit(1);
  const rules = await rulesFor(monthEnd(q.period));
  const filings = await db.select().from(complianceFilings).where(eq(complianceFilings.period, q.period));
  const calendar = dueList(q.period, rules.rules.filing).map((d) => {
    const f = filings.find((x) => x.kind === d.kind);
    return {
      ...d,
      status: f?.status || 'Pending',
      reference: f?.reference || '',
      filedOn: fromDbDate(f?.filedOn),
      overdue: !f?.status || f.status !== 'Filed' ? d.dueDate < todayIST() : false,
    };
  });
  if (!run || run.status !== 'Locked') {
    return res.json({
      period: q.period,
      locked: false,
      calendar,
      rules: { verified: rules.verified, source: rules.source, effectiveFrom: rules.effectiveFrom },
      message: 'Compliance reports use locked payroll only. Lock this period first.',
    });
  }
  const lines = await db.select().from(payrollLines).where(eq(payrollLines.runId, run.id));
  const pf = lines
    .filter((l: any) => l.deductions?.pf > 0)
    .map((l: any) => ({
      code: l.snapshot.code,
      name: l.snapshot.name,
      uan: l.snapshot.uan,
      pfWage: l.employer.pfWage,
      employee: l.deductions.pf,
      eps: l.employer.eps,
      epf: l.employer.epf,
    }));
  const esi = lines
    .filter((l: any) => l.deductions?.esi > 0 || l.employer?.esi > 0)
    .map((l: any) => ({
      code: l.snapshot.code,
      name: l.snapshot.name,
      esic: l.snapshot.esic,
      gross: l.grossPaise,
      paidDays: l.paidDays,
      employee: l.deductions.esi,
      employer: l.employer.esi,
    }));
  const ptByState: Record<string, { count: number; amount: number }> = {};
  for (const l of lines as any[]) {
    if (l.deductions?.pt > 0) {
      const s = (ptByState[l.snapshot.state] ??= { count: 0, amount: 0 });
      s.count++;
      s.amount += l.deductions.pt;
    }
  }
  const tds = lines
    .filter((l: any) => l.deductions?.tds > 0)
    .map((l: any) => ({ code: l.snapshot.code, name: l.snapshot.name, pan: l.snapshot.pan, gross: l.grossPaise, tds: l.deductions.tds }));
  const checks: { code: string; name: string; issue: string }[] = [];
  for (const l of lines as any[]) {
    for (const w of l.warnings || []) {
      if (!w.includes('attendance')) checks.push({ code: l.snapshot.code, name: l.snapshot.name, issue: w });
    }
  }
  res.json({
    period: q.period,
    locked: true,
    calendar,
    totals: run.totals,
    pf,
    esi,
    pt: ptByState,
    tds,
    checks,
    rules: { verified: rules.verified, source: rules.source, effectiveFrom: rules.effectiveFrom },
  });
};

/** POST /api/v1/payroll/compliance/:period/:kind/filed */
export const postComplianceByPeriodByKindFiled: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const period = parse(monthStr, req.params.period);
  const kind = parse(z.enum(['pf', 'esi', 'tds', 'pt', '24q']), req.params.kind);
  const b = parse(z.object({ reference: reqStr(100), filedOn: dateStr }), req.body);
  const [run] = await db
    .select({ id: payrollRuns.id })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.period, period), eq(payrollRuns.status, 'Locked')))
    .limit(1);
  if (!run) throw badRequest('Lock payroll for this period before recording filings.');
  if (b.filedOn > todayIST()) throw badRequest('Filing date cannot be in the future.');
  const now = new Date();
  const [f] = await db
    .insert(complianceFilings)
    .values({ period, kind, status: 'Filed', reference: b.reference, filedOn: b.filedOn, byUserId: c.userId })
    .onConflictDoUpdate({
      target: [complianceFilings.period, complianceFilings.kind],
      set: { status: 'Filed', reference: b.reference, filedOn: b.filedOn, byUserId: c.userId, updatedAt: now },
    })
    .returning();
  await audit(req, 'Statutory filing recorded', 'ComplianceFiling', f.id, { period, kind, filedOn: b.filedOn });
  res.json({ ...withId(f), filedOn: fromDbDate(f.filedOn), note: 'Recorded in DNAsset HRMS only. No filing or payment was submitted to any government portal.' });
};

/** CSV exports from locked payroll (HR only). Full identifiers are needed by the portals and are audited.
 * GET /api/v1/payroll/compliance/:period/export/:kind
 */
export const getComplianceByPeriodExportByKind: RequestHandler = async (req, res) => {
  const db = getDb();
  const period = parse(monthStr, req.params.period);
  const kind = parse(z.enum(['pf', 'esi', 'tds', 'register']), req.params.kind);
  const [run] = await db
    .select({ id: payrollRuns.id })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.period, period), eq(payrollRuns.status, 'Locked')))
    .limit(1);
  if (!run) throw badRequest('Exports are available for locked payroll only.');
  const lines = (await db
    .select()
    .from(payrollLines)
    .where(eq(payrollLines.runId, run.id))
    .orderBy(sql`${payrollLines.snapshot}->>'code' ASC`)) as any[];
  const r = (p: number) => (p / 100).toFixed(2);
  let rows: (string | number)[][] = [];
  if (kind === 'pf') {
    rows = [
      ['Employee code', 'Name', 'UAN', 'EPF wages', 'EE share', 'EPS', 'ER EPF'],
      ...lines.filter((l) => l.deductions.pf > 0).map((l) => [l.snapshot.code, l.snapshot.name, l.snapshot.uan, r(l.employer.pfWage), r(l.deductions.pf), r(l.employer.eps), r(l.employer.epf)]),
    ];
  }
  if (kind === 'esi') {
    rows = [
      ['Employee code', 'Name', 'IP number', 'Paid days', 'Gross', 'EE', 'ER'],
      ...lines.filter((l) => l.deductions.esi > 0).map((l) => [l.snapshot.code, l.snapshot.name, l.snapshot.esic, l.paidDays, r(l.grossPaise), r(l.deductions.esi), r(l.employer.esi)]),
    ];
  }
  if (kind === 'tds') {
    rows = [
      ['Employee code', 'Name', 'PAN', 'Gross', 'TDS'],
      ...lines.filter((l) => l.deductions.tds > 0).map((l) => [l.snapshot.code, l.snapshot.name, l.snapshot.pan, r(l.grossPaise), r(l.deductions.tds)]),
    ];
  }
  if (kind === 'register') {
    rows = [
      ['Employee code', 'Name', 'Department', 'Paid days', 'LOP', 'Basic', 'HRA', 'Special', 'Gross', 'Reimbursement', 'Adjustment', 'PF', 'ESI', 'PT', 'TDS', 'Net'],
      ...lines.map((l) => [
        l.snapshot.code,
        l.snapshot.name,
        l.snapshot.dept,
        l.paidDays,
        l.lopDays,
        r(l.earnings.basic),
        r(l.earnings.hra),
        r(l.earnings.special),
        r(l.grossPaise),
        r(l.reimbursementPaise),
        r(l.earnings.adjustment || 0),
        r(l.deductions.pf),
        r(l.deductions.esi),
        r(l.deductions.pt),
        r(l.deductions.tds),
        r(l.netPaise),
      ]),
    ];
  }
  const csv = rows
    .map((row) =>
      row
        .map((v) => {
          const s = String(v ?? '');
          const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
          return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        })
        .join(','),
    )
    .join('\r\n');
  await audit(req, 'Compliance export downloaded', 'PayrollRun', run.id, { period, kind });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${kind}-${period}.csv"`);
  res.send('\uFEFF' + csv);
};
