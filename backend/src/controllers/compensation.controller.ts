import type { RequestHandler } from 'express';
import { and, asc, desc, eq, gte, ne, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { benefitEnrollments, benefitPlans, employees, payrollRuns, salaryRevisions } from '../db/schema/index.js';
import { fromDbDate, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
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
  return {
    structure: st,
    monthly: { pf: pf.employee, esi: esi.employee, pt, tds, net: st.gross - pf.employee - esi.employee - pt - tds },
    employer: { pf: pf.employee, esi: esi.employer },
    annualTaxPaise: tdsAnnual,
    rules: { verified, source },
  };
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
  const db = getDb();
  const id = parse(objectId, req.params.id);
  // Pay is visible to HR and the employee only — never to managers by reporting line.
  if (!isHR(c) && !isSelf(c, id)) throw notFound('Employee');
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  const revRows = await db
    .select()
    .from(salaryRevisions)
    .where(eq(salaryRevisions.employeeId, id))
    .orderBy(desc(salaryRevisions.effectiveFrom));
  const revs = revRows.map((r) => ({ ...withId(r), effectiveFrom: fromDbDate(r.effectiveFrom) }));
  const t = todayIST();
  const current = ctcAt(e.ctcPaise, revs, t);
  const upcoming = revs.filter((r) => r.effectiveFrom > t);
  const taxProfile = {
    regime: e.taxRegime === 'Old' ? ('Old' as const) : ('New' as const),
    declaredDeductionsPaise: e.taxDeclaredDeductionsPaise || 0,
    notes: e.taxNotes || '',
  };
  res.json({
    employee: { id: e.id, code: e.code, name: e.name, state: e.state },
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
  const db = getDb();
  const b = parse(z.object({ employeeId: objectId, ctc: rupeesToPaise, effectiveFrom: dateStr, reason: reqStr(300) }), req.body);
  if (isSelf(c, b.employeeId)) throw forbidden('You cannot revise your own salary.');
  const [e] = await db.select().from(employees).where(eq(employees.id, b.employeeId)).limit(1);
  if (!e || e.status === 'Exited') throw notFound('Employee');
  if (b.effectiveFrom < fromDbDate(e.doj)) throw badRequest('A revision cannot take effect before the joining date.');
  const [locked] = await db
    .select({ period: payrollRuns.period })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.status, 'Locked'), gte(payrollRuns.period, b.effectiveFrom.slice(0, 7))))
    .limit(1);
  if (locked) throw badRequest(`Payroll ${locked.period} is locked. Use an effective date after it and a payroll adjustment for arrears.`);
  const revMap = await revisionsByEmployee([e.id]);
  const revs = revMap.get(e.id) || [];
  if (revs.some((r) => r.effectiveFrom >= b.effectiveFrom)) {
    throw conflict('A revision on or after this date already exists. Revisions must be added in date order.');
  }
  const previous = ctcAt(e.ctcPaise, revs, addDays(b.effectiveFrom, -1));
  const [r] = await db
    .insert(salaryRevisions)
    .values({
      employeeId: e.id,
      previousCtcPaise: previous,
      ctcPaise: b.ctc,
      effectiveFrom: b.effectiveFrom,
      reason: b.reason,
      byUserId: c.userId,
    })
    .returning();
  await audit(req, 'Salary revision added', 'SalaryRevision', r.id, { employeeId: e.id, effectiveFrom: b.effectiveFrom });
  res.status(201).json({ ...withId(r), effectiveFrom: fromDbDate(r.effectiveFrom) });
};

/** GET /api/v1/compensation/revisions */
export const getRevisions: RequestHandler = async (_req, res) => {
  const db = getDb();
  const rows = await db
    .select({
      rev: salaryRevisions,
      emp: { id: employees.id, code: employees.code, name: employees.name },
    })
    .from(salaryRevisions)
    .leftJoin(employees, eq(salaryRevisions.employeeId, employees.id))
    .orderBy(desc(salaryRevisions.effectiveFrom))
    .limit(500);
  res.json({
    items: rows.map(({ rev, emp }) => ({
      ...withId(rev),
      effectiveFrom: fromDbDate(rev.effectiveFrom),
      employeeId: emp ? { id: emp.id, _id: emp.id, code: emp.code, name: emp.name } : rev.employeeId,
    })),
  });
};

// ---- Benefits ----
/** GET /api/v1/compensation/benefits */
export const getBenefits: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const [plans, mine, counts] = await Promise.all([
    db.select().from(benefitPlans).where(eq(benefitPlans.active, true)).orderBy(asc(benefitPlans.name)),
    c.employeeId
      ? db.select({ planId: benefitEnrollments.planId }).from(benefitEnrollments).where(and(eq(benefitEnrollments.employeeId, c.employeeId), eq(benefitEnrollments.status, 'Enrolled')))
      : [],
    isHR(c)
      ? db
          .select({ planId: benefitEnrollments.planId, n: sql<number>`count(*)::int` })
          .from(benefitEnrollments)
          .where(eq(benefitEnrollments.status, 'Enrolled'))
          .groupBy(benefitEnrollments.planId)
      : [],
  ]);
  const mineSet = new Set(mine.map((m) => m.planId));
  const countMap = new Map(counts.map((x) => [x.planId, x.n]));
  res.json({
    plans: plans.map((p) => ({
      ...withId(p),
      enrolled: mineSet.has(p.id),
      enrolledCount: countMap.get(p.id),
    })),
  });
};

/** POST /api/v1/compensation/benefits */
export const postBenefits: RequestHandler = async (req, res) => {
  const db = getDb();
  const b = parse(
    z.object({
      name: reqStr(100),
      kind: reqStr(60),
      description: str(500).optional(),
      employerCost: rupeesToPaise.default(0),
      auto: z.boolean().default(false),
    }),
    req.body,
  );
  const [p] = await db
    .insert(benefitPlans)
    .values({
      name: b.name,
      kind: b.kind,
      description: b.description ?? null,
      employerCostPaise: b.employerCost,
      auto: b.auto,
    })
    .returning();
  let enrolled = 0;
  if (b.auto) {
    const emps = await db.select({ id: employees.id }).from(employees).where(ne(employees.status, 'Exited'));
    if (emps.length) {
      const since = todayIST();
      const inserted = await db
        .insert(benefitEnrollments)
        .values(emps.map((e) => ({ employeeId: e.id, planId: p.id, since, status: 'Enrolled' })))
        .onConflictDoNothing()
        .returning({ id: benefitEnrollments.id });
      enrolled = inserted.length;
    }
  }
  await audit(req, 'Benefit plan created', 'BenefitPlan', p.id, { name: b.name, auto: b.auto, enrolled });
  res.status(201).json({ ...withId(p), enrolled });
};

/** PATCH /api/v1/compensation/benefits/:planId */
export const patchBenefitsByPlanId: RequestHandler = async (req, res) => {
  const db = getDb();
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
  const [p] = await db.select().from(benefitPlans).where(eq(benefitPlans.id, planId)).limit(1);
  if (!p) throw notFound('Benefit plan');
  const wasAuto = !!p.auto;
  const patch: Partial<typeof benefitPlans.$inferInsert> = { updatedAt: new Date() };
  if (b.name !== undefined) patch.name = b.name;
  if (b.kind !== undefined) patch.kind = b.kind;
  if (b.description !== undefined) patch.description = b.description;
  if (b.employerCost !== undefined) patch.employerCostPaise = b.employerCost;
  if (b.auto !== undefined) patch.auto = b.auto;

  const [updated] = await db.update(benefitPlans).set(patch).where(eq(benefitPlans.id, planId)).returning();
  if (!wasAuto && updated.auto) {
    const emps = await db.select({ id: employees.id }).from(employees).where(ne(employees.status, 'Exited'));
    if (emps.length) {
      const since = todayIST();
      await db
        .insert(benefitEnrollments)
        .values(emps.map((e) => ({ employeeId: e.id, planId: updated.id, since, status: 'Enrolled' })))
        .onConflictDoNothing();
    }
  }
  await audit(req, 'Benefit plan updated', 'BenefitPlan', updated.id, { name: updated.name, auto: updated.auto });
  res.json(withId(updated));
};

/** DELETE /api/v1/compensation/benefits/:planId */
export const deleteBenefitsByPlanId: RequestHandler = async (req, res) => {
  const db = getDb();
  const planId = parse(objectId, req.params.planId);
  const [existing] = await db.select().from(benefitPlans).where(eq(benefitPlans.id, planId)).limit(1);
  if (!existing) throw notFound('Benefit plan');
  await db.delete(benefitEnrollments).where(eq(benefitEnrollments.planId, planId));
  await db.delete(benefitPlans).where(eq(benefitPlans.id, planId));
  await audit(req, 'Benefit plan deleted', 'BenefitPlan', planId, { name: existing.name });
  res.json({ ok: true, id: planId });
};

/** POST /api/v1/compensation/benefits/:planId/enroll */
export const postBenefitsByPlanIdEnroll: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const planId = parse(objectId, req.params.planId);
  const b = parse(z.object({ employeeId: objectId.optional() }), req.body);
  const employeeId = b.employeeId || (c.employeeId ? String(c.employeeId) : null);
  if (!employeeId) throw badRequest('Choose an employee.');
  if (!isHR(c) && !isSelf(c, employeeId)) throw forbidden();
  const [plan] = await db.select().from(benefitPlans).where(eq(benefitPlans.id, planId)).limit(1);
  if (!plan?.active) throw notFound('Benefit plan');
  const [r] = await db
    .insert(benefitEnrollments)
    .values({ employeeId, planId, since: todayIST(), status: 'Enrolled' })
    .onConflictDoUpdate({
      target: [benefitEnrollments.employeeId, benefitEnrollments.planId],
      set: { status: 'Enrolled', updatedAt: new Date() },
    })
    .returning();
  await audit(req, 'Benefit enrolled', 'BenefitEnrollment', r.id, { planId });
  res.json({ ...withId(r), since: fromDbDate(r.since) });
};

/** POST /api/v1/compensation/benefits/:planId/leave */
export const postBenefitsByPlanIdLeave: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const planId = parse(objectId, req.params.planId);
  const b = parse(z.object({ employeeId: objectId.optional() }), req.body);
  const employeeId = b.employeeId || (c.employeeId ? String(c.employeeId) : null);
  if (!employeeId || (!isHR(c) && !isSelf(c, employeeId))) throw forbidden();
  const [plan] = await db.select().from(benefitPlans).where(eq(benefitPlans.id, planId)).limit(1);
  if (plan?.auto && !isHR(c)) throw badRequest('This is an automatic company benefit. Contact HR to opt out.');
  const [r] = await db
    .update(benefitEnrollments)
    .set({ status: 'Ended', updatedAt: new Date() })
    .where(and(eq(benefitEnrollments.employeeId, employeeId), eq(benefitEnrollments.planId, planId), eq(benefitEnrollments.status, 'Enrolled')))
    .returning();
  if (!r) throw notFound('Enrollment');
  await audit(req, 'Benefit ended', 'BenefitEnrollment', r.id, { planId });
  res.json({ ...withId(r), since: fromDbDate(r.since) });
};
