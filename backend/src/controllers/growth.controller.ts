import type { RequestHandler } from 'express';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { appraisals, courses, employees, enrollments, goals } from '../db/schema/index.js';
import { fromDbDate, isPgErrorCode, withId, withIds } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { assertCanDecide, assertCanView, isHR, isSelf, visibleEmployeeIds } from '../services/access.js';
import { audit } from '../services/audit.js';
import { getSettings } from '../services/settings.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { objectId, parse, reqStr, str, z } from '../validators/common.js';
import { goalSchema } from '../validators/growth.validators.js';

// ---------------- Performance ----------------
async function appraisalFor(employeeId: string, cycle: string) {
  const db = getDb();
  const [inserted] = await db
    .insert(appraisals)
    .values({ employeeId, cycle, status: 'Draft' })
    .onConflictDoNothing()
    .returning();
  if (inserted) return inserted;
  const [existing] = await db
    .select()
    .from(appraisals)
    .where(and(eq(appraisals.employeeId, employeeId), eq(appraisals.cycle, cycle)))
    .limit(1);
  return existing!;
}

const weightOf = (gs: { weight: number }[]) => gs.reduce((s, g) => s + g.weight, 0);

/** GET /api/v1/performance */
export const getPerformance: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const s = await getSettings();
  const q = parse(z.object({ employeeId: objectId.optional(), cycle: str(40).optional() }), req.query);
  const cycle = q.cycle || s.appraisalCycle;
  const employeeId = q.employeeId || (c.employeeId ? String(c.employeeId) : null);
  if (!employeeId) return res.json({ cycle, cycles: s.appraisalCycles, goals: [], appraisal: null });
  await assertCanView(c, employeeId);
  const [goalRows, apRows] = await Promise.all([
    db.select().from(goals).where(and(eq(goals.employeeId, employeeId), eq(goals.cycle, cycle))).orderBy(asc(goals.createdAt)),
    db.select().from(appraisals).where(and(eq(appraisals.employeeId, employeeId), eq(appraisals.cycle, cycle))).limit(1),
  ]);
  res.json({
    cycle,
    cycles: s.appraisalCycles,
    goals: withIds(goalRows),
    appraisal: apRows[0] ? withId(apRows[0]) : { status: 'Draft' },
    totalWeight: weightOf(goalRows),
  });
};

/** GET /api/v1/performance/report */
export const getPerformanceReport: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (c.role === 'employee') throw forbidden();
  const s = await getSettings();
  const q = parse(z.object({ cycle: str(40).optional() }), req.query);
  const cycle = q.cycle || s.appraisalCycle;
  const scopeIds = await visibleEmployeeIds(c);
  if (scopeIds !== null && !scopeIds.length) return res.json({ cycle, rows: [] });
  const emps = await db
    .select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept, managerId: employees.managerId })
    .from(employees)
    .where(and(scopeIds !== null ? inArray(employees.id, scopeIds) : undefined, ne(employees.status, 'Exited')));
  const empIds = emps.map((e) => e.id);
  const [aps, goalRows] = empIds.length
    ? await Promise.all([
        db.select().from(appraisals).where(and(eq(appraisals.cycle, cycle), inArray(appraisals.employeeId, empIds))),
        db.select().from(goals).where(and(eq(goals.cycle, cycle), inArray(goals.employeeId, empIds))),
      ])
    : [[], []];
  res.json({
    cycle,
    rows: emps.map((e) => {
      const a = aps.find((x) => x.employeeId === e.id);
      const g = goalRows.filter((x) => x.employeeId === e.id);
      return {
        employeeId: e.id,
        code: e.code,
        name: e.name,
        dept: e.dept,
        goals: g.length,
        totalWeight: weightOf(g),
        status: a?.status || 'Draft',
        overallRating: a?.overallRating ?? null,
      };
    }),
  });
};

/** POST /api/v1/performance/goals */
export const postPerformanceGoals: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
  const s = await getSettings();
  const b = parse(goalSchema, req.body);
  const ap = await appraisalFor(c.employeeId, s.appraisalCycle);
  if (ap.status !== 'Draft') throw unprocessable('Goals are locked after submission.');
  const existingGoals = await db
    .select({ weight: goals.weight })
    .from(goals)
    .where(and(eq(goals.employeeId, c.employeeId), eq(goals.cycle, s.appraisalCycle)));
  const currentWeight = weightOf(existingGoals);
  if (currentWeight + b.weight > 100) {
    throw badRequest(`Total weight would be ${currentWeight + b.weight}%. Goal weights cannot exceed 100%.`);
  }
  const [g] = await db
    .insert(goals)
    .values({
      employeeId: c.employeeId,
      cycle: s.appraisalCycle,
      title: b.title,
      measure: b.measure ?? '',
      weight: b.weight,
    })
    .returning();
  res.status(201).json(withId(g));
};

/** PATCH /api/v1/performance/goals/:id */
export const patchPerformanceGoalsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [g] = await db.select().from(goals).where(eq(goals.id, id)).limit(1);
  if (!g) throw notFound('Goal');
  const ap = await appraisalFor(g.employeeId, g.cycle);
  const patch: Partial<typeof goals.$inferInsert> = { updatedAt: new Date() };
  if (isSelf(c, g.employeeId)) {
    const b = parse(
      z.object({
        title: reqStr(200).optional(),
        measure: str(500).optional(),
        weight: z.coerce.number().int().min(1).max(100).optional(),
        progress: z.coerce.number().int().min(0).max(100).optional(),
        evidence: str(2000).optional(),
        selfRating: z.coerce.number().int().min(1, 'Ratings are 1 to 5.').max(5, 'Ratings are 1 to 5.').optional(),
        selfNote: str(2000).optional(),
      }),
      req.body,
    );
    const editingPlan = b.title !== undefined || b.measure !== undefined || b.weight !== undefined;
    if (editingPlan && ap.status !== 'Draft') throw unprocessable('Goals are locked after submission.');
    if ((b.selfRating !== undefined || b.selfNote !== undefined) && ap.status !== 'Goals submitted') {
      throw unprocessable('Self-assessment opens after goals are submitted and closes when you submit it.');
    }
    if (b.weight !== undefined) {
      const others = await db
        .select({ weight: goals.weight })
        .from(goals)
        .where(and(eq(goals.employeeId, g.employeeId), eq(goals.cycle, g.cycle), ne(goals.id, g.id)));
      if (weightOf(others) + b.weight > 100) throw badRequest('Goal weights cannot exceed 100%.');
    }
    if (b.title !== undefined) patch.title = b.title;
    if (b.measure !== undefined) patch.measure = b.measure;
    if (b.weight !== undefined) patch.weight = b.weight;
    if (b.progress !== undefined) patch.progress = b.progress;
    if (b.evidence !== undefined) patch.evidence = b.evidence;
    if (b.selfRating !== undefined) patch.selfRating = b.selfRating;
    if (b.selfNote !== undefined) patch.selfNote = b.selfNote;
  } else {
    await assertCanDecide(c, g.employeeId);
    const b = parse(
      z.object({
        mgrRating: z.coerce.number().int().min(1, 'Ratings are 1 to 5.').max(5, 'Ratings are 1 to 5.'),
        mgrNote: str(2000).optional(),
      }),
      req.body,
    );
    if (ap.status !== 'Self-assessed') throw unprocessable('Manager rating opens after the employee submits a self-assessment.');
    patch.mgrRating = b.mgrRating;
    if (b.mgrNote !== undefined) patch.mgrNote = b.mgrNote;
  }
  const [updated] = await db.update(goals).set(patch).where(eq(goals.id, id)).returning();
  res.json(withId(updated));
};

/** DELETE /api/v1/performance/goals/:id */
export const deletePerformanceGoalsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [g] = await db.select().from(goals).where(eq(goals.id, id)).limit(1);
  if (!g || !isSelf(c, g.employeeId)) throw notFound('Goal');
  const ap = await appraisalFor(g.employeeId, g.cycle);
  if (ap.status !== 'Draft') throw unprocessable('Goals are locked after submission.');
  await db.delete(goals).where(eq(goals.id, id));
  res.json({ ok: true });
};

/** POST /api/v1/performance/:action */
export const postPerformanceByAction: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const action = parse(z.enum(['submit-goals', 'submit-self', 'review', 'reopen']), req.params.action);
  const s = await getSettings();
  const b = parse(z.object({ employeeId: objectId.optional(), comment: str(2000).optional() }), req.body);
  const employeeId = action === 'submit-goals' || action === 'submit-self' ? String(c.employeeId) : b.employeeId;
  if (!employeeId || employeeId === 'null') throw badRequest('Choose an employee.');
  const ap = await appraisalFor(employeeId, s.appraisalCycle);
  const goalRows = await db.select().from(goals).where(and(eq(goals.employeeId, employeeId), eq(goals.cycle, s.appraisalCycle)));

  let next: string;
  let overallRating: number | null | undefined;
  let managerComment: string | undefined;

  if (action === 'submit-goals') {
    if (ap.status !== 'Draft') throw conflict('Goals are already submitted.');
    if (weightOf(goalRows) !== 100) throw unprocessable(`Goal weights must total exactly 100% to submit (currently ${weightOf(goalRows)}%).`);
    next = 'Goals submitted';
  } else if (action === 'submit-self') {
    if (ap.status !== 'Goals submitted') throw conflict('Submit goals first.');
    if (goalRows.some((g) => !(g.selfRating >= 1))) throw unprocessable('Rate every goal from 1 to 5 before submitting.');
    next = 'Self-assessed';
  } else if (action === 'review') {
    await assertCanDecide(c, employeeId);
    if (ap.status !== 'Self-assessed') throw conflict('The self-assessment is not submitted yet.');
    if (goalRows.some((g) => !(g.mgrRating >= 1))) throw unprocessable('Rate every goal from 1 to 5 before completing the review.');
    overallRating = Math.round((goalRows.reduce((sum, g) => sum + g.mgrRating * g.weight, 0) / 100) * 100) / 100;
    managerComment = b.comment || '';
    next = 'Reviewed';
  } else {
    if (!isHR(c)) throw forbidden();
    next = 'Draft';
  }

  const [u] = await db
    .update(appraisals)
    .set({
      status: next,
      ...(action === 'review' ? { overallRating, managerComment, reviewedBy: c.userId } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(appraisals.id, ap.id), eq(appraisals.status, ap.status)))
    .returning();
  if (!u) throw conflict('Appraisal changed. Refresh and try again.');
  await audit(req, `Appraisal ${action}`, 'Appraisal', ap.id, { status: next });
  res.json(withId(u));
};

// ---------------- Learning ----------------
/** GET /api/v1/learning/courses */
export const getLearningCourses: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const [courseRows, mine, stats] = await Promise.all([
    db.select().from(courses).where(eq(courses.active, true)).orderBy(desc(courses.mandatory), asc(courses.title)),
    c.employeeId ? db.select().from(enrollments).where(eq(enrollments.employeeId, c.employeeId)) : Promise.resolve([]),
    isHR(c)
      ? db
          .select({ courseId: enrollments.courseId, status: enrollments.status, n: sql<number>`count(*)::int` })
          .from(enrollments)
          .groupBy(enrollments.courseId, enrollments.status)
      : Promise.resolve([]),
  ]);

  res.json({
    items: courseRows.map((co) => {
      const coStats = stats.filter((x) => x.courseId === co.id);
      const myEnr = mine.find((m) => m.courseId === co.id);
      return {
        ...withId(co),
        my: myEnr ? { ...withId(myEnr), completedOn: fromDbDate(myEnr.completedOn) || null } : null,
        stats: isHR(c)
          ? {
              enrolled: coStats.reduce((s, x) => s + x.n, 0),
              completed: coStats.find((x) => x.status === 'Completed')?.n || 0,
            }
          : undefined,
      };
    }),
  });
};

/** POST /api/v1/learning/courses */
export const postLearningCourses: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(
    z.object({
      title: reqStr(200),
      category: reqStr(60),
      mode: z.enum(['E-learning', 'Instructor-led', 'Workshop', 'Blended']),
      hours: z.coerce.number().min(0.5).max(500),
      mandatory: z.boolean().default(false),
    }),
    req.body,
  );
  const [co] = await db
    .insert(courses)
    .values({
      title: b.title,
      category: b.category,
      mode: b.mode,
      hours: b.hours,
      mandatory: b.mandatory,
    })
    .returning();
  let assigned = 0;
  if (b.mandatory) {
    const emps = await db.select({ id: employees.id }).from(employees).where(ne(employees.status, 'Exited'));
    if (emps.length) {
      const inserted = await db
        .insert(enrollments)
        .values(emps.map((e) => ({ employeeId: e.id, courseId: co.id, status: 'Enrolled', assignedBy: c.userId })))
        .onConflictDoNothing()
        .returning({ id: enrollments.id });
      assigned = inserted.length;
    }
  }
  await audit(req, 'Course created', 'Course', co.id, { mandatory: b.mandatory, assigned });
  res.status(201).json({ ...withId(co), assigned });
};

/** GET /api/v1/learning/courses/:id */
export const getLearningCourseById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [co] = await db.select().from(courses).where(eq(courses.id, id)).limit(1);
  if (!co || !co.active) throw notFound('Course');
  const enrRows = isHR(c)
    ? await db
        .select({
          enr: enrollments,
          emp: { id: employees.id, name: employees.name, code: employees.code, dept: employees.dept },
        })
        .from(enrollments)
        .leftJoin(employees, eq(enrollments.employeeId, employees.id))
        .where(eq(enrollments.courseId, id))
        .orderBy(desc(enrollments.createdAt))
    : [];
  res.json({
    ...withId(co),
    enrollments: enrRows.map(({ enr, emp }) => ({
      id: enr.id,
      status: enr.status,
      completedOn: fromDbDate(enr.completedOn) || null,
      employee: emp ? { id: emp.id, name: emp.name, code: emp.code, dept: emp.dept } : null,
    })),
  });
};

/** PATCH /api/v1/learning/courses/:id */
export const patchLearningCoursesById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      title: reqStr(200).optional(),
      category: reqStr(60).optional(),
      mode: z.enum(['E-learning', 'Instructor-led', 'Workshop', 'Blended']).optional(),
      hours: z.coerce.number().min(0.5).max(500).optional(),
      mandatory: z.boolean().optional(),
    }),
    req.body,
  );
  const [co] = await db.select().from(courses).where(eq(courses.id, id)).limit(1);
  if (!co || !co.active) throw notFound('Course');
  const patch: Partial<typeof courses.$inferInsert> = { updatedAt: new Date() };
  if (b.title !== undefined) patch.title = b.title;
  if (b.category !== undefined) patch.category = b.category;
  if (b.mode !== undefined) patch.mode = b.mode;
  if (b.hours !== undefined) patch.hours = b.hours;
  if (b.mandatory !== undefined) patch.mandatory = b.mandatory;

  const [updated] = await db.update(courses).set(patch).where(eq(courses.id, id)).returning();
  if (b.mandatory) {
    const emps = await db.select({ id: employees.id }).from(employees).where(ne(employees.status, 'Exited'));
    if (emps.length) {
      await db
        .insert(enrollments)
        .values(emps.map((e) => ({ employeeId: e.id, courseId: updated.id, status: 'Enrolled', assignedBy: c.userId })))
        .onConflictDoNothing();
    }
  }
  await audit(req, 'Course updated', 'Course', id, b);
  res.json(withId(updated));
};

/** DELETE /api/v1/learning/courses/:id */
export const deleteLearningCoursesById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [co] = await db.delete(courses).where(eq(courses.id, id)).returning();
  if (!co) throw notFound('Course');
  await db.delete(enrollments).where(eq(enrollments.courseId, id));
  await audit(req, 'Course deleted', 'Course', id, { title: co.title });
  res.json({ ok: true });
};

/** POST /api/v1/learning/courses/:id/assign */
export const postLearningCoursesByIdAssign: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ employeeIds: z.array(objectId).min(1).max(5000) }), req.body);
  const [co] = await db.select({ id: courses.id }).from(courses).where(and(eq(courses.id, id), eq(courses.active, true))).limit(1);
  if (!co) throw notFound('Course');
  const inserted = await db
    .insert(enrollments)
    .values(b.employeeIds.map((e) => ({ employeeId: e, courseId: id, status: 'Enrolled', assignedBy: c.userId })))
    .onConflictDoNothing()
    .returning({ id: enrollments.id });
  await audit(req, 'Course assigned', 'Course', id, { newlyAssigned: inserted.length });
  res.json({ newlyAssigned: inserted.length, alreadyEnrolled: b.employeeIds.length - inserted.length });
};

/** POST /api/v1/learning/courses/:id/enroll */
export const postLearningCoursesByIdEnroll: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
  const id = parse(objectId, req.params.id);
  const [co] = await db.select({ id: courses.id }).from(courses).where(and(eq(courses.id, id), eq(courses.active, true))).limit(1);
  if (!co) throw notFound('Course');
  try {
    const [e] = await db.insert(enrollments).values({ employeeId: c.employeeId, courseId: id, status: 'Enrolled' }).returning();
    res.status(201).json(withId(e));
  } catch (err: any) {
    if (isPgErrorCode(err, '23505')) throw conflict('You are already enrolled in this course.');
    throw err;
  }
};

/** POST /api/v1/learning/enrollments/:id/complete */
export const postLearningEnrollmentsByIdComplete: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [e] = await db.select().from(enrollments).where(eq(enrollments.id, id)).limit(1);
  if (!e || (!isSelf(c, e.employeeId) && !isHR(c))) throw notFound('Enrollment');
  const [u] = await db
    .update(enrollments)
    .set({ status: 'Completed', completedOn: todayIST(), updatedAt: new Date() })
    .where(and(eq(enrollments.id, e.id), eq(enrollments.status, 'Enrolled')))
    .returning();
  if (!u) throw conflict('Already completed.');
  await audit(req, 'Course completed', 'Enrollment', e.id, {});
  res.json({ ...withId(u), completedOn: fromDbDate(u.completedOn) || null });
};

/** GET /api/v1/learning/compliance */
export const getLearningCompliance: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (c.role === 'employee') throw forbidden();
  const scopeIds = await visibleEmployeeIds(c);
  if (scopeIds !== null && !scopeIds.length) {
    const mand = await db.select().from(courses).where(and(eq(courses.mandatory, true), eq(courses.active, true)));
    return res.json({
      courses: mand.map((m) => ({ id: m.id, title: m.title })),
      rows: [],
      completionPct: 100,
      denominator: 'active employees x active mandatory courses',
    });
  }
  const emps = await db
    .select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept })
    .from(employees)
    .where(and(scopeIds !== null ? inArray(employees.id, scopeIds) : undefined, ne(employees.status, 'Exited')));
  const mand = await db.select().from(courses).where(and(eq(courses.mandatory, true), eq(courses.active, true)));
  const mandIds = mand.map((m) => m.id);
  const empIds = emps.map((e) => e.id);
  const ens =
    mandIds.length && empIds.length
      ? await db
          .select()
          .from(enrollments)
          .where(and(inArray(enrollments.courseId, mandIds), inArray(enrollments.employeeId, empIds)))
      : [];
  const rows = emps.map((e) => {
    const mine = ens.filter((x) => x.employeeId === e.id);
    const done = mine.filter((x) => x.status === 'Completed').length;
    return { employeeId: e.id, code: e.code, name: e.name, dept: e.dept, required: mand.length, assigned: mine.length, completed: done };
  });
  const required = rows.length * mand.length;
  res.json({
    courses: mand.map((m) => ({ id: m.id, title: m.title })),
    rows,
    completionPct: required ? Math.round((rows.reduce((s, r) => s + r.completed, 0) / required) * 100) : 100,
    denominator: 'active employees x active mandatory courses',
  });
};
