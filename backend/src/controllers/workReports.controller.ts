import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { Employee, Task, WorkReport } from '../models/index.js';
import { ISSUE_CATEGORIES, WORK_REPORT_STATUSES } from '../models/workReport.js';
import { assertCanDecide, assertCanView, isSelf, scopeFilter } from '../services/access.js';
import { audit } from '../services/audit.js';
import { assertAttachable } from '../services/files.js';
import { notifyEmployeeReportUpdated, notifyHrWorkReport, notifyTaskCompleted } from '../services/notifications.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { objectId, pageQuery, parse, reqStr, str, z } from '../validators/common.js';

function serializeReport(r: any) {
  return {
    ...r,
    id: String(r._id),
  };
}

/**
 * List work progress reports.
 * Employees see only their own submissions; HR sees all submissions with filters.
 * GET /api/v1/work-reports
 */
export const getWorkReports: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(
    pageQuery.extend({
      kind: z.enum(['all', 'progress', 'issue']).optional(),
      status: z.enum(['All', ...WORK_REPORT_STATUSES]).optional(),
      employeeId: objectId.optional(),
      q: str(80).optional(),
    }),
    req.query,
  );

  const baseScope = await scopeFilter(c);
  const filter: any = { ...baseScope };
  if (c.role !== 'employee' && q.employeeId) {
    await assertCanView(c, q.employeeId);
    filter.employeeId = q.employeeId;
  }
  if (q.kind && q.kind !== 'all') filter.kind = q.kind;
  if (q.status && q.status !== 'All') filter.status = q.status;

  if (c.role !== 'employee' && q.q) {
    const rx = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const emps = await Employee.find({ $or: [{ name: rx }, { code: rx }] }, { _id: 1 }).lean();
    filter.$or = [
      { title: rx },
      { taskTitle: rx },
      { description: rx },
      { employeeId: { $in: emps.map((e) => e._id) } },
    ];
  }

  const [items, total, summaryAgg] = await Promise.all([
    WorkReport.find(filter)
      .sort({ createdAt: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .populate('employeeId', 'code name dept designation')
      .populate('attachmentFileId', 'filename size')
      .lean(),
    WorkReport.countDocuments(filter),
    WorkReport.aggregate([
      { $match: baseScope },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          progressCount: { $sum: { $cond: [{ $eq: ['$kind', 'progress'] }, 1, 0] } },
          issueCount: { $sum: { $cond: [{ $eq: ['$kind', 'issue'] }, 1, 0] } },
          pendingCount: { $sum: { $cond: [{ $eq: ['$status', 'Pending'] }, 1, 0] } },
          inProgressCount: { $sum: { $cond: [{ $eq: ['$status', 'In Progress'] }, 1, 0] } },
          resolvedCount: { $sum: { $cond: [{ $eq: ['$status', 'Resolved'] }, 1, 0] } },
        },
      },
    ]),
  ]);

  const summary = summaryAgg[0] || {
    total: 0,
    progressCount: 0,
    issueCount: 0,
    pendingCount: 0,
    inProgressCount: 0,
    resolvedCount: 0,
  };

  res.json({
    items: items.map(serializeReport),
    summary,
    total,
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
  const id = parse(objectId, req.params.id);
  const r = await WorkReport.findById(id)
    .populate('employeeId', 'code name dept designation')
    .populate('attachmentFileId', 'filename size contentType')
    .lean();
  if (!r) throw notFound('Work report');
  const empId = (r.employeeId as any)?._id ?? r.employeeId;
  await assertCanView(c, empId);
  res.json(serializeReport(r));
};

/**
 * Employee submits daily work progress update (optionally updating assigned task status) and notifies HR.
 * POST /api/v1/work-reports/progress
 */
export const postWorkProgress: RequestHandler = async (req, res) => {
  const c = ctx(req);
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

  const emp = await Employee.findById(c.employeeId, { code: 1, name: 1, status: 1 }).lean();
  if (!emp || emp.status === 'Exited') throw forbidden();

  let resolvedTaskId: any = null;
  let resolvedTaskTitle = b.taskTitle.trim();

  if (b.taskId) {
    const task = await Task.findById(b.taskId);
    if (!task) throw badRequest('Selected task was not found.');
    if (!isSelf(c, task.assignedTo)) throw forbidden('You can only log progress against tasks assigned to you.');
    resolvedTaskId = task._id;
    resolvedTaskTitle = resolvedTaskTitle || task.title;

    if (b.taskStatus && b.taskStatus !== task.status) {
      const prevStatus = task.status;
      task.status = b.taskStatus;
      task.completedAt = b.taskStatus === 'Completed' ? new Date() : (null as any);
      await task.save();
      if (
        b.taskStatus === 'Completed' &&
        prevStatus !== 'Completed' &&
        task.assignedByEmployeeId &&
        !isSelf(c, task.assignedByEmployeeId)
      ) {
        await notifyTaskCompleted({
          _id: task._id,
          title: task.title,
          assignedToName: emp.name,
          assignedByEmployeeId: task.assignedByEmployeeId,
        });
      }
    }
  }

  const report = await WorkReport.create({
    kind: 'progress',
    employeeId: emp._id,
    taskId: resolvedTaskId,
    taskTitle: resolvedTaskTitle,
    reportDate: todayIST(),
    completionPct: Math.round(b.completionPct),
    description: b.description,
    remarks: b.remarks || '',
    status: 'Pending',
  });

  await notifyHrWorkReport({
    reportId: report._id,
    kind: 'progress',
    employeeId: emp._id,
    employeeName: emp.name,
    employeeCode: emp.code,
    taskTitle: resolvedTaskTitle,
    completionPct: report.completionPct,
    description: b.description,
    submittedAt: (report as any).createdAt || new Date(),
  });

  await audit(req, 'Work progress submitted', 'WorkReport', report._id, {
    taskTitle: resolvedTaskTitle,
    completionPct: report.completionPct,
  });

  const populated = await WorkReport.findById(report._id)
    .populate('employeeId', 'code name dept designation')
    .lean();
  res.status(201).json(serializeReport(populated));
};

/**
 * Employee reports a work issue, blocker, additional resource/material requirement, or support request.
 * POST /api/v1/work-reports/issues
 */
export const postWorkIssue: RequestHandler = async (req, res) => {
  const c = ctx(req);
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

  const emp = await Employee.findById(c.employeeId, { code: 1, name: 1, status: 1 }).lean();
  if (!emp || emp.status === 'Exited') throw forbidden();

  let resolvedTaskId: any = null;
  let resolvedTaskTitle = b.taskTitle.trim();
  if (b.taskId) {
    const task = await Task.findById(b.taskId).lean();
    if (!task) throw badRequest('Selected task was not found.');
    if (!isSelf(c, task.assignedTo)) throw forbidden('You can only link issues to tasks assigned to you.');
    resolvedTaskId = task._id;
    resolvedTaskTitle = resolvedTaskTitle || task.title;
  }

  const att = b.attachmentFileId ? await assertAttachable(b.attachmentFileId, c.userId, 'work_report') : undefined;

  const report = await WorkReport.create({
    kind: 'issue',
    employeeId: emp._id,
    taskId: resolvedTaskId,
    taskTitle: resolvedTaskTitle,
    reportDate: todayIST(),
    issueCategory: b.issueCategory,
    title: b.title,
    description: b.description,
    attachmentFileId: att || null,
    status: 'Pending',
  });

  await notifyHrWorkReport({
    reportId: report._id,
    kind: 'issue',
    employeeId: emp._id,
    employeeName: emp.name,
    employeeCode: emp.code,
    taskTitle: resolvedTaskTitle,
    title: b.title,
    issueCategory: b.issueCategory,
    description: b.description,
    submittedAt: (report as any).createdAt || new Date(),
  });

  await audit(req, 'Work issue reported', 'WorkReport', report._id, {
    issueCategory: b.issueCategory,
    title: b.title,
  });

  const populated = await WorkReport.findById(report._id)
    .populate('employeeId', 'code name dept designation')
    .populate('attachmentFileId', 'filename size')
    .lean();
  res.status(201).json(serializeReport(populated));
};

/**
 * HR reviews a work progress or issue report, adds response comments, and updates status.
 * POST /api/v1/work-reports/:id/respond
 */
export const postWorkReportRespond: RequestHandler = async (req, res) => {
  const c = ctx(req);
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

  const report = await WorkReport.findById(id);
  if (!report) throw notFound('Work report');
  await assertCanDecide(c, report.employeeId);

  if (b.comment.trim()) {
    report.responses.push({
      byUserId: c.userId,
      byName: c.displayName,
      byRole: c.role,
      text: b.comment.trim(),
      at: new Date(),
    } as any);
  }
  if (b.status) {
    report.status = b.status;
  }
  report.reviewedBy = c.userId;
  report.reviewedAt = new Date();
  await report.save();

  if (!isSelf(c, report.employeeId)) {
    await notifyEmployeeReportUpdated({
      reportId: report._id,
      employeeId: report.employeeId,
      kind: report.kind as 'progress' | 'issue',
      status: report.status,
      reviewerName: c.displayName,
      comment: b.comment.trim(),
      responseCount: report.responses.length,
    });
  }

  await audit(req, 'Work report reviewed by HR', 'WorkReport', report._id, {
    status: report.status,
    hasComment: Boolean(b.comment.trim()),
  });

  const populated = await WorkReport.findById(report._id)
    .populate('employeeId', 'code name dept designation')
    .populate('attachmentFileId', 'filename size contentType')
    .lean();
  res.json(serializeReport(populated));
};
