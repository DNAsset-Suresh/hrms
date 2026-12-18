import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { BenefitEnrollment, BenefitPlan, Employee, PayrollRun, SalaryRevision } from '../models/index.js';
import { isHR, isSelf } from '../services/access.js';
import { audit } from '../services/audit.js';
import { ctcAt, revisionsByEmployee } from '../services/compensation.js';
import { getSettings } from '../services/settings.js';
import { annualTax, esiFor, pfFor, professionalTax, rulesFor, structureFor } from '../services/statutory.js';
import { addDays, todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { dateStr, objectId, parse, reqStr, rupeesToPaise, str, z } from '../validators/common.js';

async function breakdown(
  annualCtcPaise: number,
  state: string,
  date: string,
  taxProfile?: { regime?: 'New' | 'Old'; declaredDeductionsPaise?: number } | null,
) {
  const s = await getSettings();
  const { rules, verified, source } = await rulesFor(date);
  const st = structureFor(rules, annualCtcPaise, s.payroll as any);
  const pf = pfFor(rules, st.basic);
  const esi = esiFor(rules, st.gross, st.gross);
  const pt = professionalTax(rules, state, st.gross, +date.slice(5, 7));
  const tdsAnnual = annualTax(rules, st.gross * 12, taxProfile);
  const tds = Math.round(tdsAnnual / 12 / 100) * 100;
  return { structure: st, monthly: { pf: pf.employee, esi: esi.employee, pt, tds, net: st.gross - pf.employee - esi.employee - pt - tds }, employer: { pf: pf.employee, esi: esi.employer }, annualTaxPaise: tdsAnnual, rules: { verified, source } };
}

/** Salary calculator (any signed-in user; it uses only the CTC entered).
 * GET /api/v1/compensation/calculator
 */
export const getCalculator: RequestHandler = async (req, res) => {
  const q = parse(z.object({ ctc: rupeesToPaise, state: str(60).default('Karnataka') }), req.query);
  res.json(await breakdown(q.ctc, q.state, todayIST()));
};

/** GET /api/v1/compensation/employee/:id */
export const getEmployeeById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  // Pay is visible to HR and the employee only — never to managers by reporting line.
  if (!isHR(c) && !isSelf(c, id)) throw notFound('Employee');
  const e = await Employee.findById(id).lean();
  if (!e) throw notFound('Employee');
  const revs = await SalaryRevision.find({ employeeId: id }).sort({ effectiveFrom: -1 }).lean();
  const t = todayIST();
  const current = ctcAt(e.ctcPaise, revs as any, t);
  const upcoming = revs.filter((r) => r.effectiveFrom! > t);
  const taxProfile = {
    regime: (e as any).taxProfile?.regime === 'Old' ? ('Old' as const) : ('New' as const),
    declaredDeductionsPaise: (e as any).taxProfile?.declaredDeductionsPaise || 0,
    notes: (e as any).taxProfile?.notes || '',
  };
  res.json({
    employee: { id: String(e._id), code: e.code, name: e.name, state: e.state },
    currentCtcPaise: current,
    taxProfile,
    breakdown: await breakdown(current, e.state, t, taxProfile),
    revisions: revs,
    upcoming,
  });
};

/** POST /api/v1/compensation/revisions */
export const postRevisions: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ employeeId: objectId, ctc: rupeesToPaise, effectiveFrom: dateStr, reason: reqStr(300) }), req.body);
  if (isSelf(c, b.employeeId)) throw forbidden('You cannot revise your own salary.');
  const e = await Employee.findById(b.employeeId).lean();
  if (!e || e.status === 'Exited') throw notFound('Employee');
  if (b.effectiveFrom < e.doj) throw badRequest('A revision cannot take effect before the joining date.');
  const locked = await PayrollRun.findOne({ status: 'Locked', period: { $gte: b.effectiveFrom.slice(0, 7) } }).lean();
  if (locked) throw badRequest(`Payroll ${locked.period} is locked. Use an effective date after it and a payroll adjustment for arrears.`);
  const revMap = await revisionsByEmployee([e._id]);
  const revs = revMap.get(String(e._id)) || [];
  if (revs.some((r) => r.effectiveFrom >= b.effectiveFrom)) throw conflict('A revision on or after this date already exists. Revisions must be added in date order.');
  const previous = ctcAt(e.ctcPaise, revs, addDays(b.effectiveFrom, -1));
  const r = await SalaryRevision.create({ employeeId: e._id, previousCtcPaise: previous, ctcPaise: b.ctc, effectiveFrom: b.effectiveFrom, reason: b.reason, byUserId: c.userId });
  await audit(req, 'Salary revision added', 'SalaryRevision', r._id, { employeeId: String(e._id), effectiveFrom: b.effectiveFrom });
  res.status(201).json(r.toObject());
};

/** GET /api/v1/compensation/revisions */
export const getRevisions: RequestHandler = async (_req, res) => {
  res.json({ items: await SalaryRevision.find().sort({ effectiveFrom: -1 }).limit(500).populate('employeeId', 'code name').lean() });
};

// ---- Benefits ----
/** GET /api/v1/compensation/benefits */
export const getBenefits: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const plans = await BenefitPlan.find({ active: true }).sort({ name: 1 }).lean();
  const mine = c.employeeId ? await BenefitEnrollment.find({ employeeId: c.employeeId, status: 'Enrolled' }).lean() : [];
  const counts = isHR(c) ? await BenefitEnrollment.aggregate([{ $match: { status: 'Enrolled' } }, { $group: { _id: '$planId', n: { $sum: 1 } } }]) : [];
  res.json({ plans: plans.map((p) => ({ ...p, enrolled: mine.some((m) => String(m.planId) === String(p._id)), enrolledCount: counts.find((x: any) => String(x._id) === String(p._id))?.n })) });
};

/** POST /api/v1/compensation/benefits */
export const postBenefits: RequestHandler = async (req, res) => {
  const b = parse(z.object({ name: reqStr(100), kind: reqStr(60), description: str(500).optional(), employerCost: rupeesToPaise.default(0), auto: z.boolean().default(false) }), req.body);
  const p = await BenefitPlan.create({ name: b.name, kind: b.kind, description: b.description, employerCostPaise: b.employerCost, auto: b.auto });
  let enrolled = 0;
  if (b.auto) {
    const emps = await Employee.find({ status: { $ne: 'Exited' } }, { _id: 1, doj: 1 }).lean();
    const r = await BenefitEnrollment.bulkWrite(emps.map((e) => ({ updateOne: { filter: { employeeId: e._id, planId: p._id }, update: { $setOnInsert: { employeeId: e._id, planId: p._id, since: todayIST(), status: 'Enrolled' } }, upsert: true } })));
    enrolled = r.upsertedCount;
  }
  await audit(req, 'Benefit plan created', 'BenefitPlan', p._id, { name: b.name, auto: b.auto, enrolled });
  res.status(201).json({ ...p.toObject(), enrolled });
};

/** PATCH /api/v1/compensation/benefits/:planId */
export const patchBenefitsByPlanId: RequestHandler = async (req, res) => {
  const planId = parse(objectId, req.params.planId);
  const b = parse(
    z.object({
      name: reqStr(100).optional(),
      kind: reqStr(60).optional(),
      description: str(500).optional(),
      employerCost: rupeesToPaise.optional(),
      auto: z.boolean().optional(),
    }),
    req.body,
  );
  const p = await BenefitPlan.findById(planId);
  if (!p) throw notFound('Benefit plan');
  const wasAuto = !!p.auto;
  if (b.name !== undefined) p.name = b.name;
  if (b.kind !== undefined) p.kind = b.kind;
  if (b.description !== undefined) p.description = b.description;
  if (b.employerCost !== undefined) p.employerCostPaise = b.employerCost;
  if (b.auto !== undefined) p.auto = b.auto;
  await p.save();
  if (!wasAuto && p.auto) {
    const emps = await Employee.find({ status: { $ne: 'Exited' } }, { _id: 1 }).lean();
    if (emps.length) {
      await BenefitEnrollment.bulkWrite(
        emps.map((e) => ({
          updateOne: {
            filter: { employeeId: e._id, planId: p._id },
            update: { $setOnInsert: { employeeId: e._id, planId: p._id, since: todayIST(), status: 'Enrolled' } },
            upsert: true,
          },
        })),
      );
    }
  }
  await audit(req, 'Benefit plan updated', 'BenefitPlan', p._id, { name: p.name, auto: p.auto });
  res.json(p.toObject());
};

/** DELETE /api/v1/compensation/benefits/:planId */
export const deleteBenefitsByPlanId: RequestHandler = async (req, res) => {
  const planId = parse(objectId, req.params.planId);
  const existing = await BenefitPlan.findById(planId).lean();
  if (!existing) throw notFound('Benefit plan');
  await BenefitEnrollment.deleteMany({ planId });
  await BenefitPlan.deleteOne({ _id: planId });
  await audit(req, 'Benefit plan deleted', 'BenefitPlan', planId, { name: existing.name });
  res.json({ ok: true, id: String(planId) });
};

/** POST /api/v1/compensation/benefits/:planId/enroll */
export const postBenefitsByPlanIdEnroll: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const planId = parse(objectId, req.params.planId);
  const b = parse(z.object({ employeeId: objectId.optional() }), req.body);
  const employeeId = b.employeeId || (c.employeeId ? String(c.employeeId) : null);
  if (!employeeId) throw badRequest('Choose an employee.');
  if (!isHR(c) && !isSelf(c, employeeId)) throw forbidden();
  const plan = await BenefitPlan.findById(planId).lean();
  if (!plan?.active) throw notFound('Benefit plan');
  const r = await BenefitEnrollment.findOneAndUpdate({ employeeId, planId }, { $set: { status: 'Enrolled' }, $setOnInsert: { since: todayIST() } }, { upsert: true, returnDocument: 'after' });
  await audit(req, 'Benefit enrolled', 'BenefitEnrollment', r._id, { planId });
  res.json(r.toObject());
};

/** POST /api/v1/compensation/benefits/:planId/leave */
export const postBenefitsByPlanIdLeave: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const planId = parse(objectId, req.params.planId);
  const b = parse(z.object({ employeeId: objectId.optional() }), req.body);
  const employeeId = b.employeeId || (c.employeeId ? String(c.employeeId) : null);
  if (!employeeId || (!isHR(c) && !isSelf(c, employeeId))) throw forbidden();
  const plan = await BenefitPlan.findById(planId).lean();
  if (plan?.auto && !isHR(c)) throw badRequest('This is an automatic company benefit. Contact HR to opt out.');
  const r = await BenefitEnrollment.findOneAndUpdate({ employeeId, planId, status: 'Enrolled' }, { status: 'Ended' }, { returnDocument: 'after' });
  if (!r) throw notFound('Enrollment');
  await audit(req, 'Benefit ended', 'BenefitEnrollment', r._id, { planId });
  res.json(r.toObject());
};
