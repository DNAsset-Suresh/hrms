import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { Appraisal, Course, Employee, Enrollment, Goal } from '../models/index.js';
import { assertCanDecide, assertCanView, isHR, isSelf, scopeFilter } from '../services/access.js';
import { audit } from '../services/audit.js';
import { getSettings } from '../services/settings.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { objectId, parse, reqStr, str, z } from '../validators/common.js';
import { goalSchema } from '../validators/growth.validators.js';

// ---------------- Performance ----------------
async function appraisalFor(employeeId: string, cycle: string) {
  return Appraisal.findOneAndUpdate({ employeeId, cycle }, { $setOnInsert: { employeeId, cycle, status: 'Draft' } }, { upsert: true, returnDocument: 'after' });
}

const weightOf = (gs: any[]) => gs.reduce((s, g) => s + g.weight, 0);

/** GET /api/v1/performance */
export const getPerformance: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const s = await getSettings();
  const q = parse(z.object({ employeeId: objectId.optional(), cycle: str(40).optional() }), req.query);
  const cycle = q.cycle || s.appraisalCycle;
  const employeeId = q.employeeId || (c.employeeId ? String(c.employeeId) : null);
  if (!employeeId) return res.json({ cycle, cycles: s.appraisalCycles, goals: [], appraisal: null });
  await assertCanView(c, employeeId);
  const [goals, appraisal] = await Promise.all([Goal.find({ employeeId, cycle }).sort({ createdAt: 1 }).lean(), Appraisal.findOne({ employeeId, cycle }).lean()]);
  res.json({ cycle, cycles: s.appraisalCycles, goals, appraisal: appraisal || { status: 'Draft' }, totalWeight: weightOf(goals) });
};

/** GET /api/v1/performance/report */
export const getPerformanceReport: RequestHandler = async (req, res) => {
  const c = ctx(req);
  if (c.role === 'employee') throw forbidden();
  const s = await getSettings();
  const q = parse(z.object({ cycle: str(40).optional() }), req.query);
  const cycle = q.cycle || s.appraisalCycle;
  const f = await scopeFilter(c, '_id');
  const emps = await Employee.find({ ...f, status: { $ne: 'Exited' } }, { code: 1, name: 1, dept: 1, managerId: 1 }).lean();
  const [aps, goals] = await Promise.all([Appraisal.find({ cycle, employeeId: { $in: emps.map((e) => e._id) } }).lean(), Goal.find({ cycle, employeeId: { $in: emps.map((e) => e._id) } }).lean()]);
  res.json({
    cycle,
    rows: emps.map((e) => {
      const a = aps.find((x) => String(x.employeeId) === String(e._id));
      const g = goals.filter((x) => String(x.employeeId) === String(e._id));
      return { employeeId: String(e._id), code: e.code, name: e.name, dept: e.dept, goals: g.length, totalWeight: weightOf(g), status: a?.status || 'Draft', overallRating: a?.overallRating ?? null };
    }),
  });
};

/** POST /api/v1/performance/goals */
export const postPerformanceGoals: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const s = await getSettings();
  const b = parse(goalSchema, req.body);
  const ap = await appraisalFor(String(c.employeeId), s.appraisalCycle);
  if (ap.status !== 'Draft') throw unprocessable('Goals are locked after submission.');
  const goals = await Goal.find({ employeeId: c.employeeId, cycle: s.appraisalCycle }).lean();
  if (weightOf(goals) + b.weight > 100) throw badRequest(`Total weight would be ${weightOf(goals) + b.weight}%. Goal weights cannot exceed 100%.`);
  const g = await Goal.create(<any>{ employeeId: c.employeeId, cycle: s.appraisalCycle, ...b });
  res.status(201).json(g.toObject());
};

/** PATCH /api/v1/performance/goals/:id */
export const patchPerformanceGoalsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const g = await Goal.findById(parse(objectId, req.params.id));
  if (!g) throw notFound('Goal');
  const ap = await appraisalFor(String(g.employeeId), g.cycle);
  if (isSelf(c, g.employeeId)) {
    const b = parse(z.object({ title: reqStr(200).optional(), measure: str(500).optional(), weight: z.coerce.number().int().min(1).max(100).optional(), progress: z.coerce.number().int().min(0).max(100).optional(), evidence: str(2000).optional(), selfRating: z.coerce.number().int().min(1, 'Ratings are 1 to 5.').max(5, 'Ratings are 1 to 5.').optional(), selfNote: str(2000).optional() }), req.body);
    const editingPlan = b.title !== undefined || b.measure !== undefined || b.weight !== undefined;
    if (editingPlan && ap.status !== 'Draft') throw unprocessable('Goals are locked after submission.');
    if ((b.selfRating !== undefined || b.selfNote !== undefined) && ap.status !== 'Goals submitted') throw unprocessable('Self-assessment opens after goals are submitted and closes when you submit it.');
    if (b.weight !== undefined) {
      const others = await Goal.find({ employeeId: g.employeeId, cycle: g.cycle, _id: { $ne: g._id } }).lean();
      if (weightOf(others) + b.weight > 100) throw badRequest('Goal weights cannot exceed 100%.');
    }
    Object.assign(g, Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)));
  } else {
    await assertCanDecide(c, g.employeeId);
    const b = parse(z.object({ mgrRating: z.coerce.number().int().min(1, 'Ratings are 1 to 5.').max(5, 'Ratings are 1 to 5.'), mgrNote: str(2000).optional() }), req.body);
    if (ap.status !== 'Self-assessed') throw unprocessable('Manager rating opens after the employee submits a self-assessment.');
    g.mgrRating = b.mgrRating;
    if (b.mgrNote !== undefined) g.mgrNote = b.mgrNote;
  }
  await g.save();
  res.json(g.toObject());
};

/** DELETE /api/v1/performance/goals/:id */
export const deletePerformanceGoalsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const g = await Goal.findById(parse(objectId, req.params.id));
  if (!g || !isSelf(c, g.employeeId)) throw notFound('Goal');
  const ap = await appraisalFor(String(g.employeeId), g.cycle);
  if (ap.status !== 'Draft') throw unprocessable('Goals are locked after submission.');
  await g.deleteOne();
  res.json({ ok: true });
};

/** POST /api/v1/performance/:action */
export const postPerformanceByAction: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const action = parse(z.enum(['submit-goals', 'submit-self', 'review', 'reopen']), req.params.action);
  const s = await getSettings();
  const b = parse(z.object({ employeeId: objectId.optional(), comment: str(2000).optional() }), req.body);
  const employeeId = action === 'submit-goals' || action === 'submit-self' ? String(c.employeeId) : b.employeeId;
  if (!employeeId || employeeId === 'null') throw badRequest('Choose an employee.');
  const ap = await appraisalFor(employeeId, s.appraisalCycle);
  const goals = await Goal.find({ employeeId, cycle: s.appraisalCycle }).lean();
  let next: string;
  if (action === 'submit-goals') {
    if (ap.status !== 'Draft') throw conflict('Goals are already submitted.');
    if (weightOf(goals) !== 100) throw unprocessable(`Goal weights must total exactly 100% to submit (currently ${weightOf(goals)}%).`);
    next = 'Goals submitted';
  } else if (action === 'submit-self') {
    if (ap.status !== 'Goals submitted') throw conflict('Submit goals first.');
    if (goals.some((g) => !(g.selfRating >= 1))) throw unprocessable('Rate every goal from 1 to 5 before submitting.');
    next = 'Self-assessed';
  } else if (action === 'review') {
    await assertCanDecide(c, employeeId);
    if (ap.status !== 'Self-assessed') throw conflict('The self-assessment is not submitted yet.');
    if (goals.some((g) => !(g.mgrRating >= 1))) throw unprocessable('Rate every goal from 1 to 5 before completing the review.');
    ap.overallRating = Math.round((goals.reduce((sum, g) => sum + g.mgrRating * g.weight, 0) / 100) * 100) / 100;
    ap.managerComment = b.comment || '';
    ap.reviewedBy = c.userId;
    next = 'Reviewed';
  } else {
    if (!isHR(c)) throw forbidden();
    next = 'Draft';
  }
  const u = await Appraisal.findOneAndUpdate({ _id: ap._id, status: ap.status }, { status: next, ...(action === 'review' ? { overallRating: ap.overallRating, managerComment: ap.managerComment, reviewedBy: c.userId } : {}) }, { returnDocument: 'after' });
  if (!u) throw conflict('Appraisal changed. Refresh and try again.');
  await audit(req, `Appraisal ${action}`, 'Appraisal', ap._id, { status: next });
  res.json(u.toObject());
};

// ---------------- Learning ----------------
/** GET /api/v1/learning/courses */
export const getLearningCourses: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const courses = await Course.find({ active: true }).sort({ mandatory: -1, title: 1 }).lean();
  const mine = c.employeeId ? await Enrollment.find({ employeeId: c.employeeId }).lean() : [];
  const stats = isHR(c) ? await Enrollment.aggregate([{ $group: { _id: { c: '$courseId', s: '$status' }, n: { $sum: 1 } } }]) : [];
  res.json({ items: courses.map((co) => ({ ...co, my: mine.find((m) => String(m.courseId) === String(co._id)) || null, stats: isHR(c) ? { enrolled: stats.filter((x: any) => String(x._id.c) === String(co._id)).reduce((s: number, x: any) => s + x.n, 0), completed: stats.find((x: any) => String(x._id.c) === String(co._id) && x._id.s === 'Completed')?.n || 0 } : undefined })) });
};

/** POST /api/v1/learning/courses */
export const postLearningCourses: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ title: reqStr(200), category: reqStr(60), mode: z.enum(['E-learning', 'Instructor-led', 'Workshop', 'Blended']), hours: z.coerce.number().min(0.5).max(500), mandatory: z.boolean().default(false) }), req.body);
  const co = await Course.create(b);
  let assigned = 0;
  if (b.mandatory) {
    const emps = await Employee.find({ status: { $ne: 'Exited' } }, { _id: 1 }).lean();
    const r = await Enrollment.bulkWrite(emps.map((e) => ({ updateOne: { filter: { employeeId: e._id, courseId: co._id }, update: { $setOnInsert: { employeeId: e._id, courseId: co._id, status: 'Enrolled', assignedBy: c.userId } }, upsert: true } })));
    assigned = r.upsertedCount;
  }
  await audit(req, 'Course created', 'Course', co._id, { mandatory: b.mandatory, assigned });
  res.status(201).json({ ...co.toObject(), assigned });
};

/** GET /api/v1/learning/courses/:id */
export const getLearningCourseById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const co = await Course.findById(id).lean();
  if (!co || !co.active) throw notFound('Course');
  const enrollments = isHR(c)
    ? await Enrollment.find({ courseId: id })
        .populate('employeeId', 'name code dept')
        .sort({ createdAt: -1 })
        .lean()
    : [];
  res.json({
    ...co,
    enrollments: enrollments.map((e: any) => ({
      id: String(e._id),
      status: e.status,
      completedOn: e.completedOn || null,
      employee: e.employeeId
        ? { id: String(e.employeeId._id), name: e.employeeId.name, code: e.employeeId.code, dept: e.employeeId.dept }
        : null,
    })),
  });
};

/** PATCH /api/v1/learning/courses/:id */
export const patchLearningCoursesById: RequestHandler = async (req, res) => {
  const c = ctx(req);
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
  const co = await Course.findById(id);
  if (!co || !co.active) throw notFound('Course');
  Object.assign(co, Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)));
  await co.save();
  if (b.mandatory) {
    const emps = await Employee.find({ status: { $ne: 'Exited' } }, { _id: 1 }).lean();
    if (emps.length) {
      await Enrollment.bulkWrite(
        emps.map((e) => ({
          updateOne: {
            filter: { employeeId: e._id, courseId: co._id },
            update: { $setOnInsert: { employeeId: e._id, courseId: co._id, status: 'Enrolled', assignedBy: c.userId } },
            upsert: true,
          },
        })),
      );
    }
  }
  await audit(req, 'Course updated', 'Course', id, b);
  res.json(co.toObject());
};

/** DELETE /api/v1/learning/courses/:id */
export const deleteLearningCoursesById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const co = await Course.findByIdAndDelete(id);
  if (!co) throw notFound('Course');
  await Enrollment.deleteMany({ courseId: id });
  await audit(req, 'Course deleted', 'Course', id, { title: co.title });
  res.json({ ok: true });
};

/** POST /api/v1/learning/courses/:id/assign */
export const postLearningCoursesByIdAssign: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ employeeIds: z.array(objectId).min(1).max(5000) }), req.body);
  if (!(await Course.exists({ _id: id, active: true }))) throw notFound('Course');
  const r = await Enrollment.bulkWrite(b.employeeIds.map((e) => ({ updateOne: { filter: { employeeId: e, courseId: id }, update: { $setOnInsert: { employeeId: e, courseId: id, status: 'Enrolled', assignedBy: c.userId } }, upsert: true } })));
  await audit(req, 'Course assigned', 'Course', id, { newlyAssigned: r.upsertedCount });
  res.json({ newlyAssigned: r.upsertedCount, alreadyEnrolled: b.employeeIds.length - r.upsertedCount });
};

/** POST /api/v1/learning/courses/:id/enroll */
export const postLearningCoursesByIdEnroll: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (!(await Course.exists({ _id: id, active: true }))) throw notFound('Course');
  try {
    const e = await Enrollment.create(<any>{ employeeId: c.employeeId, courseId: id, status: 'Enrolled' });
    res.status(201).json(e.toObject());
  } catch (err: any) {
    if (err?.code === 11000) throw conflict('You are already enrolled in this course.');
    throw err;
  }
};

/** POST /api/v1/learning/enrollments/:id/complete */
export const postLearningEnrollmentsByIdComplete: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const e = await Enrollment.findById(parse(objectId, req.params.id)).lean();
  if (!e || (!isSelf(c, e.employeeId) && !isHR(c))) throw notFound('Enrollment');
  const u = await Enrollment.findOneAndUpdate({ _id: e._id, status: 'Enrolled' }, { status: 'Completed', completedOn: todayIST() }, { returnDocument: 'after' });
  if (!u) throw conflict('Already completed.');
  await audit(req, 'Course completed', 'Enrollment', e._id, {});
  res.json(u.toObject());
};

/** GET /api/v1/learning/compliance */
export const getLearningCompliance: RequestHandler = async (req, res) => {
  const c = ctx(req);
  if (c.role === 'employee') throw forbidden();
  const f = await scopeFilter(c, '_id');
  const emps = await Employee.find({ ...f, status: { $ne: 'Exited' } }, { code: 1, name: 1, dept: 1 }).lean();
  const mand = await Course.find({ mandatory: true, active: true }).lean();
  const ens = await Enrollment.find({ courseId: { $in: mand.map((m) => m._id) }, employeeId: { $in: emps.map((e) => e._id) } }).lean();
  const rows = emps.map((e) => {
    const mine = ens.filter((x) => String(x.employeeId) === String(e._id));
    const done = mine.filter((x) => x.status === 'Completed').length;
    return { employeeId: String(e._id), code: e.code, name: e.name, dept: e.dept, required: mand.length, assigned: mine.length, completed: done };
  });
  const required = rows.length * mand.length;
  res.json({ courses: mand.map((m) => ({ id: String(m._id), title: m.title })), rows, completionPct: required ? Math.round((rows.reduce((s, r) => s + r.completed, 0) / required) * 100) : 100, denominator: 'active employees x active mandatory courses' });
};
