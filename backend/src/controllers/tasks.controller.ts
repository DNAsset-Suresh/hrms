import type { RequestHandler } from 'express';
import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { employees, tasks } from '../db/schema/index.js';
import { fromDbDate, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { assertCanView, isHR, isSelf, visibleEmployeeIds } from '../services/access.js';
import { audit } from '../services/audit.js';
import { notifyTaskAssigned, notifyTaskCompleted } from '../services/notifications.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { dateStr, objectId, parse, reqStr, str, z } from '../validators/common.js';

function serializeTaskRow(
  t: typeof tasks.$inferSelect,
  emp?: { id: string; code: string; name: string; dept: string; designation: string; managerId?: string | null } | null,
) {
  return {
    ...withId(t),
    assignedDate: fromDbDate(t.assignedDate),
    dueDate: fromDbDate(t.dueDate),
    assignedTo: emp
      ? {
          id: emp.id,
          _id: emp.id,
          code: emp.code,
          name: emp.name,
          dept: emp.dept,
          designation: emp.designation,
          ...(emp.managerId !== undefined ? { managerId: emp.managerId } : {}),
        }
      : t.assignedTo,
  };
}

/** GET /api/v1/tasks */
export const getTasks: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const q = parse(
    z.object({
      status: z.enum(['All', 'Open', 'In Progress', 'Completed']).optional(),
      priority: z.enum(['All', 'Low', 'Medium', 'High']).optional(),
      mine: z.enum(['1', '0']).optional(),
    }),
    req.query,
  );
  const conds: SQL[] = [];
  if (q.mine === '1' && c.employeeId) {
    conds.push(eq(tasks.assignedTo, c.employeeId));
  } else {
    const scopeIds = await visibleEmployeeIds(c);
    if (scopeIds !== null) {
      if (!scopeIds.length) return res.json({ items: [] });
      conds.push(inArray(tasks.assignedTo, scopeIds));
    }
  }
  if (q.status && q.status !== 'All') conds.push(eq(tasks.status, q.status));
  if (q.priority && q.priority !== 'All') conds.push(eq(tasks.priority, q.priority));

  const rows = await db
    .select({
      task: tasks,
      emp: {
        id: employees.id,
        code: employees.code,
        name: employees.name,
        dept: employees.dept,
        designation: employees.designation,
        managerId: employees.managerId,
      },
    })
    .from(tasks)
    .leftJoin(employees, eq(tasks.assignedTo, employees.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(asc(tasks.status), asc(tasks.dueDate), desc(tasks.createdAt))
    .limit(500);

  res.json({
    items: rows.map(({ task, emp }) => serializeTaskRow(task, emp)),
  });
};

/** GET /api/v1/tasks/:id */
export const getTaskById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [row] = await db
    .select({
      task: tasks,
      emp: {
        id: employees.id,
        code: employees.code,
        name: employees.name,
        dept: employees.dept,
        designation: employees.designation,
        managerId: employees.managerId,
      },
    })
    .from(tasks)
    .leftJoin(employees, eq(tasks.assignedTo, employees.id))
    .where(eq(tasks.id, id))
    .limit(1);
  if (!row) throw notFound('Task');
  await assertCanView(c, row.emp?.id ?? row.task.assignedTo);
  res.json(serializeTaskRow(row.task, row.emp));
};

/** POST /api/v1/tasks */
export const postTask: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(
    z.object({
      title: reqStr(200),
      description: str(2000).optional().default(''),
      assignedTo: objectId,
      dueDate: dateStr,
      priority: z.enum(['Low', 'Medium', 'High']).default('Medium'),
    }),
    req.body,
  );

  const [target] = await db.select().from(employees).where(eq(employees.id, b.assignedTo)).limit(1);
  if (!target || target.status === 'Exited') {
    throw badRequest('Selected employee does not exist or is exited.');
  }

  if (!isHR(c)) {
    if (c.role !== 'manager' || !c.employeeId || String(target.managerId) !== String(c.employeeId)) {
      throw forbidden('Managers can only assign tasks to their direct reports.');
    }
  }

  const assignedDate = todayIST();
  const [task] = await db
    .insert(tasks)
    .values({
      title: b.title,
      description: b.description || '',
      assignedTo: target.id,
      assignedByUserId: c.userId,
      assignedByEmployeeId: c.employeeId || null,
      assignedByName: c.displayName,
      assignedByRole: c.role === 'hr' ? 'hr' : 'manager',
      assignedDate,
      dueDate: b.dueDate,
      priority: b.priority,
      status: 'Open',
    })
    .returning();

  await notifyTaskAssigned({
    id: task.id,
    title: task.title,
    assignedTo: target.id,
    assignedByName: task.assignedByName,
    assignedByRole: task.assignedByRole as 'hr' | 'manager',
    assignedDate: fromDbDate(task.assignedDate),
    dueDate: fromDbDate(task.dueDate),
  });

  await audit(req, 'Task assigned', 'Task', task.id, {
    assignedTo: target.id,
    dueDate: fromDbDate(task.dueDate),
    assignedByRole: task.assignedByRole,
  });

  res.status(201).json(
    serializeTaskRow(task, {
      id: target.id,
      code: target.code,
      name: target.name,
      dept: target.dept,
      designation: target.designation,
    }),
  );
};

/** PATCH /api/v1/tasks/:id/status */
export const patchTaskStatus: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ status: z.enum(['Open', 'In Progress', 'Completed']) }), req.body);

  const [task] = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
  if (!task) throw notFound('Task');

  const [target] = await db
    .select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept, designation: employees.designation, managerId: employees.managerId })
    .from(employees)
    .where(eq(employees.id, task.assignedTo))
    .limit(1);

  const allowed =
    isHR(c) ||
    isSelf(c, task.assignedTo) ||
    (c.role === 'manager' && !!target && String(target.managerId) === String(c.employeeId));
  if (!allowed) throw forbidden('You do not have permission to update this task.');

  const prevStatus = task.status;
  const now = new Date();
  const [updated] = await db
    .update(tasks)
    .set({
      status: b.status,
      completedAt: b.status === 'Completed' ? now : null,
      updatedAt: now,
    })
    .where(eq(tasks.id, id))
    .returning();

  if (b.status === 'Completed' && prevStatus !== 'Completed' && task.assignedByEmployeeId && !isSelf(c, task.assignedByEmployeeId)) {
    await notifyTaskCompleted({
      id: updated.id,
      title: updated.title,
      assignedToName: target?.name || 'Employee',
      assignedByEmployeeId: updated.assignedByEmployeeId,
    });
  }

  await audit(req, `Task marked ${b.status}`, 'Task', updated.id, { status: b.status });
  res.json(serializeTaskRow(updated, target ?? null));
};

/** PATCH /api/v1/tasks/:id */
export const patchTask: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      title: reqStr(200).optional(),
      description: str(2000).optional(),
      assignedTo: objectId.optional(),
      dueDate: dateStr.optional(),
      priority: z.enum(['Low', 'Medium', 'High']).optional(),
    }),
    req.body,
  );

  const [task] = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
  if (!task) throw notFound('Task');

  const [currentTarget] = await db.select({ managerId: employees.managerId }).from(employees).where(eq(employees.id, task.assignedTo)).limit(1);
  if (!isHR(c)) {
    if (c.role !== 'manager' || !c.employeeId || !currentTarget || String(currentTarget.managerId) !== String(c.employeeId)) {
      throw forbidden('Managers can only edit tasks for their direct reports.');
    }
  }

  const patch: Partial<typeof tasks.$inferInsert> = { updatedAt: new Date() };
  if (b.assignedTo && b.assignedTo !== task.assignedTo) {
    const [nextTarget] = await db.select().from(employees).where(eq(employees.id, b.assignedTo)).limit(1);
    if (!nextTarget || nextTarget.status === 'Exited') {
      throw badRequest('Selected employee does not exist or is exited.');
    }
    if (!isHR(c) && String(nextTarget.managerId) !== String(c.employeeId)) {
      throw forbidden('Managers can only assign tasks to their direct reports.');
    }
    patch.assignedTo = nextTarget.id;
  }

  if (b.title !== undefined) patch.title = b.title;
  if (b.description !== undefined) patch.description = b.description;
  if (b.dueDate !== undefined) patch.dueDate = b.dueDate;
  if (b.priority !== undefined) patch.priority = b.priority;

  const [updated] = await db.update(tasks).set(patch).where(eq(tasks.id, id)).returning();
  await audit(req, 'Task updated', 'Task', updated.id, {
    assignedTo: updated.assignedTo,
    dueDate: fromDbDate(updated.dueDate),
    priority: updated.priority,
  });

  const [target] = await db
    .select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept, designation: employees.designation })
    .from(employees)
    .where(eq(employees.id, updated.assignedTo))
    .limit(1);
  res.json(serializeTaskRow(updated, target ?? null));
};

/** DELETE /api/v1/tasks/:id */
export const deleteTask: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [task] = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
  if (!task) throw notFound('Task');

  const [target] = await db.select({ managerId: employees.managerId }).from(employees).where(eq(employees.id, task.assignedTo)).limit(1);
  if (!isHR(c)) {
    if (c.role !== 'manager' || !c.employeeId || !target || String(target.managerId) !== String(c.employeeId)) {
      throw forbidden('Managers can only delete tasks for their direct reports.');
    }
  }

  await db.delete(tasks).where(eq(tasks.id, id));
  await audit(req, 'Task deleted', 'Task', id, { title: task.title });
  res.json({ ok: true });
};
