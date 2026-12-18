import type { RequestHandler } from 'express';
import { and, asc, desc, eq, gte, gt, inArray, lte, lt, ne, notInArray, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import {
  assets,
  attendanceCorrections,
  attendances,
  candidates,
  cases,
  courses,
  employeeDocuments,
  employeeProfileChangeRequests,
  employees,
  enrollments,
  exits,
  expenses,
  holidays,
  leaves,
  payrollLines,
  payrollRuns,
  requisitions,
  tasks,
  workReports,
} from '../db/schema/index.js';
import { fromDbDate, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { directReportIds, isHR, visibleEmployeeIds } from '../services/access.js';
import { isWorkingDay, loadCalendar } from '../services/calendar.js';
import { ctcAt, revisionsByEmployee } from '../services/compensation.js';
import { getSettings } from '../services/settings.js';
import { addDays, diffDays, monthEnd, shiftMonth, todayIST } from '../utils/dates.js';
import { dateStr, parse, z } from '../validators/common.js';

const mmdd = (d?: string | null) => (d ? d.slice(5) : '');

/** Role-specific dashboard. Every figure is computed from records the caller may see.
 * GET /api/v1/dashboard
 */
export const getDashboard: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const today = todayIST();
  const ids = await visibleEmployeeIds(c);
  if (ids !== null && !ids.length && c.role !== 'employee') {
    return res.json({
      role: c.role,
      asOf: today,
      headcount: 0,
      noticePeriod: [],
      attendanceToday: { punchedIn: 0, of: 0 },
      onLeaveToday: [],
      pendingApprovals: 0,
      birthdays: [],
      anniversaries: [],
      definitions: {
        headcount: 'Active + notice-period employees who have joined (HR: company; manager: direct reports)',
        attendanceToday: 'Employees with an attendance record today / people in scope',
      },
    });
  }

  const team = c.role === 'manager' ? await directReportIds(c) : [];
  const empConds: SQL[] = [notInArray(employees.status, ['Exited', 'Inactive']), lte(employees.doj, today)];
  if (ids !== null) empConds.push(inArray(employees.id, ids));

  const current = await db
    .select({
      id: employees.id,
      name: employees.name,
      code: employees.code,
      dob: employees.dob,
      doj: employees.doj,
      status: employees.status,
      lwd: employees.lwd,
      dept: employees.dept,
      probationEndDate: employees.probationEndDate,
      confirmationDate: employees.confirmationDate,
    })
    .from(employees)
    .where(and(...empConds));

  const peopleIds: string[] =
    c.role === 'employee' ? (c.employeeId ? [c.employeeId] : []) : c.role === 'manager' ? team : current.map((e) => e.id);

  const [presentCountRows, onLeave] = await Promise.all([
    peopleIds.length
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(attendances)
          .where(and(eq(attendances.date, today), inArray(attendances.employeeId, peopleIds)))
      : Promise.resolve([{ count: 0 }]),
    peopleIds.length
      ? db
          .select({
            type: leaves.type,
            empName: employees.name,
          })
          .from(leaves)
          .leftJoin(employees, eq(leaves.employeeId, employees.id))
          .where(and(eq(leaves.status, 'Approved'), lte(leaves.from, today), gte(leaves.to, today), inArray(leaves.employeeId, peopleIds)))
      : Promise.resolve([]),
  ]);
  const present = presentCountRows[0]?.count ?? 0;

  let pendingApprovals = 0;
  if (c.role !== 'employee') {
    const scopeCondFor = (col: any): SQL | undefined => {
      if (isHR(c)) return c.employeeId ? ne(col, c.employeeId) : undefined;
      return inArray(col, team);
    };
    if (isHR(c) || team.length) {
      const counts = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(leaves).where(and(scopeCondFor(leaves.employeeId), eq(leaves.status, 'Pending'))),
        db.select({ count: sql<number>`count(*)::int` }).from(expenses).where(and(scopeCondFor(expenses.employeeId), eq(expenses.status, 'Submitted'))),
        db.select({ count: sql<number>`count(*)::int` }).from(attendanceCorrections).where(and(scopeCondFor(attendanceCorrections.employeeId), eq(attendanceCorrections.status, 'Pending'))),
        db.select({ count: sql<number>`count(*)::int` }).from(exits).where(and(scopeCondFor(exits.employeeId), eq(exits.status, 'Submitted'))),
      ]);
      pendingApprovals = counts.reduce((a, b) => a + (b[0]?.count ?? 0), 0);
    }
  }

  const in30 = addDays(today, 30);
  const upcoming = (field: 'dob' | 'doj') =>
    current
      .filter((e) => e[field])
      .map((e) => {
        const val = fromDbDate(e[field]);
        let next = `${today.slice(0, 4)}-${mmdd(val)}`;
        if (mmdd(val) === '02-29' && !/^\d{4}-02-29$/.test(next)) next = `${today.slice(0, 4)}-02-28`;
        if (next < today) next = `${+today.slice(0, 4) + 1}-${mmdd(val)}`;
        return { name: e.name, code: e.code, date: next, years: +next.slice(0, 4) - +val.slice(0, 4) };
      })
      .filter((x) => x.date <= in30 && (field === 'dob' || x.years > 0))
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, 8);

  const out: any = {
    role: c.role,
    asOf: today,
    headcount: c.role === 'employee' ? undefined : c.role === 'manager' ? team.length : current.length,
    noticePeriod:
      c.role === 'employee'
        ? undefined
        : current
            .filter((e) => ['Notice', 'Notice Period', 'Resigned'].includes(e.status) && (isHR(c) || team.includes(e.id)))
            .map((e) => ({ name: e.name, code: e.code, lwd: fromDbDate(e.lwd) })),
    attendanceToday: { punchedIn: present, of: peopleIds.length },
    onLeaveToday: onLeave.map((l) => ({ name: l.empName, type: l.type })),
    pendingApprovals,
    birthdays: c.role === 'employee' ? [] : upcoming('dob').map(({ years: _y, ...x }) => x),
    anniversaries: c.role === 'employee' ? [] : upcoming('doj'),
    definitions: {
      headcount: 'Active + notice-period employees who have joined (HR: company; manager: direct reports)',
      attendanceToday: 'Employees with an attendance record today / people in scope',
    },
  };

  if (c.role === 'manager') {
    if (team.length) {
      const [openTasks, overdueTasks, openWorkIssues, lateToday] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(tasks).where(and(inArray(tasks.assignedTo, team), ne(tasks.status, 'Completed'))),
        db.select({ count: sql<number>`count(*)::int` }).from(tasks).where(and(inArray(tasks.assignedTo, team), ne(tasks.status, 'Completed'), lt(tasks.dueDate, today))),
        db.select({ count: sql<number>`count(*)::int` }).from(workReports).where(and(inArray(workReports.employeeId, team), eq(workReports.kind, 'issue'), ne(workReports.status, 'Resolved'))),
        db.select({ count: sql<number>`count(*)::int` }).from(attendances).where(and(eq(attendances.date, today), inArray(attendances.employeeId, team), gt(attendances.inTime, '09:30'))),
      ]);
      out.teamStats = {
        openTasks: openTasks[0]?.count ?? 0,
        overdueTasks: overdueTasks[0]?.count ?? 0,
        openWorkIssues: openWorkIssues[0]?.count ?? 0,
        lateToday: lateToday[0]?.count ?? 0,
      };
    } else {
      out.teamStats = { openTasks: 0, overdueTasks: 0, openWorkIssues: 0, lateToday: 0 };
    }
  }

  if (isHR(c)) {
    const mStart = today.slice(0, 7) + '-01';
    const [openReqs, joinerRows, exitRows, lastRunRows, mandatory, openCaseRows, expDocRows, pendingChangeRows, assetAssigned, assetInStock] =
      await Promise.all([
        db.select({ openings: requisitions.openings, filled: requisitions.filled }).from(requisitions).where(eq(requisitions.status, 'Open')),
        db.select({ count: sql<number>`count(*)::int` }).from(employees).where(and(gte(employees.doj, mStart), lte(employees.doj, today))),
        db.select({ count: sql<number>`count(*)::int` }).from(employees).where(and(eq(employees.status, 'Exited'), gte(employees.lwd, mStart), lte(employees.lwd, today))),
        db.select().from(payrollRuns).where(eq(payrollRuns.status, 'Locked')).orderBy(desc(payrollRuns.period)).limit(1),
        db.select({ id: courses.id }).from(courses).where(and(eq(courses.mandatory, true), eq(courses.active, true))),
        db.select({ count: sql<number>`count(*)::int` }).from(cases).where(inArray(cases.status, ['Open', 'In progress'])),
        db.select({ count: sql<number>`count(*)::int` }).from(employeeDocuments).where(and(gte(employeeDocuments.expiryDate, today), lte(employeeDocuments.expiryDate, in30))),
        db.select({ count: sql<number>`count(*)::int` }).from(employeeProfileChangeRequests).where(eq(employeeProfileChangeRequests.status, 'Pending')),
        db.select({ count: sql<number>`count(*)::int` }).from(assets).where(eq(assets.status, 'Assigned')),
        db.select({ count: sql<number>`count(*)::int` }).from(assets).where(eq(assets.status, 'In stock')),
      ]);

    const pendingChangeRequests = pendingChangeRows[0]?.count ?? 0;
    out.pendingApprovals += pendingChangeRequests;

    const mandatoryIds = mandatory.map((m) => m.id);
    const currentIds = current.map((e) => e.id);
    const completedMandatory =
      mandatoryIds.length && currentIds.length
        ? (
            await db
              .select({ count: sql<number>`count(*)::int` })
              .from(enrollments)
              .where(and(inArray(enrollments.courseId, mandatoryIds), inArray(enrollments.employeeId, currentIds), eq(enrollments.status, 'Completed')))
          )[0]?.count ?? 0
        : 0;

    out.openPositions = openReqs.reduce((n, r) => n + r.openings - r.filled, 0);
    out.joinersThisMonth = joinerRows[0]?.count ?? 0;
    out.exitsThisMonth = exitRows[0]?.count ?? 0;
    out.openCases = openCaseRows[0]?.count ?? 0;
    out.expiringDocuments = expDocRows[0]?.count ?? 0;
    out.pendingChangeRequests = pendingChangeRequests;
    out.probationsEndingSoon = current
      .filter((e) => e.probationEndDate && fromDbDate(e.probationEndDate) >= today && fromDbDate(e.probationEndDate) <= in30 && !e.confirmationDate)
      .map((e) => ({ name: e.name, code: e.code, probationEndDate: fromDbDate(e.probationEndDate) }));
    const lastRun = lastRunRows[0];
    out.payroll = lastRun ? { period: lastRun.period, ...(lastRun.totals as any) } : null;
    const required = mandatory.length * current.length;
    out.mandatoryTraining = {
      completed: completedMandatory,
      required,
      pct: required ? Math.round((completedMandatory / required) * 100) : 100,
    };
    out.assets = {
      assigned: assetAssigned[0]?.count ?? 0,
      inStock: assetInStock[0]?.count ?? 0,
    };
  }

  if (c.employeeId) {
    const [myTodayRows, lastSlipRows] = await Promise.all([
      db.select().from(attendances).where(and(eq(attendances.employeeId, c.employeeId), eq(attendances.date, today))).limit(1),
      db
        .select({ id: payrollLines.id, period: payrollLines.period, netPaise: payrollLines.netPaise })
        .from(payrollLines)
        .where(and(eq(payrollLines.employeeId, c.employeeId), eq(payrollLines.status, 'Locked')))
        .orderBy(desc(payrollLines.period))
        .limit(1),
    ]);
    const myToday = myTodayRows[0];
    const lastSlip = lastSlipRows[0];
    out.me = {
      attendance: myToday ? { ...withId(myToday), date: fromDbDate(myToday.date) } : null,
      lastPayslip: lastSlip ? { id: lastSlip.id, period: lastSlip.period, netPaise: lastSlip.netPaise } : null,
    };
  }

  res.json(out);
};

/** HR analytics: breakdowns, trends and funnel. Case data is never included.
 * GET /api/v1/analytics
 */
export const getAnalytics: RequestHandler = async (_req, res) => {
  const db = getDb();
  const today = todayIST();
  const s = await getSettings();
  const emps = await db
    .select({
      id: employees.id,
      dept: employees.dept,
      state: employees.state,
      doj: employees.doj,
      ctcPaise: employees.ctcPaise,
      gender: employees.gender,
      employmentType: employees.employmentType,
      status: employees.status,
    })
    .from(employees)
    .where(and(notInArray(employees.status, ['Exited', 'Inactive']), lte(employees.doj, today)));

  const revs = await revisionsByEmployee(emps.map((e) => e.id));
  const by = (k: (e: (typeof emps)[number]) => string) =>
    Object.entries(emps.reduce((m: Record<string, number>, e) => ((m[k(e)] = (m[k(e)] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
  const tenure = (e: (typeof emps)[number]) => {
    const y = diffDays(fromDbDate(e.doj), today) / 365.25;
    return y < 1 ? '< 1 year' : y < 3 ? '1–3 years' : y < 5 ? '3–5 years' : '5+ years';
  };
  const costByDept = Object.entries(
    emps.reduce((m: Record<string, number>, e) => ((m[e.dept] = (m[e.dept] || 0) + ctcAt(e.ctcPaise, revs.get(e.id) || [], today)), m), {}),
  );

  // Attendance trend: last 14 working days, present+half / employed headcount that day.
  const cal = await loadCalendar(addDays(today, -30), today, s.weekendDays);
  const days: string[] = [];
  for (let d = addDays(today, -1); days.length < 14 && d > addDays(today, -40); d = addDays(d, -1)) {
    if (isWorkingDay(cal, d)) days.unshift(d);
  }
  const att = days.length
    ? await db
        .select({ date: attendances.date, n: sql<number>`count(*)::int` })
        .from(attendances)
        .where(and(inArray(attendances.date, days), inArray(attendances.status, ['Present', 'Half-day'])))
        .groupBy(attendances.date)
    : [];
  const trend = days.map((d) => ({
    date: d,
    present: att.find((a) => fromDbDate(a.date) === d)?.n || 0,
    headcount: emps.filter((e) => fromDbDate(e.doj) <= d).length,
  }));

  const [funnel, runs] = await Promise.all([
    db.select({ stage: candidates.stage, n: sql<number>`count(*)::int` }).from(candidates).groupBy(candidates.stage),
    db.select().from(payrollRuns).where(eq(payrollRuns.status, 'Locked')).orderBy(desc(payrollRuns.period)).limit(6),
  ]);

  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(today.slice(0, 7), i - 5));
  const joinExit = await Promise.all(
    months.map(async (m) => {
      const mStart = `${m}-01`;
      const mEnd = monthEnd(m);
      const [j, ex] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(employees).where(and(gte(employees.doj, mStart), lte(employees.doj, mEnd))),
        db.select({ count: sql<number>`count(*)::int` }).from(employees).where(and(eq(employees.status, 'Exited'), gte(employees.lwd, mStart), lte(employees.lwd, mEnd))),
      ]);
      return { month: m, joiners: j[0]?.count ?? 0, exits: ex[0]?.count ?? 0 };
    }),
  );

  res.json({
    asOf: today,
    headcount: emps.length,
    byDept: by((e) => e.dept),
    byState: by((e) => e.state),
    byTenure: by(tenure),
    byGender: by((e) => e.gender || 'Not stated'),
    byEmploymentType: by((e) => e.employmentType || 'Full-Time'),
    probationCount: emps.filter((e) => e.status === 'On Probation').length,
    costByDept,
    attendanceTrend: trend,
    funnel: ['Applied', 'Screening', 'Interview', 'Offer', 'Hired', 'Rejected'].map((st) => ({
      stage: st,
      count: funnel.find((f) => f.stage === st)?.n || 0,
    })),
    payrollTrend: runs.reverse().map((r) => ({ period: r.period, gross: (r.totals as any)?.gross || 0, net: (r.totals as any)?.net || 0 })),
    joinExit,
    definitions: {
      headcount: 'Active + notice-period employees with joining date on or before today',
      attendanceTrend: 'Present or half-day records / employees joined by that date, last 14 working days',
      cost: 'Annual CTC effective today',
    },
  });
};

/** Manager & HR Team Reports + 7-day Team Schedule. Strictly scoped to direct reports for managers.
 * GET /api/v1/team/summary
 */
export const getTeamSummary: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const today = todayIST();
  const q = parse(z.object({ from: dateStr.optional(), to: dateStr.optional() }), req.query);
  const from = q.from || `${today.slice(0, 7)}-01`;
  const to = q.to || today;
  const teamIds = isHR(c)
    ? (await db.select({ id: employees.id }).from(employees).where(notInArray(employees.status, ['Exited', 'Inactive']))).map((e) => e.id)
    : await directReportIds(c);

  const members = teamIds.length
    ? await db
        .select({
          id: employees.id,
          code: employees.code,
          name: employees.name,
          dept: employees.dept,
          designation: employees.designation,
          status: employees.status,
        })
        .from(employees)
        .where(and(inArray(employees.id, teamIds), notInArray(employees.status, ['Exited', 'Inactive'])))
        .orderBy(asc(employees.name))
    : [];

  const ids = members.map((m) => m.id);
  const next7 = addDays(today, 7);

  const [attRows, corrPendingRows, leaveRows, taskRows, reportRows, upcomingLeaves, upcomingHolidays] = await Promise.all([
    ids.length
      ? db
          .select({ employeeId: attendances.employeeId, status: attendances.status })
          .from(attendances)
          .where(and(inArray(attendances.employeeId, ids), gte(attendances.date, from), lte(attendances.date, to)))
      : Promise.resolve([]),
    ids.length
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(attendanceCorrections)
          .where(and(inArray(attendanceCorrections.employeeId, ids), eq(attendanceCorrections.status, 'Pending')))
      : Promise.resolve([{ count: 0 }]),
    ids.length
      ? db
          .select({
            employeeId: leaves.employeeId,
            status: leaves.status,
            days: leaves.days,
            type: leaves.type,
            from: leaves.from,
            to: leaves.to,
          })
          .from(leaves)
          .where(and(inArray(leaves.employeeId, ids), lte(leaves.from, to), gte(leaves.to, from)))
      : Promise.resolve([]),
    ids.length
      ? db
          .select({ assignedTo: tasks.assignedTo, status: tasks.status, dueDate: tasks.dueDate })
          .from(tasks)
          .where(inArray(tasks.assignedTo, ids))
      : Promise.resolve([]),
    ids.length
      ? db
          .select({ employeeId: workReports.employeeId, kind: workReports.kind, status: workReports.status })
          .from(workReports)
          .where(and(inArray(workReports.employeeId, ids), gte(workReports.reportDate, from), lte(workReports.reportDate, to)))
      : Promise.resolve([]),
    ids.length
      ? db
          .select({
            id: leaves.id,
            type: leaves.type,
            from: leaves.from,
            to: leaves.to,
            empName: employees.name,
            empCode: employees.code,
          })
          .from(leaves)
          .leftJoin(employees, eq(leaves.employeeId, employees.id))
          .where(and(inArray(leaves.employeeId, ids), eq(leaves.status, 'Approved'), lte(leaves.from, next7), gte(leaves.to, today)))
      : Promise.resolve([]),
    db.select().from(holidays).where(and(gte(holidays.date, today), lte(holidays.date, next7))),
  ]);

  const corrPending = corrPendingRows[0]?.count ?? 0;

  const memberSummaries = members.map((m) => {
    const mAtt = attRows.filter((a) => a.employeeId === m.id);
    const mLeave = leaveRows.filter((l) => l.employeeId === m.id && l.status === 'Approved');
    const mTasks = taskRows.filter((t) => t.assignedTo === m.id);
    const mReports = reportRows.filter((r) => r.employeeId === m.id);
    return {
      id: m.id,
      code: m.code,
      name: m.name,
      dept: m.dept,
      designation: m.designation,
      status: m.status,
      presentDays: mAtt.filter((a) => a.status === 'Present').length,
      halfDays: mAtt.filter((a) => a.status === 'Half-day').length,
      leaveDays: mLeave.reduce((s, l) => s + (l.days || 0), 0),
      openTasks: mTasks.filter((t) => t.status !== 'Completed').length,
      completedTasks: mTasks.filter((t) => t.status === 'Completed').length,
      workReports: mReports.length,
    };
  });

  res.json({
    from,
    to,
    teamSize: members.length,
    attendance: {
      present: attRows.filter((a) => a.status === 'Present').length,
      halfDay: attRows.filter((a) => a.status === 'Half-day').length,
      correctionsPending: corrPending,
    },
    leave: {
      approved: leaveRows.filter((l) => l.status === 'Approved').length,
      pending: leaveRows.filter((l) => l.status === 'Pending').length,
      totalDays: leaveRows.filter((l) => l.status === 'Approved').reduce((s, l) => s + (l.days || 0), 0),
    },
    tasks: {
      open: taskRows.filter((t) => t.status === 'Open').length,
      inProgress: taskRows.filter((t) => t.status === 'In Progress').length,
      completed: taskRows.filter((t) => t.status === 'Completed').length,
      overdue: taskRows.filter((t) => t.status !== 'Completed' && fromDbDate(t.dueDate) < today).length,
    },
    workReports: {
      progressCount: reportRows.filter((r) => r.kind === 'progress').length,
      issueCount: reportRows.filter((r) => r.kind === 'issue').length,
      openBlockers: reportRows.filter((r) => r.kind === 'issue' && r.status !== 'Resolved').length,
    },
    schedule: {
      leaves: upcomingLeaves.map((l) => ({
        id: l.id,
        employeeName: l.empName,
        employeeCode: l.empCode,
        type: l.type,
        from: fromDbDate(l.from),
        to: fromDbDate(l.to),
      })),
      holidays: upcomingHolidays.map((h) => ({ ...withId(h), date: fromDbDate(h.date) })),
    },
    members: memberSummaries,
  });
};
