import { and, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { employeeDocuments, employees, exits, notifications, onboardings, onboardingTasks, tasks } from '../db/schema/index.js';
import type { NotificationType } from '../db/schema/common.js';
import { fromDbDate, isPgErrorCode, withId } from '../db/serialize.js';
import { addDays, todayIST } from '../utils/dates.js';
import { emitNotificationToEmployee } from './socket.js';

export type CreateNotificationInput = {
  recipientEmployeeId: string;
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
 * recipientEmployeeId + dedupeKey are safely ignored.
 */
export async function createNotification(input: CreateNotificationInput) {
  const db = getDb();
  try {
    const inserted = await db
      .insert(notifications)
      .values({
        recipientEmployeeId: input.recipientEmployeeId,
        type: input.type,
        title: input.title,
        message: input.message,
        relatedEntity: input.relatedEntity || '',
        relatedId: input.relatedId || '',
        actionUrl: input.actionUrl || '',
        metadata: input.metadata || {},
        dedupeKey: input.dedupeKey || null,
      })
      .onConflictDoNothing()
      .returning();

    const doc = inserted[0];
    if (!doc) return null;

    const [{ count: unreadCount }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.recipientEmployeeId, input.recipientEmployeeId), eq(notifications.read, false)));

    const obj = withId(doc);
    emitNotificationToEmployee(String(input.recipientEmployeeId), obj, unreadCount);
    return obj;
  } catch (e: any) {
    if (isPgErrorCode(e, '23505') && input.dedupeKey) {
      return null;
    }
    throw e;
  }
}

export async function notifyTaskAssigned(task: {
  id?: string;
  _id?: string;
  title: string;
  assignedTo: string;
  assignedByName: string;
  assignedByRole: 'hr' | 'manager';
  assignedDate: string;
  dueDate: string;
}) {
  const roleLabel = task.assignedByRole === 'hr' ? 'HR' : 'Manager';
  const taskId = String(task.id ?? task._id);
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
  id?: string;
  _id?: string;
  title: string;
  assignedToName: string;
  assignedByEmployeeId?: string | null;
}) {
  if (!task.assignedByEmployeeId) return null;
  const taskId = String(task.id ?? task._id);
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
  onboardingId: string;
  taskId: string;
  employeeId: string;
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
  leaveId: string;
  employeeId: string;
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
  const db = getDb();
  const emps = await db.select({ id: employees.id }).from(employees).where(ne(employees.status, 'Exited'));
  if (!emps.length) return { sentCount: 0 };
  const batchId = `${Date.now()}_${params.senderUserId}`;
  const rows = emps.map((e) => ({
    recipientEmployeeId: e.id,
    type: params.kind,
    title: params.title,
    message: params.message,
    relatedEntity: 'Announcement',
    relatedId: batchId,
    actionUrl: '/notifications',
    metadata: { senderName: params.senderName, senderRole: 'HR' },
    dedupeKey: `${params.kind}:${batchId}:${e.id}`,
  }));
  await db.insert(notifications).values(rows).onConflictDoNothing();
  return { sentCount: rows.length };
}

/**
 * Idempotently creates deadline reminder notifications for tasks due today or tomorrow
 * (or already overdue) for the given employee. Never duplicates for the same task & date.
 */
export async function syncTaskDeadlineReminders(employeeId: string) {
  const db = getDb();
  const today = todayIST();
  const tomorrow = addDays(today, 1);

  const [taskRows, obRows] = await Promise.all([
    db
      .select()
      .from(tasks)
      .where(and(eq(tasks.assignedTo, employeeId), ne(tasks.status, 'Completed'), lte(tasks.dueDate, tomorrow))),
    db.select({ id: onboardings.id }).from(onboardings).where(eq(onboardings.employeeId, employeeId)).limit(1),
  ]);

  for (const t of taskRows) {
    const due = fromDbDate(t.dueDate);
    const overdue = due < today;
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'task_reminder',
      title: overdue ? 'Task Deadline Overdue' : 'Task Deadline Reminder',
      message: `"${t.title}" is ${overdue ? `overdue (deadline ${due})` : due === today ? 'due today' : `due tomorrow (${due})`}.`,
      relatedEntity: 'Task',
      relatedId: t.id,
      actionUrl: `/tasks/${t.id}`,
      metadata: { taskTitle: t.title, dueDate: due },
      dedupeKey: `task_reminder:${t.id}:${today}`,
    });
  }

  const ob = obRows[0];
  if (ob) {
    const obTasks = await db
      .select()
      .from(onboardingTasks)
      .where(and(eq(onboardingTasks.onboardingId, ob.id), isNull(onboardingTasks.doneAt), eq(onboardingTasks.owner, 'Employee'), lte(onboardingTasks.dueDate, tomorrow)));

    for (const ot of obTasks) {
      const due = fromDbDate(ot.dueDate);
      if (!due) continue;
      const overdue = due < today;
      await createNotification({
        recipientEmployeeId: employeeId,
        type: 'task_reminder',
        title: overdue ? 'Onboarding Task Overdue' : 'Onboarding Task Reminder',
        message: `"${ot.title}" is ${overdue ? `overdue (due ${due})` : due === today ? 'due today' : `due tomorrow (${due})`}.`,
        relatedEntity: 'Onboarding',
        relatedId: ob.id,
        actionUrl: '/onboarding',
        metadata: { taskTitle: ot.title, dueDate: due },
        dedupeKey: `onboarding_reminder:${ob.id}:${ot.id}:${today}`,
      });
    }
  }
}

export async function notifyHrWorkReport(params: {
  reportId: string;
  kind: 'progress' | 'issue';
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  taskTitle?: string;
  title?: string;
  issueCategory?: string;
  completionPct?: number | null;
  description: string;
  submittedAt: Date;
}) {
  const db = getDb();
  const hrs = await db
    .select({ id: employees.id })
    .from(employees)
    .where(and(eq(employees.role, 'hr'), ne(employees.status, 'Exited')));
  const recipients = hrs.filter((h) => h.id !== String(params.employeeId));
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
      recipientEmployeeId: hrEmp.id,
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
  reportId: string;
  employeeId: string;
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
export async function syncHrLifecycleReminders(employeeId: string, isHrRole: boolean) {
  const db = getDb();
  const today = todayIST();
  const in30 = addDays(today, 30);
  const in15 = addDays(today, 15);

  const ownExpiring = await db
    .select({ id: employeeDocuments.id, title: employeeDocuments.title, expiryDate: employeeDocuments.expiryDate })
    .from(employeeDocuments)
    .where(and(eq(employeeDocuments.employeeId, employeeId), gte(employeeDocuments.expiryDate, today), lte(employeeDocuments.expiryDate, in30)));

  for (const doc of ownExpiring) {
    const exp = fromDbDate(doc.expiryDate);
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'hr_update',
      title: 'Document Expiring Soon',
      message: `Your document "${doc.title}" expires on ${exp}. Please upload a renewed copy.`,
      relatedEntity: 'EmployeeDocument',
      relatedId: doc.id,
      actionUrl: `/employees/profiles/${employeeId}`,
      dedupeKey: `doc_expiry_self:${doc.id}:${exp}`,
    });
  }

  if (!isHrRole) return;

  const [allExpiring, probations] = await Promise.all([
    db
      .select({
        id: employeeDocuments.id,
        employeeId: employeeDocuments.employeeId,
        title: employeeDocuments.title,
        expiryDate: employeeDocuments.expiryDate,
        empName: employees.name,
      })
      .from(employeeDocuments)
      .leftJoin(employees, eq(employeeDocuments.employeeId, employees.id))
      .where(and(gte(employeeDocuments.expiryDate, today), lte(employeeDocuments.expiryDate, in30))),
    db
      .select({ id: employees.id, code: employees.code, name: employees.name, probationEndDate: employees.probationEndDate })
      .from(employees)
      .where(
        and(
          inArray(employees.status, ['Active', 'On Probation']),
          gte(employees.probationEndDate, today),
          lte(employees.probationEndDate, in15),
          isNull(employees.confirmationDate),
        ),
      ),
  ]);

  for (const doc of allExpiring) {
    const empName = doc.empName || 'Employee';
    const empId = doc.employeeId || '';
    const exp = fromDbDate(doc.expiryDate);
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'hr_update',
      title: 'Employee Document Expiring',
      message: `${empName}'s document "${doc.title}" expires on ${exp}.`,
      relatedEntity: 'EmployeeDocument',
      relatedId: doc.id,
      actionUrl: empId ? `/employees/profiles/${empId}` : '/employees/profiles',
      dedupeKey: `doc_expiry_hr:${doc.id}:${employeeId}:${exp}`,
    });
  }

  for (const emp of probations) {
    const probEnd = fromDbDate(emp.probationEndDate);
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'hr_update',
      title: 'Probation Review Due',
      message: `${emp.name} (${emp.code}) probation ends on ${probEnd}.`,
      relatedEntity: 'Employee',
      relatedId: emp.id,
      actionUrl: `/employees/profiles/${emp.id}`,
      dedupeKey: `probation_hr:${emp.id}:${employeeId}:${probEnd}`,
    });
  }
}

export async function notifyPolicyPublished(params: {
  policyId: string;
  title: string;
  version: string;
  senderUserId: string;
}) {
  const db = getDb();
  const emps = await db
    .select({ id: employees.id })
    .from(employees)
    .where(and(ne(employees.status, 'Exited'), ne(employees.status, 'Inactive')));
  const pid = String(params.policyId);
  for (const emp of emps) {
    await createNotification({
      recipientEmployeeId: emp.id,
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

export async function syncExitLwdReminders(employeeId: string, isHr: boolean) {
  if (!isHr) return;
  const db = getDb();
  const today = todayIST();
  const soon = addDays(today, 3);
  const exitRows = await db
    .select({
      id: exits.id,
      code: exits.code,
      lwd: exits.lwd,
      actualLwd: exits.actualLwd,
      empName: employees.name,
      empCode: employees.code,
    })
    .from(exits)
    .leftJoin(employees, eq(exits.employeeId, employees.id))
    .where(and(eq(exits.status, 'Approved'), ne(exits.processStatus, 'Cancelled'), gte(exits.lwd, today), lte(exits.lwd, soon)))
    .limit(30);

  for (const x of exitRows) {
    const lwd = fromDbDate(x.actualLwd || x.lwd);
    if (!lwd) continue;
    const empName = x.empName ? `${x.empName} (${x.empCode})` : 'Employee';
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'exit_update',
      title: 'Approaching Last Working Day',
      message: `${empName} (${x.code}) has last working day on ${lwd}. Ensure clearance and settlement are ready.`,
      relatedEntity: 'Exit',
      relatedId: x.id,
      actionUrl: '/offboarding',
      dedupeKey: `exit_lwd_hr:${x.id}:${employeeId}:${lwd}`,
    });
  }
}
