import type { Types } from 'mongoose';
import { Employee, EmployeeDocument, Exit, Notification, Onboarding, Task } from '../models/index.js';
import type { NotificationType } from '../models/notification.js';
import { emitNotificationToEmployee } from './socket.js';
import { addDays, todayIST } from '../utils/dates.js';

export type CreateNotificationInput = {
  recipientEmployeeId: Types.ObjectId | string;
  type: NotificationType;
  title: string;
  message: string;
  relatedEntity?: string;
  relatedId?: string;
  actionUrl?: string;
  metadata?: Record<string, unknown>;
  dedupeKey?: string;
};

/**
 * Persists a single notification. Duplicate events carrying the same
 * recipientEmployeeId + dedupeKey are safely ignored (E11000).
 */
export async function createNotification(input: CreateNotificationInput) {
  try {
    const doc = await Notification.create({
      recipientEmployeeId: input.recipientEmployeeId,
      type: input.type,
      title: input.title,
      message: input.message,
      relatedEntity: input.relatedEntity || '',
      relatedId: input.relatedId || '',
      actionUrl: input.actionUrl || '',
      metadata: input.metadata || {},
      ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
    });
    const obj = doc.toObject();
    const unreadCount = await Notification.countDocuments({ recipientEmployeeId: input.recipientEmployeeId, read: false });
    emitNotificationToEmployee(String(input.recipientEmployeeId), obj, unreadCount);
    return obj;
  } catch (e: any) {
    if (e?.code === 11000 && input.dedupeKey) {
      return null;
    }
    throw e;
  }
}

export async function notifyTaskAssigned(task: {
  _id: Types.ObjectId | string;
  title: string;
  assignedTo: Types.ObjectId | string;
  assignedByName: string;
  assignedByRole: 'hr' | 'manager';
  assignedDate: string;
  dueDate: string;
}) {
  const roleLabel = task.assignedByRole === 'hr' ? 'HR' : 'Manager';
  const taskId = String(task._id);
  return createNotification({
    recipientEmployeeId: task.assignedTo,
    type: 'task_assigned',
    title: 'New Task Assigned',
    message: `"${task.title}" assigned by ${task.assignedByName} (${roleLabel}) · Assigned ${task.assignedDate} · Deadline ${task.dueDate}.`,
    relatedEntity: 'Task',
    relatedId: taskId,
    actionUrl: `/tasks/${taskId}`,
    metadata: {
      taskTitle: task.title,
      assignerName: task.assignedByName,
      assignerRole: roleLabel,
      assignedDate: task.assignedDate,
      dueDate: task.dueDate,
    },
    dedupeKey: `task_assigned:${taskId}`,
  });
}

export async function notifyTaskCompleted(task: {
  _id: Types.ObjectId | string;
  title: string;
  assignedToName: string;
  assignedByEmployeeId?: Types.ObjectId | string | null;
}) {
  if (!task.assignedByEmployeeId) return null;
  const taskId = String(task._id);
  return createNotification({
    recipientEmployeeId: task.assignedByEmployeeId,
    type: 'task_completed',
    title: 'Task Completed',
    message: `${task.assignedToName} completed "${task.title}".`,
    relatedEntity: 'Task',
    relatedId: taskId,
    actionUrl: `/tasks/${taskId}`,
    metadata: {
      taskTitle: task.title,
      completedBy: task.assignedToName,
    },
    dedupeKey: `task_completed:${taskId}`,
  });
}

export async function notifyOnboardingTaskAssigned(params: {
  onboardingId: Types.ObjectId | string;
  taskId: Types.ObjectId | string;
  employeeId: Types.ObjectId | string;
  taskTitle: string;
  dueDate?: string;
  assignerName: string;
}) {
  return createNotification({
    recipientEmployeeId: params.employeeId,
    type: 'onboarding_task',
    title: 'New Onboarding Task Assigned',
    message: `"${params.taskTitle}" assigned by ${params.assignerName} (HR)${params.dueDate ? ` · Due ${params.dueDate}` : ''}.`,
    relatedEntity: 'Onboarding',
    relatedId: String(params.onboardingId),
    actionUrl: '/onboarding',
    metadata: {
      taskTitle: params.taskTitle,
      assignerName: params.assignerName,
      assignerRole: 'HR',
      dueDate: params.dueDate || '',
    },
    dedupeKey: `onboarding_task:${String(params.onboardingId)}:${String(params.taskId)}`,
  });
}

export async function notifyLeaveDecision(params: {
  leaveId: Types.ObjectId | string;
  employeeId: Types.ObjectId | string;
  leaveType: string;
  from: string;
  to: string;
  approved: boolean;
  reason?: string;
  reviewerName: string;
  reviewerRole: string;
}) {
  const statusText = params.approved ? 'Approved' : 'Rejected';
  const range = params.from === params.to ? params.from : `${params.from} to ${params.to}`;
  const roleLabel = params.reviewerRole === 'hr' ? 'HR' : 'Manager';
  return createNotification({
    recipientEmployeeId: params.employeeId,
    type: 'leave_decision',
    title: `Leave Request ${statusText}`,
    message: `Your ${params.leaveType} leave (${range}) was ${statusText.toLowerCase()} by ${params.reviewerName} (${roleLabel})${params.reason ? `: ${params.reason}` : '.'}`,
    relatedEntity: 'Leave',
    relatedId: String(params.leaveId),
    actionUrl: '/leave',
    metadata: {
      leaveType: params.leaveType,
      from: params.from,
      to: params.to,
      status: statusText,
    },
    dedupeKey: `leave_decision:${String(params.leaveId)}:${statusText}`,
  });
}

export async function broadcastHrAnnouncement(params: {
  kind: 'announcement' | 'hr_update';
  title: string;
  message: string;
  senderName: string;
  senderUserId: string;
}) {
  const emps = await Employee.find({ status: { $ne: 'Exited' } }, { _id: 1 }).lean();
  const batchId = `${Date.now()}_${params.senderUserId}`;
  const docs = emps.map((e) => ({
    recipientEmployeeId: e._id,
    type: params.kind,
    title: params.title,
    message: params.message,
    relatedEntity: 'Announcement',
    relatedId: batchId,
    actionUrl: '/notifications',
    metadata: { senderName: params.senderName, senderRole: 'HR' },
    dedupeKey: `${params.kind}:${batchId}:${String(e._id)}`,
  }));
  if (!docs.length) return { sentCount: 0 };
  await Notification.insertMany(docs, { ordered: false }).catch(() => undefined);
  return { sentCount: docs.length };
}

/**
 * Idempotently creates deadline reminder notifications for tasks due today or tomorrow
 * (or already overdue) for the given employee. Never duplicates for the same task & date.
 */
export async function syncTaskDeadlineReminders(employeeId: Types.ObjectId | string) {
  const today = todayIST();
  const tomorrow = addDays(today, 1);

  const [tasks, ob] = await Promise.all([
    Task.find({
      assignedTo: employeeId,
      status: { $ne: 'Completed' },
      dueDate: { $lte: tomorrow },
    }).lean(),
    Onboarding.findOne({ employeeId }, { tasks: 1 }).lean(),
  ]);

  for (const t of tasks) {
    const overdue = t.dueDate < today;
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'task_reminder',
      title: overdue ? 'Task Deadline Overdue' : 'Task Deadline Reminder',
      message: `"${t.title}" is ${overdue ? `overdue (deadline ${t.dueDate})` : t.dueDate === today ? 'due today' : `due tomorrow (${t.dueDate})`}.`,
      relatedEntity: 'Task',
      relatedId: String(t._id),
      actionUrl: `/tasks/${String(t._id)}`,
      metadata: { taskTitle: t.title, dueDate: t.dueDate },
      dedupeKey: `task_reminder:${String(t._id)}:${today}`,
    });
  }

  if (ob?.tasks?.length) {
    for (const ot of ob.tasks as any[]) {
      if (!ot.doneAt && ot.owner === 'Employee' && ot.dueDate && ot.dueDate <= tomorrow) {
        const overdue = ot.dueDate < today;
        await createNotification({
          recipientEmployeeId: employeeId,
          type: 'task_reminder',
          title: overdue ? 'Onboarding Task Overdue' : 'Onboarding Task Reminder',
          message: `"${ot.title}" is ${overdue ? `overdue (due ${ot.dueDate})` : ot.dueDate === today ? 'due today' : `due tomorrow (${ot.dueDate})`}.`,
          relatedEntity: 'Onboarding',
          relatedId: String(ob._id),
          actionUrl: '/onboarding',
          metadata: { taskTitle: ot.title, dueDate: ot.dueDate },
          dedupeKey: `onboarding_reminder:${String(ob._id)}:${String(ot._id)}:${today}`,
        });
      }
    }
  }
}

export async function notifyHrWorkReport(params: {
  reportId: Types.ObjectId | string;
  kind: 'progress' | 'issue';
  employeeId: Types.ObjectId | string;
  employeeName: string;
  employeeCode: string;
  taskTitle?: string;
  title?: string;
  issueCategory?: string;
  completionPct?: number | null;
  description: string;
  submittedAt: Date;
}) {
  const hrs = await Employee.find({ role: 'hr', status: { $ne: 'Exited' } }, { _id: 1 }).lean();
  const recipients = hrs.filter((h) => String(h._id) !== String(params.employeeId));
  if (!recipients.length) return { sentCount: 0 };

  const reportId = String(params.reportId);
  const shortDesc =
    params.description.length > 120 ? `${params.description.slice(0, 117)}...` : params.description;

  const isProgress = params.kind === 'progress';
  const type: NotificationType = isProgress ? 'work_progress' : 'work_issue';
  const title = isProgress
    ? 'Work Progress Update'
    : `${params.issueCategory || 'Issue Report'}${params.title ? `: ${params.title}` : ''}`.slice(0, 150);

  const message = isProgress
    ? `${params.employeeName} (${params.employeeCode}) submitted work progress${params.taskTitle ? ` for "${params.taskTitle}"` : ''}${typeof params.completionPct === 'number' ? ` (${params.completionPct}%)` : ''}: ${shortDesc}`
    : `${params.employeeName} (${params.employeeCode}) reported ${params.issueCategory || 'an issue'}${params.taskTitle ? ` on "${params.taskTitle}"` : ''}: ${shortDesc}`;

  for (const hrEmp of recipients) {
    await createNotification({
      recipientEmployeeId: hrEmp._id,
      type,
      title,
      message,
      relatedEntity: 'WorkReport',
      relatedId: reportId,
      actionUrl: `/work-reports/${reportId}`,
      metadata: {
        employeeName: params.employeeName,
        employeeCode: params.employeeCode,
        reportKind: params.kind,
        issueCategory: params.issueCategory || '',
        taskTitle: params.taskTitle || '',
        completionPct: params.completionPct ?? null,
        submittedAt: params.submittedAt.toISOString(),
      },
      dedupeKey: `work_report:${reportId}`,
    });
  }
  return { sentCount: recipients.length };
}

export async function notifyEmployeeReportUpdated(params: {
  reportId: Types.ObjectId | string;
  employeeId: Types.ObjectId | string;
  kind: 'progress' | 'issue';
  status: string;
  reviewerName: string;
  comment?: string;
  responseCount: number;
}) {
  const reportId = String(params.reportId);
  const label = params.kind === 'progress' ? 'work progress update' : 'issue report';
  return createNotification({
    recipientEmployeeId: params.employeeId,
    type: 'hr_update',
    title: `HR Updated Your ${params.kind === 'progress' ? 'Progress Update' : 'Issue Report'}`,
    message: `${params.reviewerName} (HR) marked your ${label} as ${params.status}${params.comment ? `: "${params.comment.slice(0, 120)}"` : '.'}`,
    relatedEntity: 'WorkReport',
    relatedId: reportId,
    actionUrl: `/work-reports/${reportId}`,
    metadata: {
      status: params.status,
      reviewerName: params.reviewerName,
    },
    dedupeKey: `work_report_update:${reportId}:${params.status}:${params.responseCount}`,
  });
}

/**
 * Generates deduplicated HR lifecycle reminders:
 * - Document expiry within 30 days (for employee & HR)
 * - Probation review within 15 days (for HR)
 */
export async function syncHrLifecycleReminders(employeeId: Types.ObjectId | string, isHrRole: boolean) {
  const today = todayIST();
  const in30 = addDays(today, 30);
  const in15 = addDays(today, 15);

  const ownExpiring = await EmployeeDocument.find({
    employeeId,
    expiryDate: { $gte: today, $lte: in30 },
  })
    .select('title expiryDate')
    .lean();

  for (const doc of ownExpiring) {
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'hr_update',
      title: 'Document Expiring Soon',
      message: `Your document "${doc.title}" expires on ${doc.expiryDate}. Please upload a renewed copy.`,
      relatedEntity: 'EmployeeDocument',
      relatedId: String(doc._id),
      actionUrl: `/employees/profiles/${String(employeeId)}`,
      dedupeKey: `doc_expiry_self:${String(doc._id)}:${doc.expiryDate}`,
    });
  }

  if (!isHrRole) return;

  const [allExpiring, probations] = await Promise.all([
    EmployeeDocument.find({ expiryDate: { $gte: today, $lte: in30 } })
      .populate('employeeId', 'code name')
      .select('employeeId title expiryDate')
      .lean(),
    Employee.find({
      status: { $in: ['Active', 'On Probation'] },
      probationEndDate: { $gte: today, $lte: in15 },
      confirmationDate: { $in: ['', null] },
    })
      .select('code name probationEndDate')
      .lean(),
  ]);

  for (const doc of allExpiring as any[]) {
    const empName = doc.employeeId?.name || 'Employee';
    const empId = doc.employeeId?._id ? String(doc.employeeId._id) : '';
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'hr_update',
      title: 'Employee Document Expiring',
      message: `${empName}'s document "${doc.title}" expires on ${doc.expiryDate}.`,
      relatedEntity: 'EmployeeDocument',
      relatedId: String(doc._id),
      actionUrl: empId ? `/employees/profiles/${empId}` : '/employees/profiles',
      dedupeKey: `doc_expiry_hr:${String(doc._id)}:${String(employeeId)}:${doc.expiryDate}`,
    });
  }

  for (const emp of probations as any[]) {
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'hr_update',
      title: 'Probation Review Due',
      message: `${emp.name} (${emp.code}) probation ends on ${emp.probationEndDate}.`,
      relatedEntity: 'Employee',
      relatedId: String(emp._id),
      actionUrl: `/employees/profiles/${String(emp._id)}`,
      dedupeKey: `probation_hr:${String(emp._id)}:${String(employeeId)}:${emp.probationEndDate}`,
    });
  }
}

export async function notifyPolicyPublished(params: {
  policyId: Types.ObjectId | string;
  title: string;
  version: string;
  senderUserId: Types.ObjectId | string;
}) {
  const emps = await Employee.find({ status: { $nin: ['Exited', 'Inactive'] } }, { _id: 1 }).lean();
  const pid = String(params.policyId);
  for (const emp of emps) {
    await createNotification({
      recipientEmployeeId: emp._id,
      type: 'hr_update',
      title: 'HR Policy Acknowledgement Required',
      message: `Please review and acknowledge "${params.title}" (v${params.version}) in My Workspace.`,
      relatedEntity: 'HrPolicy',
      relatedId: pid,
      actionUrl: '/me',
      dedupeKey: `policy:${pid}:v${params.version}`,
    });
  }
  return { sentCount: emps.length };
}

export async function syncExitLwdReminders(employeeId: Types.ObjectId | string, isHr: boolean) {
  if (!isHr) return;
  const today = todayIST();
  const soon = addDays(today, 3);
  const exits = await Exit.find(
    {
      status: 'Approved',
      processStatus: { $ne: 'Cancelled' },
      lwd: { $gte: today, $lte: soon },
    },
    { code: 1, employeeId: 1, lwd: 1, actualLwd: 1 },
  )
    .populate('employeeId', 'name code')
    .limit(30)
    .lean();

  for (const x of exits as any[]) {
    const lwd = x.actualLwd || x.lwd;
    if (!lwd) continue;
    const empName = x.employeeId?.name ? `${x.employeeId.name} (${x.employeeId.code})` : 'Employee';
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'exit_update',
      title: 'Approaching Last Working Day',
      message: `${empName} (${x.code}) has last working day on ${lwd}. Ensure clearance and settlement are ready.`,
      relatedEntity: 'Exit',
      relatedId: String(x._id),
      actionUrl: '/offboarding',
      dedupeKey: `exit_lwd_hr:${String(x._id)}:${String(employeeId)}:${lwd}`,
    });
  }
}
