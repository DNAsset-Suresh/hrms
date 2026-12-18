import type { RequestHandler } from 'express';
import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { employees, storedFiles, tasks, workReportResponses, workReports } from '../db/schema/index.js';
import { ISSUE_CATEGORIES, WORK_REPORT_STATUSES } from '../db/schema/common.js';
import { escapeLike, fromDbDate, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { assertCanDecide, assertCanView, isSelf, visibleEmployeeIds } from '../services/access.js';
import { audit } from '../services/audit.js';
import { assertAttachable } from '../services/files.js';
import { notifyEmployeeReportUpdated, notifyHrWorkReport, notifyTaskCompleted } from '../services/notifications.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { objectId, pageQuery, parse, reqStr, str, z } from '../validators/common.js';

function serializeReport(
  r: typeof workReports.$inferSelect,
  emp?: { id: string; code: string; name: string; dept: string; designation: string } | null,
  file?: { id: string; filename: string; size: number; contentType?: string } | null,
  responses: (typeof workReportResponses.$inferSelect)[] = [],
) {
  return {
    ...withId(r),
    reportDate: fromDbDate(r.reportDate),
    employeeId: emp ? { id: emp.id, _id: emp.id, code: emp.code, name: emp.name, dept: emp.dept, designation: emp.designation } : r.employeeId,
    attachmentFileId: file?.id
      ? { id: file.id, _id: file.id, filename: file.filename, size: file.size, ...(file.contentType ? { contentType: file.contentType } : {}) }
      : null,
    responses: responses.map((resp) => withId(resp)),
  };
}

/**
 * List work progress reports.
 * Employees see only their own submissions; HR/managers see scoped submissions with filters.
 * GET /api/v1/work-reports
 */
export const getWorkReports: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const q = parse(
    pageQuery.extend({
      kind: z.enum(['all', 'progress', 'issue']).optional(),
      status: z.enum(['All', ...WORK_REPORT_STATUSES]).optional(),
      employeeId: objectId.optional(),
      q: str(80).optional(),
    }),
    req.query,
  );

  const scopeIds = await visibleEmployeeIds(c);
  if (scopeIds !== null && !scopeIds.length) {
    return res.json({
      items: [],
      summary: { total: 0, progressCount: 0, issueCount: 0, pendingCount: 0, inProgressCount: 0, resolvedCount: 0 },
      total: 0,
      page: q.page,
      limit: q.limit,
    });
  }

  const baseConds: SQL[] = [];
  if (scopeIds !== null) baseConds.push(inArray(workReports.employeeId, scopeIds));
  const filterConds: SQL[] = [...baseConds];

  if (c.role !== 'employee' && q.employeeId) {
    await assertCanView(c, q.employeeId);
    filterConds.push(eq(workReports.employeeId, q.employeeId));
  }
  if (q.kind && q.kind !== 'all') filterConds.push(eq(workReports.kind, q.kind));
  if (q.status && q.status !== 'All') filterConds.push(eq(workReports.status, q.status));

  if (c.role !== 'employee' && q.q) {
    const pattern = `%${escapeLike(q.q)}%`;
    const matchingEmps = await db
      .select({ id: employees.id })
      .from(employees)
      .where(or(ilike(employees.name, pattern), ilike(employees.code, pattern)));
    const empIds = matchingEmps.map((e) => e.id);
    const searchConds: SQL[] = [ilike(workReports.title, pattern), ilike(workReports.taskTitle, pattern), ilike(workReports.description, pattern)];
    if (empIds.length) searchConds.push(inArray(workReports.employeeId, empIds));
    filterConds.push(or(...searchConds)!);
  }

  const baseWhere = baseConds.length ? and(...baseConds) : undefined;
  const whereClause = filterConds.length ? and(...filterConds) : undefined;

  const [rows, totalRows, summaryRows] = await Promise.all([
    db
      .select({
        report: workReports,
        emp: { id: employees.id, code: employees.code, name: employees.name, dept: employees.dept, designation: employees.designation },
        file: { id: storedFiles.id, filename: storedFiles.filename, size: storedFiles.size },
      })
      .from(workReports)
      .leftJoin(employees, eq(workReports.employeeId, employees.id))
      .leftJoin(storedFiles, eq(workReports.attachmentFileId, storedFiles.id))
      .where(whereClause)
      .orderBy(desc(workReports.createdAt))
      .offset((q.page - 1) * q.limit)
      .limit(q.limit),
    db.select({ count: sql<number>`count(*)::int` }).from(workReports).where(whereClause),
    db
      .select({
        total: sql<number>`count(*)::int`,
        progressCount: sql<number>`count(*) filter (where ${workReports.kind} = 'progress')::int`,
        issueCount: sql<number>`count(*) filter (where ${workReports.kind} = 'issue')::int`,
        pendingCount: sql<number>`count(*) filter (where ${workReports.status} = 'Pending')::int`,
        inProgressCount: sql<number>`count(*) filter (where ${workReports.status} = 'In Progress')::int`,
        resolvedCount: sql<number>`count(*) filter (where ${workReports.status} = 'Resolved')::int`,
      })
      .from(workReports)
      .where(baseWhere),
  ]);

  const reportIds = rows.map((r) => r.report.id);
  const respRows = reportIds.length
    ? await db.select().from(workReportResponses).where(inArray(workReportResponses.reportId, reportIds)).orderBy(asc(workReportResponses.at))
    : [];
  const respMap = new Map<string, (typeof workReportResponses.$inferSelect)[]>();
  for (const r of respRows) {
    const list = respMap.get(r.reportId) || [];
    list.push(r);
    respMap.set(r.reportId, list);
  }

  const summary = summaryRows[0] || {
    total: 0,
    progressCount: 0,
    issueCount: 0,
    pendingCount: 0,
    inProgressCount: 0,
    resolvedCount: 0,
  };

  res.json({
    items: rows.map(({ report, emp, file }) => serializeReport(report, emp, file, respMap.get(report.id) || [])),
    summary,
    total: totalRows[0]?.count ?? 0,
    page: q.page,
    limit: q.limit,
  });
};

/**
 * View single work progress or issue report.
 * GET /api/v1/work-reports/:id
 */
export const getWorkReportById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [row] = await db
    .select({
      report: workReports,
      emp: { id: employees.id, code: employees.code, name: employees.name, dept: employees.dept, designation: employees.designation },
      file: { id: storedFiles.id, filename: storedFiles.filename, size: storedFiles.size, contentType: storedFiles.contentType },
    })
    .from(workReports)
    .leftJoin(employees, eq(workReports.employeeId, employees.id))
    .leftJoin(storedFiles, eq(workReports.attachmentFileId, storedFiles.id))
    .where(eq(workReports.id, id))
    .limit(1);
  if (!row) throw notFound('Work report');
  await assertCanView(c, row.emp?.id ?? row.report.employeeId);
  const responses = await db.select().from(workReportResponses).where(eq(workReportResponses.reportId, id)).orderBy(asc(workReportResponses.at));
  res.json(serializeReport(row.report, row.emp, row.file, responses));
};

/**
 * Employee submits daily work progress update (optionally updating assigned task status) and notifies HR.
 * POST /api/v1/work-reports/progress
 */
export const postWorkProgress: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
  const b = parse(
    z.object({
      taskId: z.union([z.literal(''), objectId]).optional(),
      taskTitle: str(200).optional().default(''),
      description: reqStr(4000),
      completionPct: z.coerce.number().finite().min(0, 'Must be 0–100%.').max(100, 'Must be 0–100%.'),
      taskStatus: z.enum(['', 'Open', 'In Progress', 'Completed']).optional().default(''),
      remarks: str(1000).optional().default(''),
    }),
    req.body,
  );

  const [emp] = await db
    .select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept, designation: employees.designation, status: employees.status })
    .from(employees)
    .where(eq(employees.id, c.employeeId))
    .limit(1);
  if (!emp || emp.status === 'Exited') throw forbidden();

  let resolvedTaskId: string | null = null;
  let resolvedTaskTitle = b.taskTitle.trim();

  if (b.taskId) {
    const [task] = await db.select().from(tasks).where(eq(tasks.id, b.taskId)).limit(1);
    if (!task) throw badRequest('Selected task was not found.');
    if (!isSelf(c, task.assignedTo)) throw forbidden('You can only log progress against tasks assigned to you.');
    resolvedTaskId = task.id;
    resolvedTaskTitle = resolvedTaskTitle || task.title;

    if (b.taskStatus && b.taskStatus !== task.status) {
      const prevStatus = task.status;
      const now = new Date();
      await db
        .update(tasks)
        .set({ status: b.taskStatus, completedAt: b.taskStatus === 'Completed' ? now : null, updatedAt: now })
        .where(eq(tasks.id, task.id));
      if (b.taskStatus === 'Completed' && prevStatus !== 'Completed' && task.assignedByEmployeeId && !isSelf(c, task.assignedByEmployeeId)) {
        await notifyTaskCompleted({
          id: task.id,
          title: task.title,
          assignedToName: emp.name,
          assignedByEmployeeId: task.assignedByEmployeeId,
        });
      }
    }
  }

  const [report] = await db
    .insert(workReports)
    .values({
      kind: 'progress',
      employeeId: emp.id,
      taskId: resolvedTaskId,
      taskTitle: resolvedTaskTitle,
      reportDate: todayIST(),
      completionPct: Math.round(b.completionPct),
      description: b.description,
      remarks: b.remarks || '',
      status: 'Pending',
    })
    .returning();

  await notifyHrWorkReport({
    reportId: report.id,
    kind: 'progress',
    employeeId: emp.id,
    employeeName: emp.name,
    employeeCode: emp.code,
    taskTitle: resolvedTaskTitle,
    completionPct: report.completionPct,
    description: b.description,
    submittedAt: report.createdAt || new Date(),
  });

  await audit(req, 'Work progress submitted', 'WorkReport', report.id, {
    taskTitle: resolvedTaskTitle,
    completionPct: report.completionPct,
  });

  res.status(201).json(serializeReport(report, emp, null, []));
};

/**
 * Employee reports a work issue, blocker, additional resource/material requirement, or support request.
 * POST /api/v1/work-reports/issues
 */
export const postWorkIssue: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
  const b = parse(
    z.object({
      issueCategory: z.enum(ISSUE_CATEGORIES),
      title: reqStr(200),
      taskId: z.union([z.literal(''), objectId]).optional(),
      taskTitle: str(200).optional().default(''),
      description: reqStr(4000),
      attachmentFileId: z.union([z.literal(''), objectId]).optional(),
    }),
    req.body,
  );

  const [emp] = await db
    .select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept, designation: employees.designation, status: employees.status })
    .from(employees)
    .where(eq(employees.id, c.employeeId))
    .limit(1);
  if (!emp || emp.status === 'Exited') throw forbidden();

  let resolvedTaskId: string | null = null;
  let resolvedTaskTitle = b.taskTitle.trim();
  if (b.taskId) {
    const [task] = await db.select().from(tasks).where(eq(tasks.id, b.taskId)).limit(1);
    if (!task) throw badRequest('Selected task was not found.');
    if (!isSelf(c, task.assignedTo)) throw forbidden('You can only link issues to tasks assigned to you.');
    resolvedTaskId = task.id;
    resolvedTaskTitle = resolvedTaskTitle || task.title;
  }

  const att = b.attachmentFileId ? await assertAttachable(b.attachmentFileId, c.userId, 'work_report') : undefined;

  const [report] = await db
    .insert(workReports)
    .values({
      kind: 'issue',
      employeeId: emp.id,
      taskId: resolvedTaskId,
      taskTitle: resolvedTaskTitle,
      reportDate: todayIST(),
      issueCategory: b.issueCategory,
      title: b.title,
      description: b.description,
      attachmentFileId: att ?? null,
      status: 'Pending',
    })
    .returning();

  await notifyHrWorkReport({
    reportId: report.id,
    kind: 'issue',
    employeeId: emp.id,
    employeeName: emp.name,
    employeeCode: emp.code,
    taskTitle: resolvedTaskTitle,
    title: b.title,
    issueCategory: b.issueCategory,
    description: b.description,
    submittedAt: report.createdAt || new Date(),
  });

  await audit(req, 'Work issue reported', 'WorkReport', report.id, {
    issueCategory: b.issueCategory,
    title: b.title,
  });

  const file = att
    ? (await db.select({ id: storedFiles.id, filename: storedFiles.filename, size: storedFiles.size }).from(storedFiles).where(eq(storedFiles.id, att)).limit(1))[0] ?? null
    : null;
  res.status(201).json(serializeReport(report, emp, file, []));
};

/**
 * HR reviews a work progress or issue report, adds response comments, and updates status.
 * POST /api/v1/work-reports/:id/respond
 */
export const postWorkReportRespond: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      status: z.enum(WORK_REPORT_STATUSES).optional(),
      comment: str(2000).optional().default(''),
    }),
    req.body,
  );

  if (!b.status && !b.comment.trim()) {
    throw badRequest('Provide a status update or comment.');
  }

  const [report] = await db.select().from(workReports).where(eq(workReports.id, id)).limit(1);
  if (!report) throw notFound('Work report');
  await assertCanDecide(c, report.employeeId);

  const now = new Date();
  if (b.comment.trim()) {
    await db.insert(workReportResponses).values({
      reportId: report.id,
      byUserId: c.userId,
      byName: c.displayName,
      byRole: c.role,
      text: b.comment.trim(),
      at: now,
    });
  }
  const [updated] = await db
    .update(workReports)
    .set({
      ...(b.status ? { status: b.status } : {}),
      reviewedBy: c.userId,
      reviewedAt: now,
      updatedAt: now,
    })
    .where(eq(workReports.id, report.id))
    .returning();

  const responses = await db
    .select()
    .from(workReportResponses)
    .where(eq(workReportResponses.reportId, report.id))
    .orderBy(asc(workReportResponses.at));

  if (!isSelf(c, report.employeeId)) {
    await notifyEmployeeReportUpdated({
      reportId: report.id,
      employeeId: report.employeeId,
      kind: report.kind as 'progress' | 'issue',
      status: updated.status,
      reviewerName: c.displayName,
      comment: b.comment.trim(),
      responseCount: responses.length,
    });
  }

  await audit(req, 'Work report reviewed by HR', 'WorkReport', report.id, {
    status: updated.status,
    hasComment: Boolean(b.comment.trim()),
  });

  const [empRow, fileRow] = await Promise.all([
    db
      .select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept, designation: employees.designation })
      .from(employees)
      .where(eq(employees.id, updated.employeeId))
      .limit(1)
      .then((r) => r[0] ?? null),
    updated.attachmentFileId
      ? db
          .select({ id: storedFiles.id, filename: storedFiles.filename, size: storedFiles.size, contentType: storedFiles.contentType })
          .from(storedFiles)
          .where(eq(storedFiles.id, updated.attachmentFileId))
          .limit(1)
          .then((r) => r[0] ?? null)
      : Promise.resolve(null),
  ]);

  res.json(serializeReport(updated, empRow, fileRow, responses));
};
