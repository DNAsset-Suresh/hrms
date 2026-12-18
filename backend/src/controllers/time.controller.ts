import type { RequestHandler } from 'express';
import { loadEnv } from '../config/env.js';
import { ctx } from '../middleware/context.js';
import { Attendance, AttendanceCorrection, Employee, Holiday, Leave, WorkLocation } from '../models/index.js';
import { assertCanDecide, assertCanView, isSelf, scopeFilter, visibleEmployeeIds } from '../services/access.js';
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

// under 4 hours worked = half-day

function statusFor(minutes: number) {
  return minutes < HALF_DAY_BELOW_MIN ? 'Half-day' : 'Present';
}

async function resolveWorkLocation(workLocationId?: unknown) {
  if (workLocationId) {
    const wl = await WorkLocation.findById(workLocationId).lean();
    if (wl) return wl;
  }
  return WorkLocation.findOne({ active: true }).sort({ createdAt: 1 }).lean();
}

function serializeWorkLocationSummary(wl: any) {
  if (!wl) return null;
  return {
    id: wl._id ? String(wl._id) : undefined,
    name: wl.name,
    address: wl.address,
    latitude: wl.latitude,
    longitude: wl.longitude,
    radiusMeters: wl.radiusMeters,
    active: wl.active !== false,
  };
}

// ---------------- Attendance ----------------
/** POST /api/v1/attendance/punch-in */
export const postAttendancePunchIn: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(punchInSchema, req.body);
  const env = loadEnv();
  if (b.location && b.location.accuracyMeters > env.gps.hardMaxAccuracyMeters) {
    throw unprocessable(`GPS accuracy is too poor (±${Math.round(b.location.accuracyMeters)}m; maximum ${env.gps.hardMaxAccuracyMeters}m). Please enable high-accuracy GPS and try again.`);
  }
  const now = new Date(); // server time, never the browser's
  const date = todayIST(now);
  const emp = await Employee.findById(c.employeeId).lean();
  if (!emp || emp.status === 'Exited') throw forbidden();
  if (date < emp.doj) throw unprocessable('You cannot check in before your joining date.');
  const onLeave = await Leave.findOne({ employeeId: c.employeeId, status: 'Approved', from: { $lte: date }, to: { $gte: date }, halfDay: false }).lean();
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
    : undefined;

  try {
    const a = await Attendance.create(<any>{
      employeeId: c.employeeId,
      date,
      inAt: now,
      inTime: timeIST(now),
      mode: b.mode,
      status: 'Present',
      source: 'punch',
      assignedWorkLocationId: wl?._id ?? null,
      workLocationSnapshot: snapshot,
      inLocation,
      gpsStatus: summary.gpsStatus,
      distanceMeters: summary.distanceMeters,
      gpsAccuracyMeters: summary.gpsAccuracyMeters,
      exceptionReason: summary.exceptionReason,
      gpsReview: { status: summary.needsReview ? 'Pending' : 'None', note: '' },
    });
    await audit(req, 'Checked in', 'Attendance', a._id, {
      date,
      mode: b.mode,
      gpsStatus: summary.gpsStatus,
      distanceMeters: summary.distanceMeters,
    });
    res.status(201).json(a.toObject());
  } catch (e: any) {
    if (e?.code === 11000) throw conflict('You have already checked in today.');
    throw e;
  }
};

/** POST /api/v1/attendance/punch-out */
export const postAttendancePunchOut: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(punchOutSchema, req.body);
  const env = loadEnv();
  if (b.location && b.location.accuracyMeters > env.gps.hardMaxAccuracyMeters) {
    throw unprocessable(`GPS accuracy is too poor (±${Math.round(b.location.accuracyMeters)}m; maximum ${env.gps.hardMaxAccuracyMeters}m). Please enable high-accuracy GPS and try again.`);
  }
  const now = new Date();
  const date = todayIST(now);
  const a = await Attendance.findOne({ employeeId: c.employeeId, date });
  if (!a?.inAt) throw unprocessable('Check in first.');
  if (a.outAt) throw conflict('You have already checked out today.');

  const emp = await Employee.findById(c.employeeId, { workLocationId: 1 }).lean();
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
    ? a.gpsReview?.status === 'Rejected'
      ? 'Rejected'
      : 'Pending'
    : a.gpsReview?.status || 'None';

  const elapsedMs = Math.max(0, now.getTime() - a.inAt.getTime());
  const minutes = Math.round(elapsedMs / 60000);
  const durationSeconds = Math.floor(elapsedMs / 1000);
  const upd = await Attendance.findOneAndUpdate(
    { _id: a._id, outAt: null },
    {
      outAt: now,
      outTime: timeIST(now),
      minutes,
      status: statusFor(minutes),
      outLocation,
      gpsStatus: summary.gpsStatus,
      distanceMeters: summary.distanceMeters,
      gpsAccuracyMeters: summary.gpsAccuracyMeters,
      exceptionReason: summary.exceptionReason,
      'gpsReview.status': nextReviewStatus,
      ...(a.workLocationSnapshot || !wlDoc
        ? {}
        : {
            assignedWorkLocationId: wlDoc._id,
            workLocationSnapshot: {
              name: wlDoc.name,
              address: wlDoc.address,
              latitude: wlDoc.latitude,
              longitude: wlDoc.longitude,
              radiusMeters: wlDoc.radiusMeters,
            },
          }),
    },
    { returnDocument: 'after' },
  );
  if (!upd) throw conflict('You have already checked out today.');
  await audit(req, 'Checked out', 'Attendance', a._id, {
    date,
    minutes,
    durationSeconds,
    gpsStatus: summary.gpsStatus,
    distanceMeters: summary.distanceMeters,
  });
  res.json({ ...upd.toObject(), durationSeconds, workStatus: 'Checked Out' });
};

/** GET /api/v1/attendance/today */
export const getAttendanceToday: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const env = loadEnv();
  const now = new Date();
  const date = todayIST(now);
  const [a, emp] = await Promise.all([
    Attendance.findOne({ employeeId: c.employeeId, date }).lean(),
    Employee.findById(c.employeeId, { workLocationId: 1 }).lean(),
  ]);
  const wl = emp?.workLocationId ? await WorkLocation.findById(emp.workLocationId).lean() : null;
  let workStatus: 'Not Checked In' | 'Working' | 'Checked Out' = 'Not Checked In';
  let durationSeconds = 0;
  if (a) {
    if (a.inAt && !a.outAt) {
      workStatus = 'Working';
      durationSeconds = Math.max(0, Math.floor((now.getTime() - new Date(a.inAt).getTime()) / 1000));
    } else if (a.outAt || a.outTime) {
      workStatus = 'Checked Out';
      durationSeconds = a.inAt && a.outAt ? Math.max(0, Math.floor((new Date(a.outAt).getTime() - new Date(a.inAt).getTime()) / 1000)) : Math.max(0, (a.minutes || 0) * 60);
    } else if (a.status !== 'Absent') {
      workStatus = 'Checked Out';
      durationSeconds = Math.max(0, (a.minutes || 0) * 60);
    }
  }
  res.json({
    date,
    record: a,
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
  const q = parse(
    pageQuery.extend({
      month: monthStr.optional(),
      from: dateStr.optional(),
      to: dateStr.optional(),
    }),
    req.query,
  );
  const filter: any = { employeeId: c.employeeId };
  if (q.month) {
    filter.date = { $gte: monthStart(q.month), $lte: monthEnd(q.month) };
  } else if (q.from || q.to) {
    filter.date = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  }

  const [emp, items, total] = await Promise.all([
    Employee.findById(c.employeeId, { code: 1, name: 1, dept: 1, workLocationId: 1 }).lean(),
    Attendance.find(filter)
      .sort({ date: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
    Attendance.countDocuments(filter),
  ]);
  const wl = emp?.workLocationId ? await WorkLocation.findById(emp.workLocationId).lean() : null;

  res.json({
    employee: emp ? { id: String(emp._id), code: emp.code, name: emp.name, dept: emp.dept } : null,
    assignedWorkLocation: serializeWorkLocationSummary(wl),
    items: items.map((r: any) => ({
      ...r,
      id: String(r._id),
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
  const scope = await scopeFilter(c, 'employeeId');
  const filter: any = { ...scope };

  if (q.employeeId) filter.employeeId = q.employeeId;
  if (q.date) {
    filter.date = q.date;
  } else if (q.from || q.to) {
    filter.date = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  }
  if (q.gpsStatus && q.gpsStatus !== 'All') filter.gpsStatus = q.gpsStatus;
  if (q.reviewStatus && q.reviewStatus !== 'All') filter['gpsReview.status'] = q.reviewStatus;
  if (q.workLocationId) filter.assignedWorkLocationId = q.workLocationId;

  if (q.q) {
    const rx = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const empScope = await visibleEmployeeIds(c);
    const matchingEmps = await Employee.find(
      { ...(empScope ? { _id: { $in: empScope } } : {}), $or: [{ name: rx }, { code: rx }, { dept: rx }] },
      { _id: 1 },
    ).lean();
    const matchIds = matchingEmps.map((e) => e._id);
    if (q.employeeId) {
      if (!matchIds.some((id) => String(id) === q.employeeId)) filter.employeeId = { $in: [] };
    } else {
      filter.employeeId = { $in: matchIds };
    }
  }

  const [items, total, aggCounts] = await Promise.all([
    Attendance.find(filter)
      .sort({ date: -1, inAt: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .populate('employeeId', 'code name dept designation')
      .lean(),
    Attendance.countDocuments(filter),
    Attendance.aggregate([
      { $match: { ...scope, ...(filter.date ? { date: filter.date } : {}) } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          verified: { $sum: { $cond: [{ $eq: ['$gpsStatus', 'Verified'] }, 1, 0] } },
          outsideRadius: { $sum: { $cond: [{ $eq: ['$gpsStatus', 'Outside Radius'] }, 1, 0] } },
          flagged: { $sum: { $cond: [{ $eq: ['$gpsStatus', 'Flagged'] }, 1, 0] } },
          pendingReview: { $sum: { $cond: [{ $eq: ['$gpsReview.status', 'Pending'] }, 1, 0] } },
        },
      },
    ]),
  ]);

  const counts = aggCounts[0] || { total: 0, verified: 0, outsideRadius: 0, flagged: 0, pendingReview: 0 };

  res.json({
    items: items.map((r: any) => ({
      id: String(r._id),
      date: r.date,
      employee: r.employeeId
        ? { id: String(r.employeeId._id), code: r.employeeId.code, name: r.employeeId.name, dept: r.employeeId.dept }
        : null,
      inAt: r.inAt,
      outAt: r.outAt,
      inTime: r.inTime,
      outTime: r.outTime,
      mode: r.mode,
      status: r.status,
      minutes: r.minutes,
      assignedWorkLocationId: r.assignedWorkLocationId ? String(r.assignedWorkLocationId) : null,
      workLocationSnapshot: r.workLocationSnapshot || null,
      inLocation: r.inLocation || null,
      outLocation: r.outLocation || null,
      gpsStatus: r.gpsStatus || 'Not Required',
      distanceMeters: r.distanceMeters ?? null,
      gpsAccuracyMeters: r.gpsAccuracyMeters ?? null,
      exceptionReason: r.exceptionReason || '',
      gpsReview: r.gpsReview || { status: 'None', note: '' },
    })),
    summary: {
      total: counts.total,
      verified: counts.verified,
      outsideRadius: counts.outsideRadius,
      flagged: counts.flagged,
      pendingReview: counts.pendingReview,
    },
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
  const id = parse(objectId, req.params.id);
  const b = parse(gpsReviewSchema, req.body);

  const a = await Attendance.findById(id);
  if (!a) throw notFound('Attendance record');
  if (isSelf(c, a.employeeId)) throw forbidden('You cannot review your own GPS exception.');

  a.gpsReview = {
    status: b.decision,
    reviewedBy: c.userId,
    reviewedAt: new Date(),
    note: b.note || '',
  } as any;
  await a.save();

  await audit(req, `GPS attendance exception ${b.decision.toLowerCase()}`, 'Attendance', a._id, {
    employeeId: String(a.employeeId),
    date: a.date,
    gpsStatus: a.gpsStatus,
    note: b.note || '',
  });

  res.json(a.toObject());
};

/** Register for one employee and month with per-day status (leave > holiday/weekend > attendance).
 * GET /api/v1/attendance/register
 */
export const getAttendanceRegister: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(z.object({ employeeId: objectId.optional(), month: monthStr }), req.query);
  const employeeId = q.employeeId || (c.employeeId ? String(c.employeeId) : null);
  if (!employeeId) throw badRequest('Choose an employee.');
  await assertCanView(c, employeeId);
  const emp = await Employee.findById(employeeId).lean();
  if (!emp) throw notFound('Employee');
  const s = await getSettings();
  const mStart = monthStart(q.month);
  const mEnd = monthEnd(q.month);
  const from = mStart > emp.doj ? mStart : emp.doj;
  const to = emp.lwd && emp.lwd < mEnd ? emp.lwd : mEnd;
  const today = todayIST();
  const cal = await loadCalendar(mStart, mEnd, s.weekendDays);
  const days = from <= to ? await dayInfos(emp._id, from, to, cal, today) : [];
  const [recs, hols, leaves, corrs] = await Promise.all([
    Attendance.find({ employeeId, date: { $gte: mStart, $lte: mEnd } }).lean(),
    Holiday.find({ date: { $gte: mStart, $lte: mEnd } }).lean(),
    Leave.find({ employeeId, status: { $in: ['Approved', 'Pending'] }, from: { $lte: mEnd }, to: { $gte: mStart } }).lean(),
    AttendanceCorrection.find({ employeeId, date: { $gte: mStart, $lte: mEnd } }).sort({ createdAt: -1 }).lean(),
  ]);
  const recMap = new Map(recs.map((r) => [r.date, r]));
  const holMap = new Map(hols.map((h) => [h.date, h.name]));
  const corrMap = new Map<string, any>();
  for (const cItem of corrs) if (!corrMap.has(cItem.date)) corrMap.set(cItem.date, cItem);

  const summary = { present: 0, half: 0, absent: 0, leave: 0, lop: 0, missing: 0, late: 0 };
  for (const d of days) {
    if (d.kind === 'present') summary.present++;
    if (d.kind === 'half') summary.half++;
    if (d.kind === 'absent') summary.absent++;
    if (d.kind === 'leave' || d.kind === 'leave-lop') summary.leave++;
    if (d.kind === 'missing') summary.missing++;
    summary.lop += d.lop;
    const rec: any = recMap.get(d.date);
    if (rec && (d.kind === 'present' || d.kind === 'half') && rec.inTime && rec.inTime > '09:30') {
      summary.late++;
    }
  }
  res.json({
    employee: { id: String(emp._id), code: emp.code, name: emp.name, dept: emp.dept, designation: emp.designation },
    month: q.month,
    days: days.map((d) => {
      const rec: any = recMap.get(d.date);
      const lv = leaves.find((l) => l.from <= d.date && l.to >= d.date);
      const corr = corrMap.get(d.date);
      const holidayName = holMap.get(d.date) || null;
      const isLate = !!(rec && (d.kind === 'present' || d.kind === 'half') && rec.inTime && rec.inTime > '09:30');
      return {
        ...d,
        holidayName,
        isLate,
        leave: lv ? { type: lv.type, status: lv.status, halfDay: !!lv.halfDay, reason: lv.reason } : null,
        correction: corr
          ? { id: String(corr._id), status: corr.status, inTime: corr.inTime, outTime: corr.outTime, mode: corr.mode, reason: corr.reason, decisionReason: corr.decisionReason || '' }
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
  if (c.role === 'employee') throw forbidden();
  const q = parse(z.object({ date: dateStr.optional() }), req.query);
  const date = q.date || todayIST();
  const ids = await visibleEmployeeIds(c);
  const emps = await Employee.find({ ...(ids ? { _id: { $in: ids } } : {}), doj: { $lte: date }, status: { $ne: 'Exited' } }, { code: 1, name: 1, dept: 1 }).sort({ name: 1 }).lean();
  const recs = await Attendance.find({ date, employeeId: { $in: emps.map((e) => e._id) } }).lean();
  const leaves = await Leave.find({ status: 'Approved', from: { $lte: date }, to: { $gte: date }, employeeId: { $in: emps.map((e) => e._id) } }).lean();
  const s = await getSettings();
  const cal = await loadCalendar(date, date, s.weekendDays);
  const holiday = cal.holidays.has(date) ? (await Holiday.findOne({ date }).lean())?.name : null;
  const weekend = cal.weekend.has(new Date(date + 'T00:00:00Z').getUTCDay());
  res.json({
    date,
    holiday,
    weekend,
    rows: emps.map((e) => {
      const r = recs.find((x) => String(x.employeeId) === String(e._id));
      const l = leaves.find((x) => String(x.employeeId) === String(e._id));
      return {
        employeeId: String(e._id),
        code: e.code,
        name: e.name,
        dept: e.dept,
        status: l ? `Leave · ${l.type}` : r ? r.status : holiday ? 'Holiday' : weekend ? 'Weekend' : date < todayIST() ? 'Missing' : 'Not checked in',
        inTime: r?.inTime || '',
        outTime: r?.outTime || '',
        mode: r?.mode || '',
        minutes: r?.minutes || 0,
        gpsStatus: (r as any)?.gpsStatus || '',
        distanceMeters: (r as any)?.distanceMeters ?? null,
        workLocationName: (r as any)?.workLocationSnapshot?.name || '',
      };
    }),
  });
};

/** HR can mark a day Absent/Half-day/Present explicitly (audited).
 * PUT /api/v1/attendance/:employeeId/:date
 */
export const putAttendanceByEmployeeIdByDate: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const employeeId = parse(objectId, req.params.employeeId);
  const date = parse(dateStr, req.params.date);
  const b = parse(z.object({ status: z.enum(['Present', 'Half-day', 'Absent']), inTime: z.union([z.literal(''), timeStr]).optional(), outTime: z.union([z.literal(''), timeStr]).optional(), mode: z.enum(['Office', 'WFH', 'Client site']).default('Office'), reason: reqStr(300) }), req.body);
  if (isSelf(c, employeeId)) throw forbidden('You cannot edit your own attendance; submit a correction instead.');
  if (date > todayIST()) throw badRequest('Attendance cannot be recorded for a future date.');
  if (b.inTime && b.outTime && b.outTime <= b.inTime) throw badRequest('Out time must be after in time.');
  const minutes = b.inTime && b.outTime ? minutesBetween(b.inTime, b.outTime) : 0;
  const a = await Attendance.findOneAndUpdate({ employeeId, date }, { status: b.status, inTime: b.inTime || '', outTime: b.outTime || '', mode: b.mode, minutes, source: 'hr' }, { upsert: true, returnDocument: 'after' });
  await audit(req, 'Attendance set by HR', 'Attendance', a._id, { date, status: b.status, reason: b.reason });
  res.json(a.toObject());
};

/** POST /api/v1/attendance/corrections */
export const postAttendanceCorrections: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(corrSchema, req.body);
  if (b.date > todayIST()) throw badRequest('Corrections can only be requested for today or past dates.');
  if (b.outTime <= b.inTime) throw badRequest('Out time must be after in time.');
  const emp = await Employee.findById(c.employeeId).lean();
  if (!emp || b.date < emp.doj) throw badRequest('The date is before your joining date.');
  try {
    const r = await AttendanceCorrection.create(<any>{ employeeId: c.employeeId, ...b, status: 'Pending' });
    await audit(req, 'Attendance correction requested', 'AttendanceCorrection', r._id, { date: b.date });
    res.status(201).json(r.toObject());
  } catch (e: any) {
    if (e?.code === 11000) throw conflict('You already have a pending correction for this date.');
    throw e;
  }
};

/** GET /api/v1/attendance/corrections */
export const getAttendanceCorrections: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(z.object({ status: z.enum(['Pending', 'Approved', 'Rejected', 'Cancelled']).optional(), mine: z.enum(['1', '0']).optional() }), req.query);
  const f: any = q.mine === '1' ? { employeeId: c.employeeId } : await scopeFilter(c);
  if (q.status) f.status = q.status;
  const items = await AttendanceCorrection.find(f).sort({ createdAt: -1 }).limit(500).populate('employeeId', 'code name').lean();
  res.json({ items });
};

/** POST /api/v1/attendance/corrections/:id/:decision */
export const postAttendanceCorrectionsByIdByDecision: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const decision = parse(z.enum(['approve', 'reject', 'cancel']), req.params.decision);
  const b = parse(z.object({ reason: str(500).optional() }), req.body);
  const r = await AttendanceCorrection.findById(id).lean();
  if (!r) throw notFound('Correction');
  if (decision === 'cancel') {
    if (!isSelf(c, r.employeeId)) throw forbidden();
    const u = await AttendanceCorrection.findOneAndUpdate({ _id: id, status: 'Pending' }, { status: 'Cancelled' }, { returnDocument: 'after' });
    if (!u) throw conflict('Only pending corrections can be cancelled.');
    return res.json(u.toObject());
  }
  await assertCanDecide(c, r.employeeId);
  if (decision === 'reject' && !b.reason) throw badRequest('Give a reason when rejecting.');
  const out = await withTxn(async (session) => {
    const u = await AttendanceCorrection.findOneAndUpdate({ _id: id, status: 'Pending' }, { status: decision === 'approve' ? 'Approved' : 'Rejected', reviewerId: c.userId, decidedAt: new Date(), decisionReason: b.reason || '' }, { returnDocument: 'after', session });
    if (!u) throw conflict('This correction has already been decided.');
    if (decision === 'approve') {
      const minutes = minutesBetween(r.inTime, r.outTime);
      await Attendance.findOneAndUpdate(
        { employeeId: r.employeeId, date: r.date },
        { inTime: r.inTime, outTime: r.outTime, mode: r.mode, minutes, status: statusFor(minutes), source: 'correction' },
        { upsert: true, returnDocument: 'after', session },
      );
    }
    await audit(req, decision === 'approve' ? 'Attendance correction approved' : 'Attendance correction rejected', 'AttendanceCorrection', id, { date: r.date, reason: b.reason }, session);
    return u.toObject();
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
  res.json({ year: q.year || +todayIST().slice(0, 4), balances: await balances(employeeId, q.year || +todayIST().slice(0, 4)) });
};

/** GET /api/v1/leave */
export const getLeave: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(z.object({ status: z.enum(['Pending', 'Approved', 'Rejected', 'Cancelled']).optional(), mine: z.enum(['1', '0']).optional(), from: dateStr.optional(), to: dateStr.optional(), employeeId: objectId.optional() }), req.query);
  let f: any = q.mine === '1' ? { employeeId: c.employeeId } : await scopeFilter(c);
  if (q.employeeId) {
    await assertCanView(c, q.employeeId);
    f = { employeeId: q.employeeId };
  }
  if (q.status) f.status = q.status;
  if (q.from) f.to = { $gte: q.from };
  if (q.to) f.from = { $lte: q.to };
  const items = await Leave.find(f).sort({ from: -1 }).limit(500).populate('employeeId', 'code name dept').lean();
  if (c.role !== 'employee' && q.mine !== '1' && items.length) {
    const scope = await scopeFilter(c);
    const minFrom = items.reduce((m: string, x: any) => (x.from < m ? x.from : m), '9999-12-31');
    const maxTo = items.reduce((m: string, x: any) => (x.to > m ? x.to : m), '');
    const peers = await Leave.find({ ...scope, status: { $in: ['Approved', 'Pending'] }, from: { $lte: maxTo }, to: { $gte: minFrom } })
      .populate('employeeId', 'name')
      .lean();
    return res.json({
      items: items.map((l: any) => {
        const empId = String(l.employeeId?._id ?? l.employeeId);
        const overlaps = peers.filter(
          (p: any) => String(p._id) !== String(l._id) && String(p.employeeId?._id ?? p.employeeId) !== empId && p.from <= l.to && p.to >= l.from,
        );
        const overlappingPeers = Array.from(new Set(overlaps.map((p: any) => p.employeeId?.name).filter(Boolean)));
        return { ...l, overlappingPeers };
      }),
    });
  }
  res.json({ items });
};

/** POST /api/v1/leave */
export const postLeave: RequestHandler = async (req, res) => {
  res.status(201).json(await applyLeave(req, parse(leaveSchema, req.body)));
};

/** POST /api/v1/leave/:id/approve */
export const postLeaveByIdApprove: RequestHandler = async (req, res) => res.json(await decideLeave(req, parse(objectId, req.params.id), true, parse(z.object({ reason: str(500).optional() }), req.body).reason));

/** POST /api/v1/leave/:id/reject */
export const postLeaveByIdReject: RequestHandler = async (req, res) => res.json(await decideLeave(req, parse(objectId, req.params.id), false, parse(z.object({ reason: reqStr(500) }), req.body).reason));
export const postLeaveByIdReconsider: RequestHandler = async (req, res) => res.json(await reconsiderLeave(req, parse(objectId, req.params.id), parse(z.object({ reason: str(500).optional() }), req.body).reason));

/** POST /api/v1/leave/:id/cancel */
export const postLeaveByIdCancel: RequestHandler = async (req, res) => res.json(await cancelLeave(req, parse(objectId, req.params.id)));

/** Calendar: approved/pending leave visible to the caller plus holidays for a month.
 * GET /api/v1/leave/calendar
 */
export const getLeaveCalendar: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(z.object({ month: monthStr }), req.query);
  const f: any = { ...(await scopeFilter(c)), status: { $in: ['Pending', 'Approved'] }, from: { $lte: monthEnd(q.month) }, to: { $gte: monthStart(q.month) } };
  const [leaves, holidays] = await Promise.all([Leave.find(f).populate('employeeId', 'code name').lean(), Holiday.find({ date: { $gte: monthStart(q.month), $lte: monthEnd(q.month) } }).lean()]);
  res.json({ leaves, holidays });
};

// ---------------- Holidays ----------------
/** GET /api/v1/holidays */
export const getHolidays: RequestHandler = async (req, res) => {
  const q = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }), req.query);
  const y = q.year || +todayIST().slice(0, 4);
  res.json({ items: await Holiday.find({ date: { $gte: `${y}-01-01`, $lte: `${y}-12-31` } }).sort({ date: 1 }).lean() });
};

/** POST /api/v1/holidays */
export const postHolidays: RequestHandler = async (req, res) => {
  const b = parse(z.object({ date: dateStr, name: reqStr(120), optional: z.boolean().optional() }), req.body);
  const h = await Holiday.create(b);
  await audit(req, 'Holiday added', 'Holiday', h._id, b);
  res.status(201).json(h.toObject());
};

/** DELETE /api/v1/holidays/:id */
export const deleteHolidaysById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const h = await Holiday.findByIdAndDelete(id).lean();
  if (!h) throw notFound('Holiday');
  await audit(req, 'Holiday removed', 'Holiday', id, { date: h.date, name: h.name });
  res.json({ ok: true });
};
