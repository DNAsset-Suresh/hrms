import type { RequestHandler } from 'express';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { loadEnv } from '../config/env.js';
import { attendanceCorrections, attendances, employees, holidays, leaves, workLocations } from '../db/schema/index.js';
import { fromDbDate, escapeLike, isPgErrorCode, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { assertCanDecide, assertCanView, isSelf, visibleEmployeeIds } from '../services/access.js';
import { audit } from '../services/audit.js';
import { loadCalendar } from '../services/calendar.js';
import { dayInfos } from '../services/dayStatus.js';
import { evaluateGeofence, summarizeAttendanceGps } from '../services/geofence.js';
import { applyLeave, balances, cancelLeave, decideLeave, reconsiderLeave } from '../services/leave.js';
import { getSettings } from '../services/settings.js';
import { withTxn } from '../services/txn.js';
import { minutesBetween, monthEnd, monthStart, timeIST, todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { dateStr, monthStr, objectId, pageQuery, parse, reqStr, str, timeStr, z } from '../validators/common.js';
import { corrSchema, gpsReviewSchema, leaveSchema, punchInSchema, punchOutSchema } from '../validators/time.validators.js';

const HALF_DAY_BELOW_MIN = 240;

function statusFor(minutes: number) {
  return minutes < HALF_DAY_BELOW_MIN ? 'Half-day' : 'Present';
}

async function resolveWorkLocation(workLocationId?: unknown) {
  const db = getDb();
  if (workLocationId) {
    const [wl] = await db.select().from(workLocations).where(eq(workLocations.id, String(workLocationId))).limit(1);
    if (wl) return wl;
  }
  const [fallback] = await db.select().from(workLocations).where(eq(workLocations.active, true)).orderBy(asc(workLocations.createdAt)).limit(1);
  return fallback ?? null;
}

function serializeWorkLocationSummary(wl: typeof workLocations.$inferSelect | null | undefined) {
  if (!wl) return null;
  return {
    id: wl.id,
    name: wl.name,
    address: wl.address,
    latitude: wl.latitude,
    longitude: wl.longitude,
    radiusMeters: wl.radiusMeters,
    active: wl.active !== false,
  };
}

function serializeAttendance(a: typeof attendances.$inferSelect) {
  return {
    ...withId(a),
    date: fromDbDate(a.date),
    gpsReview: {
      status: a.gpsReviewStatus || 'None',
      reviewedBy: a.gpsReviewBy ?? undefined,
      reviewedAt: a.gpsReviewAt ?? undefined,
      note: a.gpsReviewNote || '',
    },
  };
}

// ---------------- Attendance ----------------
/** POST /api/v1/attendance/punch-in */
export const postAttendancePunchIn: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(punchInSchema, req.body);
  const env = loadEnv();
  if (b.location && b.location.accuracyMeters > env.gps.hardMaxAccuracyMeters) {
    throw unprocessable(`GPS accuracy is too poor (±${Math.round(b.location.accuracyMeters)}m; maximum ${env.gps.hardMaxAccuracyMeters}m). Please enable high-accuracy GPS and try again.`);
  }
  if (!c.employeeId) throw forbidden();
  const now = new Date(); // server time, never the browser's
  const date = todayIST(now);
  const [emp] = await db.select().from(employees).where(eq(employees.id, c.employeeId)).limit(1);
  if (!emp || emp.status === 'Exited') throw forbidden();
  if (date < fromDbDate(emp.doj)) throw unprocessable('You cannot check in before your joining date.');
  const [onLeave] = await db
    .select({ id: leaves.id })
    .from(leaves)
    .where(and(eq(leaves.employeeId, c.employeeId), eq(leaves.status, 'Approved'), lte(leaves.from, date), gte(leaves.to, date), eq(leaves.halfDay, false)))
    .limit(1);
  if (onLeave) throw unprocessable('You are on approved leave today. Cancel the leave first if you are working.');

  const wl = await resolveWorkLocation(emp.workLocationId);
  const evalIn = evaluateGeofence({
    mode: b.mode,
    location: b.location,
    workLocation: wl,
    maxAccuracyMeters: env.gps.maxAccuracyMeters,
  });
  const inLocation = {
    latitude: evalIn.latitude,
    longitude: evalIn.longitude,
    accuracyMeters: evalIn.accuracyMeters,
    capturedAt: now,
    distanceMeters: evalIn.distanceMeters,
    verificationStatus: evalIn.verificationStatus,
    exceptionReason: evalIn.exceptionReason,
  };
  const summary = summarizeAttendanceGps(inLocation, null);
  const snapshot = wl
    ? { name: wl.name, address: wl.address, latitude: wl.latitude, longitude: wl.longitude, radiusMeters: wl.radiusMeters }
    : null;

  try {
    const [a] = await db
      .insert(attendances)
      .values({
        employeeId: c.employeeId,
        date,
        inAt: now,
        inTime: timeIST(now),
        mode: b.mode,
        status: 'Present',
        source: 'punch',
        assignedWorkLocationId: wl?.id ?? null,
        workLocationSnapshot: snapshot,
        inLocation,
        gpsStatus: summary.gpsStatus,
        distanceMeters: summary.distanceMeters,
        gpsAccuracyMeters: summary.gpsAccuracyMeters,
        exceptionReason: summary.exceptionReason,
        gpsReviewStatus: summary.needsReview ? 'Pending' : 'None',
        gpsReviewNote: '',
      })
      .returning();
    await audit(req, 'Checked in', 'Attendance', a.id, {
      date,
      mode: b.mode,
      gpsStatus: summary.gpsStatus,
      distanceMeters: summary.distanceMeters,
    });
    res.status(201).json(serializeAttendance(a));
  } catch (e: any) {
    if (isPgErrorCode(e, '23505')) throw conflict('You have already checked in today.');
    throw e;
  }
};

/** POST /api/v1/attendance/punch-out */
export const postAttendancePunchOut: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
  const b = parse(punchOutSchema, req.body);
  const env = loadEnv();
  if (b.location && b.location.accuracyMeters > env.gps.hardMaxAccuracyMeters) {
    throw unprocessable(`GPS accuracy is too poor (±${Math.round(b.location.accuracyMeters)}m; maximum ${env.gps.hardMaxAccuracyMeters}m). Please enable high-accuracy GPS and try again.`);
  }
  const now = new Date();
  const date = todayIST(now);
  const [a] = await db
    .select()
    .from(attendances)
    .where(and(eq(attendances.employeeId, c.employeeId), eq(attendances.date, date)))
    .limit(1);
  if (!a?.inAt) throw unprocessable('Check in first.');
  if (a.outAt) throw conflict('You have already checked out today.');

  const [emp] = await db.select({ workLocationId: employees.workLocationId }).from(employees).where(eq(employees.id, c.employeeId)).limit(1);
  const wlId = a.assignedWorkLocationId || emp?.workLocationId;
  const wlDoc = await resolveWorkLocation(wlId);
  const wl = wlDoc || (a.workLocationSnapshot?.latitude != null ? ({ ...a.workLocationSnapshot, active: true } as any) : null);

  const evalOut = evaluateGeofence({
    mode: a.mode as 'Office' | 'WFH' | 'Client site',
    location: b.location,
    workLocation: wl,
    maxAccuracyMeters: env.gps.maxAccuracyMeters,
  });
  const outLocation = {
    latitude: evalOut.latitude,
    longitude: evalOut.longitude,
    accuracyMeters: evalOut.accuracyMeters,
    capturedAt: now,
    distanceMeters: evalOut.distanceMeters,
    verificationStatus: evalOut.verificationStatus,
    exceptionReason: evalOut.exceptionReason,
  };
  const summary = summarizeAttendanceGps(a.inLocation as any, outLocation);
  const nextReviewStatus = summary.needsReview
    ? a.gpsReviewStatus === 'Rejected'
      ? 'Rejected'
      : 'Pending'
    : a.gpsReviewStatus || 'None';

  const elapsedMs = Math.max(0, now.getTime() - a.inAt.getTime());
  const minutes = Math.round(elapsedMs / 60000);
  const durationSeconds = Math.floor(elapsedMs / 1000);
  const snapshotPatch =
    a.workLocationSnapshot || !wlDoc
      ? {}
      : {
          assignedWorkLocationId: wlDoc.id,
          workLocationSnapshot: {
            name: wlDoc.name,
            address: wlDoc.address,
            latitude: wlDoc.latitude,
            longitude: wlDoc.longitude,
            radiusMeters: wlDoc.radiusMeters,
          },
        };

  const [upd] = await db
    .update(attendances)
    .set({
      outAt: now,
      outTime: timeIST(now),
      minutes,
      status: statusFor(minutes),
      outLocation,
      gpsStatus: summary.gpsStatus,
      distanceMeters: summary.distanceMeters,
      gpsAccuracyMeters: summary.gpsAccuracyMeters,
      exceptionReason: summary.exceptionReason,
      gpsReviewStatus: nextReviewStatus,
      updatedAt: now,
      ...snapshotPatch,
    })
    .where(and(eq(attendances.id, a.id), isNull(attendances.outAt)))
    .returning();
  if (!upd) throw conflict('You have already checked out today.');
  await audit(req, 'Checked out', 'Attendance', a.id, {
    date,
    minutes,
    durationSeconds,
    gpsStatus: summary.gpsStatus,
    distanceMeters: summary.distanceMeters,
  });
  res.json({ ...serializeAttendance(upd), durationSeconds, workStatus: 'Checked Out' });
};

/** GET /api/v1/attendance/today */
export const getAttendanceToday: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const env = loadEnv();
  const now = new Date();
  const date = todayIST(now);
  const [aRow, empRow] = await Promise.all([
    c.employeeId
      ? db.select().from(attendances).where(and(eq(attendances.employeeId, c.employeeId), eq(attendances.date, date))).limit(1).then((r) => r[0] ?? null)
      : null,
    c.employeeId
      ? db.select({ workLocationId: employees.workLocationId }).from(employees).where(eq(employees.id, c.employeeId)).limit(1).then((r) => r[0] ?? null)
      : null,
  ]);
  const wl = empRow?.workLocationId ? await resolveWorkLocation(empRow.workLocationId) : null;
  let workStatus: 'Not Checked In' | 'Working' | 'Checked Out' = 'Not Checked In';
  let durationSeconds = 0;
  if (aRow) {
    if (aRow.inAt && !aRow.outAt) {
      workStatus = 'Working';
      durationSeconds = Math.max(0, Math.floor((now.getTime() - new Date(aRow.inAt).getTime()) / 1000));
    } else if (aRow.outAt || aRow.outTime) {
      workStatus = 'Checked Out';
      durationSeconds = aRow.inAt && aRow.outAt ? Math.max(0, Math.floor((new Date(aRow.outAt).getTime() - new Date(aRow.inAt).getTime()) / 1000)) : Math.max(0, (aRow.minutes || 0) * 60);
    } else if (aRow.status !== 'Absent') {
      workStatus = 'Checked Out';
      durationSeconds = Math.max(0, (aRow.minutes || 0) * 60);
    }
  }
  res.json({
    date,
    record: aRow ? serializeAttendance(aRow) : null,
    serverTime: timeIST(now),
    serverNow: now.toISOString(),
    workStatus,
    durationSeconds,
    assignedWorkLocation: serializeWorkLocationSummary(wl),
    gpsConfig: { maxAccuracyMeters: env.gps.maxAccuracyMeters, hardMaxAccuracyMeters: env.gps.hardMaxAccuracyMeters },
  });
};

/** Employee's own GPS & attendance history. Never exposes other employees.
 * GET /api/v1/attendance/my
 */
export const getAttendanceMy: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
  const q = parse(
    pageQuery.extend({
      month: monthStr.optional(),
      from: dateStr.optional(),
      to: dateStr.optional(),
    }),
    req.query,
  );
  const conds: SQL[] = [eq(attendances.employeeId, c.employeeId)];
  if (q.month) {
    conds.push(gte(attendances.date, monthStart(q.month)), lte(attendances.date, monthEnd(q.month)));
  } else {
    if (q.from) conds.push(gte(attendances.date, q.from));
    if (q.to) conds.push(lte(attendances.date, q.to));
  }
  const whereClause = and(...conds);

  const [empRow, items, totalRows] = await Promise.all([
    db
      .select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept, workLocationId: employees.workLocationId })
      .from(employees)
      .where(eq(employees.id, c.employeeId))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select()
      .from(attendances)
      .where(whereClause)
      .orderBy(desc(attendances.date))
      .offset((q.page - 1) * q.limit)
      .limit(q.limit),
    db.select({ count: sql<number>`count(*)::int` }).from(attendances).where(whereClause),
  ]);
  const wl = empRow?.workLocationId ? await resolveWorkLocation(empRow.workLocationId) : null;
  const total = totalRows[0]?.count ?? 0;

  res.json({
    employee: empRow ? { id: empRow.id, code: empRow.code, name: empRow.name, dept: empRow.dept } : null,
    assignedWorkLocation: serializeWorkLocationSummary(wl),
    items: items.map((r) => ({
      ...serializeAttendance(r),
      durationSeconds:
        r.inAt && r.outAt
          ? Math.max(0, Math.floor((new Date(r.outAt).getTime() - new Date(r.inAt).getTime()) / 1000))
          : (r.minutes || 0) * 60,
    })),
    total,
    page: q.page,
    limit: q.limit,
  });
};

/** Scoped GPS attendance & exception monitoring for HR (company-wide) and Managers (direct reports + self).
 * GET /api/v1/attendance/locations
 */
export const getAttendanceLocations: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (c.role === 'employee') throw forbidden('GPS attendance monitoring is available only to HR and managers.');

  const q = parse(
    pageQuery.extend({
      date: dateStr.optional(),
      from: dateStr.optional(),
      to: dateStr.optional(),
      gpsStatus: z.enum(['All', 'Verified', 'Outside Radius', 'Flagged', 'Unavailable', 'Not Required']).optional(),
      reviewStatus: z.enum(['All', 'None', 'Pending', 'Approved', 'Rejected']).optional(),
      workLocationId: objectId.optional(),
      employeeId: objectId.optional(),
      q: str(80).optional(),
    }),
    req.query,
  );

  if (q.employeeId) await assertCanView(c, q.employeeId);
  const scopeIds = await visibleEmployeeIds(c);

  if (scopeIds !== null && !scopeIds.length) {
    return res.json({
      items: [],
      summary: { total: 0, verified: 0, outsideRadius: 0, flagged: 0, pendingReview: 0 },
      total: 0,
      page: q.page,
      limit: q.limit,
    });
  }

  const baseConds: SQL[] = [];
  if (scopeIds !== null) baseConds.push(inArray(attendances.employeeId, scopeIds));
  if (q.date) baseConds.push(eq(attendances.date, q.date));
  else {
    if (q.from) baseConds.push(gte(attendances.date, q.from));
    if (q.to) baseConds.push(lte(attendances.date, q.to));
  }

  const filterConds: SQL[] = [...baseConds];
  if (q.employeeId) filterConds.push(eq(attendances.employeeId, q.employeeId));
  if (q.gpsStatus && q.gpsStatus !== 'All') filterConds.push(eq(attendances.gpsStatus, q.gpsStatus));
  if (q.reviewStatus && q.reviewStatus !== 'All') filterConds.push(eq(attendances.gpsReviewStatus, q.reviewStatus));
  if (q.workLocationId) filterConds.push(eq(attendances.assignedWorkLocationId, q.workLocationId));

  if (q.q) {
    const pattern = `%${escapeLike(q.q)}%`;
    const empConds: SQL[] = [or(ilike(employees.name, pattern), ilike(employees.code, pattern), ilike(employees.dept, pattern))!];
    if (scopeIds !== null) empConds.push(inArray(employees.id, scopeIds));
    const matchingEmps = await db.select({ id: employees.id }).from(employees).where(and(...empConds));
    const matchIds = matchingEmps.map((e) => e.id);
    if (!matchIds.length) {
      return res.json({
        items: [],
        summary: { total: 0, verified: 0, outsideRadius: 0, flagged: 0, pendingReview: 0 },
        total: 0,
        page: q.page,
        limit: q.limit,
      });
    }
    filterConds.push(inArray(attendances.employeeId, matchIds));
  }

  const whereClause = filterConds.length ? and(...filterConds) : undefined;
  const summaryWhere = baseConds.length ? and(...baseConds) : undefined;

  const [rows, totalRows, aggRows] = await Promise.all([
    db
      .select({
        att: attendances,
        emp: { id: employees.id, code: employees.code, name: employees.name, dept: employees.dept },
      })
      .from(attendances)
      .leftJoin(employees, eq(attendances.employeeId, employees.id))
      .where(whereClause)
      .orderBy(desc(attendances.date), desc(attendances.inAt))
      .offset((q.page - 1) * q.limit)
      .limit(q.limit),
    db.select({ count: sql<number>`count(*)::int` }).from(attendances).where(whereClause),
    db
      .select({
        total: sql<number>`count(*)::int`,
        verified: sql<number>`count(*) filter (where ${attendances.gpsStatus} = 'Verified')::int`,
        outsideRadius: sql<number>`count(*) filter (where ${attendances.gpsStatus} = 'Outside Radius')::int`,
        flagged: sql<number>`count(*) filter (where ${attendances.gpsStatus} = 'Flagged')::int`,
        pendingReview: sql<number>`count(*) filter (where ${attendances.gpsReviewStatus} = 'Pending')::int`,
      })
      .from(attendances)
      .where(summaryWhere),
  ]);

  const counts = aggRows[0] || { total: 0, verified: 0, outsideRadius: 0, flagged: 0, pendingReview: 0 };
  const total = totalRows[0]?.count ?? 0;

  res.json({
    items: rows.map(({ att: r, emp }) => ({
      id: r.id,
      _id: r.id,
      date: fromDbDate(r.date),
      employee: emp ? { id: emp.id, code: emp.code, name: emp.name, dept: emp.dept } : null,
      inAt: r.inAt,
      outAt: r.outAt,
      inTime: r.inTime,
      outTime: r.outTime,
      mode: r.mode,
      status: r.status,
      minutes: r.minutes,
      assignedWorkLocationId: r.assignedWorkLocationId ? r.assignedWorkLocationId : null,
      workLocationSnapshot: r.workLocationSnapshot || null,
      inLocation: r.inLocation || null,
      outLocation: r.outLocation || null,
      gpsStatus: r.gpsStatus || 'Not Required',
      distanceMeters: r.distanceMeters ?? null,
      gpsAccuracyMeters: r.gpsAccuracyMeters ?? null,
      exceptionReason: r.exceptionReason || '',
      gpsReview: {
        status: r.gpsReviewStatus || 'None',
        reviewedBy: r.gpsReviewBy ?? undefined,
        reviewedAt: r.gpsReviewAt ?? undefined,
        note: r.gpsReviewNote || '',
      },
    })),
    summary: counts,
    total,
    page: q.page,
    limit: q.limit,
  });
};

/** HR Admin reviews a flagged/outside-radius GPS attendance record.
 * POST /api/v1/attendance/locations/:id/review
 */
export const postAttendanceLocationsReview: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(gpsReviewSchema, req.body);

  const [a] = await db.select().from(attendances).where(eq(attendances.id, id)).limit(1);
  if (!a) throw notFound('Attendance record');
  if (isSelf(c, a.employeeId)) throw forbidden('You cannot review your own GPS exception.');

  const now = new Date();
  const [upd] = await db
    .update(attendances)
    .set({
      gpsReviewStatus: b.decision,
      gpsReviewBy: c.userId,
      gpsReviewAt: now,
      gpsReviewNote: b.note || '',
      updatedAt: now,
    })
    .where(eq(attendances.id, id))
    .returning();

  await audit(req, `GPS attendance exception ${b.decision.toLowerCase()}`, 'Attendance', a.id, {
    employeeId: a.employeeId,
    date: fromDbDate(a.date),
    gpsStatus: a.gpsStatus,
    note: b.note || '',
  });

  res.json(serializeAttendance(upd));
};

/** Register for one employee and month with per-day status (leave > holiday/weekend > attendance).
 * GET /api/v1/attendance/register
 */
export const getAttendanceRegister: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const q = parse(z.object({ employeeId: objectId.optional(), month: monthStr }), req.query);
  const employeeId = q.employeeId || (c.employeeId ? String(c.employeeId) : null);
  if (!employeeId) throw badRequest('Choose an employee.');
  await assertCanView(c, employeeId);
  const [emp] = await db.select().from(employees).where(eq(employees.id, employeeId)).limit(1);
  if (!emp) throw notFound('Employee');
  const s = await getSettings();
  const mStart = monthStart(q.month);
  const mEnd = monthEnd(q.month);
  const empDoj = fromDbDate(emp.doj);
  const empLwd = fromDbDate(emp.lwd);
  const from = mStart > empDoj ? mStart : empDoj;
  const to = empLwd && empLwd < mEnd ? empLwd : mEnd;
  const today = todayIST();
  const cal = await loadCalendar(mStart, mEnd, s.weekendDays);
  const days = from <= to ? await dayInfos(emp.id, from, to, cal, today) : [];
  const [recs, hols, leaveRows, corrs] = await Promise.all([
    db.select().from(attendances).where(and(eq(attendances.employeeId, employeeId), gte(attendances.date, mStart), lte(attendances.date, mEnd))),
    db.select().from(holidays).where(and(gte(holidays.date, mStart), lte(holidays.date, mEnd))),
    db
      .select()
      .from(leaves)
      .where(and(eq(leaves.employeeId, employeeId), inArray(leaves.status, ['Approved', 'Pending']), lte(leaves.from, mEnd), gte(leaves.to, mStart))),
    db
      .select()
      .from(attendanceCorrections)
      .where(and(eq(attendanceCorrections.employeeId, employeeId), gte(attendanceCorrections.date, mStart), lte(attendanceCorrections.date, mEnd)))
      .orderBy(desc(attendanceCorrections.createdAt)),
  ]);

  const recMap = new Map(recs.map((r) => [fromDbDate(r.date), serializeAttendance(r)]));
  const holMap = new Map(hols.map((h) => [fromDbDate(h.date), h.name]));
  const corrMap = new Map<string, typeof corrs[number]>();
  for (const cItem of corrs) {
    const d = fromDbDate(cItem.date);
    if (!corrMap.has(d)) corrMap.set(d, cItem);
  }
  const normalizedLeaves = leaveRows.map((l) => ({ ...l, from: fromDbDate(l.from), to: fromDbDate(l.to) }));

  const summary = { present: 0, half: 0, absent: 0, leave: 0, lop: 0, missing: 0, late: 0 };
  for (const d of days) {
    if (d.kind === 'present') summary.present++;
    if (d.kind === 'half') summary.half++;
    if (d.kind === 'absent') summary.absent++;
    if (d.kind === 'leave' || d.kind === 'leave-lop') summary.leave++;
    if (d.kind === 'missing') summary.missing++;
    summary.lop += d.lop;
    const rec = recMap.get(d.date);
    if (rec && (d.kind === 'present' || d.kind === 'half') && rec.inTime && rec.inTime > '09:30') {
      summary.late++;
    }
  }
  res.json({
    employee: { id: emp.id, code: emp.code, name: emp.name, dept: emp.dept, designation: emp.designation },
    month: q.month,
    days: days.map((d) => {
      const rec = recMap.get(d.date);
      const lv = normalizedLeaves.find((l) => l.from <= d.date && l.to >= d.date);
      const corr = corrMap.get(d.date);
      const holidayName = holMap.get(d.date) || null;
      const isLate = !!(rec && (d.kind === 'present' || d.kind === 'half') && rec.inTime && rec.inTime > '09:30');
      return {
        ...d,
        holidayName,
        isLate,
        leave: lv ? { type: lv.type, status: lv.status, halfDay: !!lv.halfDay, reason: lv.reason } : null,
        correction: corr
          ? { id: corr.id, status: corr.status, inTime: corr.inTime, outTime: corr.outTime, mode: corr.mode, reason: corr.reason, decisionReason: corr.decisionReason || '' }
          : null,
        record: rec
          ? {
              inAt: rec.inAt,
              outAt: rec.outAt,
              inTime: rec.inTime,
              outTime: rec.outTime,
              mode: rec.mode,
              minutes: rec.minutes,
              source: rec.source,
              gpsStatus: rec.gpsStatus,
              distanceMeters: rec.distanceMeters,
              gpsAccuracyMeters: rec.gpsAccuracyMeters,
              exceptionReason: rec.exceptionReason,
              inLocation: rec.inLocation,
              outLocation: rec.outLocation,
              workLocationSnapshot: rec.workLocationSnapshot,
              gpsReview: rec.gpsReview,
            }
          : null,
      };
    }),
    summary,
  });
};

/** Team/daily view: everyone visible to the caller on one date.
 * GET /api/v1/attendance/daily
 */
export const getAttendanceDaily: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (c.role === 'employee') throw forbidden();
  const q = parse(z.object({ date: dateStr.optional() }), req.query);
  const date = q.date || todayIST();
  const ids = await visibleEmployeeIds(c);
  if (ids !== null && !ids.length) {
    const s = await getSettings();
    const cal = await loadCalendar(date, date, s.weekendDays);
    const holiday = cal.holidays.has(date)
      ? (await db.select({ name: holidays.name }).from(holidays).where(eq(holidays.date, date)).limit(1))[0]?.name ?? null
      : null;
    const weekend = cal.weekend.has(new Date(date + 'T00:00:00Z').getUTCDay());
    return res.json({ date, holiday, weekend, rows: [] });
  }
  const empConds: SQL[] = [lte(employees.doj, date), ne(employees.status, 'Exited')];
  if (ids !== null) empConds.push(inArray(employees.id, ids));
  const emps = await db
    .select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept })
    .from(employees)
    .where(and(...empConds))
    .orderBy(asc(employees.name));
  const empIds = emps.map((e) => e.id);
  const [recs, leaveRows, s] = await Promise.all([
    empIds.length ? db.select().from(attendances).where(and(eq(attendances.date, date), inArray(attendances.employeeId, empIds))) : [],
    empIds.length
      ? db
          .select()
          .from(leaves)
          .where(and(eq(leaves.status, 'Approved'), lte(leaves.from, date), gte(leaves.to, date), inArray(leaves.employeeId, empIds)))
      : [],
    getSettings(),
  ]);
  const cal = await loadCalendar(date, date, s.weekendDays);
  const holiday = cal.holidays.has(date)
    ? (await db.select({ name: holidays.name }).from(holidays).where(eq(holidays.date, date)).limit(1))[0]?.name ?? null
    : null;
  const weekend = cal.weekend.has(new Date(date + 'T00:00:00Z').getUTCDay());
  res.json({
    date,
    holiday,
    weekend,
    rows: emps.map((e) => {
      const r = recs.find((x) => x.employeeId === e.id);
      const l = leaveRows.find((x) => x.employeeId === e.id);
      return {
        employeeId: e.id,
        code: e.code,
        name: e.name,
        dept: e.dept,
        status: l ? `Leave · ${l.type}` : r ? r.status : holiday ? 'Holiday' : weekend ? 'Weekend' : date < todayIST() ? 'Missing' : 'Not checked in',
        inTime: r?.inTime || '',
        outTime: r?.outTime || '',
        mode: r?.mode || '',
        minutes: r?.minutes || 0,
        gpsStatus: r?.gpsStatus || '',
        distanceMeters: r?.distanceMeters ?? null,
        workLocationName: r?.workLocationSnapshot?.name || '',
      };
    }),
  });
};

/** HR can mark a day Absent/Half-day/Present explicitly (audited).
 * PUT /api/v1/attendance/:employeeId/:date
 */
export const putAttendanceByEmployeeIdByDate: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const employeeId = parse(objectId, req.params.employeeId);
  const date = parse(dateStr, req.params.date);
  const b = parse(
    z.object({
      status: z.enum(['Present', 'Half-day', 'Absent']),
      inTime: z.union([z.literal(''), timeStr]).optional(),
      outTime: z.union([z.literal(''), timeStr]).optional(),
      mode: z.enum(['Office', 'WFH', 'Client site']).default('Office'),
      reason: reqStr(300),
    }),
    req.body,
  );
  if (isSelf(c, employeeId)) throw forbidden('You cannot edit your own attendance; submit a correction instead.');
  if (date > todayIST()) throw badRequest('Attendance cannot be recorded for a future date.');
  if (b.inTime && b.outTime && b.outTime <= b.inTime) throw badRequest('Out time must be after in time.');
  const minutes = b.inTime && b.outTime ? minutesBetween(b.inTime, b.outTime) : 0;
  const [a] = await db
    .insert(attendances)
    .values({
      employeeId,
      date,
      status: b.status,
      inTime: b.inTime || '',
      outTime: b.outTime || '',
      mode: b.mode,
      minutes,
      source: 'hr',
    })
    .onConflictDoUpdate({
      target: [attendances.employeeId, attendances.date],
      set: {
        status: b.status,
        inTime: b.inTime || '',
        outTime: b.outTime || '',
        mode: b.mode,
        minutes,
        source: 'hr',
        updatedAt: new Date(),
      },
    })
    .returning();
  await audit(req, 'Attendance set by HR', 'Attendance', a.id, { date, status: b.status, reason: b.reason });
  res.json(serializeAttendance(a));
};

/** POST /api/v1/attendance/corrections */
export const postAttendanceCorrections: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
  const b = parse(corrSchema, req.body);
  if (b.date > todayIST()) throw badRequest('Corrections can only be requested for today or past dates.');
  if (b.outTime <= b.inTime) throw badRequest('Out time must be after in time.');
  const [emp] = await db.select({ doj: employees.doj }).from(employees).where(eq(employees.id, c.employeeId)).limit(1);
  if (!emp || b.date < fromDbDate(emp.doj)) throw badRequest('The date is before your joining date.');
  try {
    const [r] = await db
      .insert(attendanceCorrections)
      .values({
        employeeId: c.employeeId,
        date: b.date,
        inTime: b.inTime,
        outTime: b.outTime,
        mode: b.mode,
        reason: b.reason,
        status: 'Pending',
      })
      .returning();
    await audit(req, 'Attendance correction requested', 'AttendanceCorrection', r.id, { date: b.date });
    res.status(201).json({ ...withId(r), date: fromDbDate(r.date) });
  } catch (e: any) {
    if (isPgErrorCode(e, '23505')) throw conflict('You already have a pending correction for this date.');
    throw e;
  }
};

/** GET /api/v1/attendance/corrections */
export const getAttendanceCorrections: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const q = parse(z.object({ status: z.enum(['Pending', 'Approved', 'Rejected', 'Cancelled']).optional(), mine: z.enum(['1', '0']).optional() }), req.query);
  const conds: SQL[] = [];
  if (q.mine === '1') {
    if (!c.employeeId) return res.json({ items: [] });
    conds.push(eq(attendanceCorrections.employeeId, c.employeeId));
  } else {
    const ids = await visibleEmployeeIds(c);
    if (ids !== null) {
      if (!ids.length) return res.json({ items: [] });
      conds.push(inArray(attendanceCorrections.employeeId, ids));
    }
  }
  if (q.status) conds.push(eq(attendanceCorrections.status, q.status));
  const rows = await db
    .select({
      corr: attendanceCorrections,
      emp: { id: employees.id, code: employees.code, name: employees.name },
    })
    .from(attendanceCorrections)
    .leftJoin(employees, eq(attendanceCorrections.employeeId, employees.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(attendanceCorrections.createdAt))
    .limit(500);
  res.json({
    items: rows.map(({ corr, emp }) => ({
      ...withId(corr),
      date: fromDbDate(corr.date),
      employeeId: emp ? { id: emp.id, _id: emp.id, code: emp.code, name: emp.name } : corr.employeeId,
    })),
  });
};

/** POST /api/v1/attendance/corrections/:id/:decision */
export const postAttendanceCorrectionsByIdByDecision: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const decision = parse(z.enum(['approve', 'reject', 'cancel']), req.params.decision);
  const b = parse(z.object({ reason: str(500).optional() }), req.body);
  const [r] = await db.select().from(attendanceCorrections).where(eq(attendanceCorrections.id, id)).limit(1);
  if (!r) throw notFound('Correction');
  const rDate = fromDbDate(r.date);
  if (decision === 'cancel') {
    if (!isSelf(c, r.employeeId)) throw forbidden();
    const [u] = await db
      .update(attendanceCorrections)
      .set({ status: 'Cancelled', updatedAt: new Date() })
      .where(and(eq(attendanceCorrections.id, id), eq(attendanceCorrections.status, 'Pending')))
      .returning();
    if (!u) throw conflict('Only pending corrections can be cancelled.');
    return res.json({ ...withId(u), date: fromDbDate(u.date) });
  }
  await assertCanDecide(c, r.employeeId);
  if (decision === 'reject' && !b.reason) throw badRequest('Give a reason when rejecting.');
  const out = await withTxn(async (tx) => {
    const now = new Date();
    const [u] = await tx
      .update(attendanceCorrections)
      .set({
        status: decision === 'approve' ? 'Approved' : 'Rejected',
        reviewerId: c.userId,
        decidedAt: now,
        decisionReason: b.reason || '',
        updatedAt: now,
      })
      .where(and(eq(attendanceCorrections.id, id), eq(attendanceCorrections.status, 'Pending')))
      .returning();
    if (!u) throw conflict('This correction has already been decided.');
    if (decision === 'approve') {
      const minutes = minutesBetween(r.inTime, r.outTime);
      await tx
        .insert(attendances)
        .values({
          employeeId: r.employeeId,
          date: rDate,
          inTime: r.inTime,
          outTime: r.outTime,
          mode: r.mode,
          minutes,
          status: statusFor(minutes),
          source: 'correction',
        })
        .onConflictDoUpdate({
          target: [attendances.employeeId, attendances.date],
          set: {
            inTime: r.inTime,
            outTime: r.outTime,
            mode: r.mode,
            minutes,
            status: statusFor(minutes),
            source: 'correction',
            updatedAt: now,
          },
        });
    }
    await audit(req, decision === 'approve' ? 'Attendance correction approved' : 'Attendance correction rejected', 'AttendanceCorrection', id, { date: rDate, reason: b.reason }, tx);
    return { ...withId(u), date: fromDbDate(u.date) };
  });
  res.json(out);
};

// ---------------- Leave ----------------
/** GET /api/v1/leave/balances */
export const getLeaveBalances: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(z.object({ employeeId: objectId.optional(), year: z.coerce.number().int().min(2000).max(2100).optional() }), req.query);
  const employeeId = q.employeeId || (c.employeeId ? String(c.employeeId) : null);
  if (!employeeId) throw badRequest('Choose an employee.');
  await assertCanView(c, employeeId);
  const yr = q.year || +todayIST().slice(0, 4);
  res.json({ year: yr, balances: await balances(employeeId, yr) });
};

/** GET /api/v1/leave */
export const getLeave: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const q = parse(
    z.object({
      status: z.enum(['Pending', 'Approved', 'Rejected', 'Cancelled']).optional(),
      mine: z.enum(['1', '0']).optional(),
      from: dateStr.optional(),
      to: dateStr.optional(),
      employeeId: objectId.optional(),
    }),
    req.query,
  );
  const conds: SQL[] = [];
  const scopeIds = q.mine === '1' ? (c.employeeId ? [c.employeeId] : []) : await visibleEmployeeIds(c);
  if (q.employeeId) {
    await assertCanView(c, q.employeeId);
    conds.push(eq(leaves.employeeId, q.employeeId));
  } else if (scopeIds !== null) {
    if (!scopeIds.length) return res.json({ items: [] });
    conds.push(inArray(leaves.employeeId, scopeIds));
  }
  if (q.status) conds.push(eq(leaves.status, q.status));
  if (q.from) conds.push(gte(leaves.to, q.from));
  if (q.to) conds.push(lte(leaves.from, q.to));

  const rows = await db
    .select({
      lv: leaves,
      emp: { id: employees.id, code: employees.code, name: employees.name, dept: employees.dept },
    })
    .from(leaves)
    .leftJoin(employees, eq(leaves.employeeId, employees.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(leaves.from))
    .limit(500);

  const serialized = rows.map(({ lv, emp }) => ({
    ...withId(lv),
    from: fromDbDate(lv.from),
    to: fromDbDate(lv.to),
    employeeId: emp ? { id: emp.id, _id: emp.id, code: emp.code, name: emp.name, dept: emp.dept } : lv.employeeId,
  }));

  if (c.role !== 'employee' && q.mine !== '1' && serialized.length) {
    const visibleIds = await visibleEmployeeIds(c);
    const minFrom = serialized.reduce((m, x) => (x.from < m ? x.from : m), '9999-12-31');
    const maxTo = serialized.reduce((m, x) => (x.to > m ? x.to : m), '');
    const peerConds: SQL[] = [inArray(leaves.status, ['Approved', 'Pending']), lte(leaves.from, maxTo), gte(leaves.to, minFrom)];
    if (visibleIds !== null && visibleIds.length) peerConds.push(inArray(leaves.employeeId, visibleIds));
    const peers = await db
      .select({
        id: leaves.id,
        employeeId: leaves.employeeId,
        from: leaves.from,
        to: leaves.to,
        empName: employees.name,
      })
      .from(leaves)
      .leftJoin(employees, eq(leaves.employeeId, employees.id))
      .where(and(...peerConds));
    return res.json({
      items: serialized.map((l) => {
        const empId = typeof l.employeeId === 'object' ? l.employeeId.id : l.employeeId;
        const overlaps = peers.filter((p) => p.id !== l.id && p.employeeId !== empId && fromDbDate(p.from) <= l.to && fromDbDate(p.to) >= l.from);
        const overlappingPeers = Array.from(new Set(overlaps.map((p) => p.empName).filter(Boolean) as string[]));
        return { ...l, overlappingPeers };
      }),
    });
  }
  res.json({ items: serialized });
};

/** POST /api/v1/leave */
export const postLeave: RequestHandler = async (req, res) => {
  res.status(201).json(await applyLeave(req, parse(leaveSchema, req.body)));
};

/** POST /api/v1/leave/:id/approve */
export const postLeaveByIdApprove: RequestHandler = async (req, res) =>
  res.json(await decideLeave(req, parse(objectId, req.params.id), true, parse(z.object({ reason: str(500).optional() }), req.body).reason));

/** POST /api/v1/leave/:id/reject */
export const postLeaveByIdReject: RequestHandler = async (req, res) =>
  res.json(await decideLeave(req, parse(objectId, req.params.id), false, parse(z.object({ reason: reqStr(500) }), req.body).reason));

export const postLeaveByIdReconsider: RequestHandler = async (req, res) =>
  res.json(await reconsiderLeave(req, parse(objectId, req.params.id), parse(z.object({ reason: str(500).optional() }), req.body).reason));

/** POST /api/v1/leave/:id/cancel */
export const postLeaveByIdCancel: RequestHandler = async (req, res) => res.json(await cancelLeave(req, parse(objectId, req.params.id)));

/** Calendar: approved/pending leave visible to the caller plus holidays for a month.
 * GET /api/v1/leave/calendar
 */
export const getLeaveCalendar: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const q = parse(z.object({ month: monthStr }), req.query);
  const mStart = monthStart(q.month);
  const mEnd = monthEnd(q.month);
  const scopeIds = await visibleEmployeeIds(c);
  const leaveConds: SQL[] = [inArray(leaves.status, ['Pending', 'Approved']), lte(leaves.from, mEnd), gte(leaves.to, mStart)];
  if (scopeIds !== null) {
    if (!scopeIds.length) {
      const hols = await db.select().from(holidays).where(and(gte(holidays.date, mStart), lte(holidays.date, mEnd)));
      return res.json({ leaves: [], holidays: hols.map((h) => ({ ...withId(h), date: fromDbDate(h.date) })) });
    }
    leaveConds.push(inArray(leaves.employeeId, scopeIds));
  }
  const [leaveRows, holidayRows] = await Promise.all([
    db
      .select({ lv: leaves, emp: { id: employees.id, code: employees.code, name: employees.name } })
      .from(leaves)
      .leftJoin(employees, eq(leaves.employeeId, employees.id))
      .where(and(...leaveConds)),
    db.select().from(holidays).where(and(gte(holidays.date, mStart), lte(holidays.date, mEnd))),
  ]);
  res.json({
    leaves: leaveRows.map(({ lv, emp }) => ({
      ...withId(lv),
      from: fromDbDate(lv.from),
      to: fromDbDate(lv.to),
      employeeId: emp ? { id: emp.id, _id: emp.id, code: emp.code, name: emp.name } : lv.employeeId,
    })),
    holidays: holidayRows.map((h) => ({ ...withId(h), date: fromDbDate(h.date) })),
  });
};

// ---------------- Holidays ----------------
/** GET /api/v1/holidays */
export const getHolidays: RequestHandler = async (req, res) => {
  const db = getDb();
  const q = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }), req.query);
  const y = q.year || +todayIST().slice(0, 4);
  const rows = await db
    .select()
    .from(holidays)
    .where(and(gte(holidays.date, `${y}-01-01`), lte(holidays.date, `${y}-12-31`)))
    .orderBy(asc(holidays.date));
  res.json({ items: rows.map((h) => ({ ...withId(h), date: fromDbDate(h.date) })) });
};

/** POST /api/v1/holidays */
export const postHolidays: RequestHandler = async (req, res) => {
  const db = getDb();
  const b = parse(z.object({ date: dateStr, name: reqStr(120), optional: z.boolean().optional() }), req.body);
  const [h] = await db
    .insert(holidays)
    .values({ date: b.date, name: b.name, optional: !!b.optional })
    .returning();
  await audit(req, 'Holiday added', 'Holiday', h.id, b);
  res.status(201).json({ ...withId(h), date: fromDbDate(h.date) });
};

/** DELETE /api/v1/holidays/:id */
export const deleteHolidaysById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [h] = await db.delete(holidays).where(eq(holidays.id, id)).returning();
  if (!h) throw notFound('Holiday');
  await audit(req, 'Holiday removed', 'Holiday', id, { date: fromDbDate(h.date), name: h.name });
  res.json({ ok: true });
};
