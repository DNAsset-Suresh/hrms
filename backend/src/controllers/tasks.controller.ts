import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { Employee, Task } from '../models/index.js';
import { assertCanView, isHR, isSelf, scopeFilter } from '../services/access.js';
import { audit } from '../services/audit.js';
import { notifyTaskAssigned, notifyTaskCompleted } from '../services/notifications.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { dateStr, objectId, parse, reqStr, str, z } from '../validators/common.js';

/** GET /api/v1/tasks */
export const getTasks: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(
    z.object({
      status: z.enum(['All', 'Open', 'In Progress', 'Completed']).optional(),
      priority: z.enum(['All', 'Low', 'Medium', 'High']).optional(),
      mine: z.enum(['1', '0']).optional(),
    }),
    req.query,
  );
  const filter: any = q.mine === '1' && c.employeeId ? { assignedTo: c.employeeId } : await scopeFilter(c, 'assignedTo');
  if (q.status && q.status !== 'All') filter.status = q.status;
  if (q.priority && q.priority !== 'All') filter.priority = q.priority;

  const items = await Task.find(filter)
    .sort({ status: 1, dueDate: 1, createdAt: -1 })
    .limit(500)
    .populate('assignedTo', 'code name dept designation managerId')
    .lean();

  res.json({
    items: items.map((t: any) => ({ ...t, id: String(t._id) })),
  });
};

/** GET /api/v1/tasks/:id */
export const getTaskById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const task = await Task.findById(id).populate('assignedTo', 'code name dept designation managerId').lean();
  if (!task) throw notFound('Task');
  const assignedEmpId = (task.assignedTo as any)?._id ?? task.assignedTo;
  await assertCanView(c, assignedEmpId);
  res.json({ ...task, id: String(task._id) });
};

/** POST /api/v1/tasks */
export const postTask: RequestHandler = async (req, res) => {
  const c = ctx(req);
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

  const target = await Employee.findById(b.assignedTo).lean();
  if (!target || target.status === 'Exited') {
    throw badRequest('Selected employee does not exist or is exited.');
  }

  if (!isHR(c)) {
    if (c.role !== 'manager' || !c.employeeId || String(target.managerId) !== String(c.employeeId)) {
      throw forbidden('Managers can only assign tasks to their direct reports.');
    }
  }

  const assignedDate = todayIST();
  const task = await Task.create({
    title: b.title,
    description: b.description || '',
    assignedTo: target._id,
    assignedByUserId: c.userId,
    assignedByEmployeeId: c.employeeId || null,
    assignedByName: c.displayName,
    assignedByRole: c.role === 'hr' ? 'hr' : 'manager',
    assignedDate,
    dueDate: b.dueDate,
    priority: b.priority,
    status: 'Open',
  });

  await notifyTaskAssigned({
    _id: task._id,
    title: task.title,
    assignedTo: target._id,
    assignedByName: task.assignedByName,
    assignedByRole: task.assignedByRole as 'hr' | 'manager',
    assignedDate: task.assignedDate,
    dueDate: task.dueDate,
  });

  await audit(req, 'Task assigned', 'Task', task._id, {
    assignedTo: String(target._id),
    dueDate: task.dueDate,
    assignedByRole: task.assignedByRole,
  });

  const populated = await Task.findById(task._id).populate('assignedTo', 'code name dept designation').lean();
  res.status(201).json({ ...populated, id: String(task._id) });
};

/** PATCH /api/v1/tasks/:id/status */
export const patchTaskStatus: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ status: z.enum(['Open', 'In Progress', 'Completed']) }), req.body);

  const task = await Task.findById(id);
  if (!task) throw notFound('Task');

  const target = await Employee.findById(task.assignedTo, { name: 1, managerId: 1 }).lean();
  const allowed =
    isHR(c) ||
    isSelf(c, task.assignedTo) ||
    (c.role === 'manager' && !!target && String(target.managerId) === String(c.employeeId));
  if (!allowed) throw forbidden('You do not have permission to update this task.');

  const prevStatus = task.status;
  task.status = b.status;
  task.completedAt = b.status === 'Completed' ? new Date() : (null as any);
  await task.save();

  if (b.status === 'Completed' && prevStatus !== 'Completed' && task.assignedByEmployeeId && !isSelf(c, task.assignedByEmployeeId)) {
    await notifyTaskCompleted({
      _id: task._id,
      title: task.title,
      assignedToName: target?.name || 'Employee',
      assignedByEmployeeId: task.assignedByEmployeeId,
    });
  }

  await audit(req, `Task marked ${b.status}`, 'Task', task._id, { status: b.status });
  const populated = await Task.findById(task._id).populate('assignedTo', 'code name dept designation').lean();
  res.json({ ...populated, id: String(task._id) });
};

/** PATCH /api/v1/tasks/:id */
export const patchTask: RequestHandler = async (req, res) => {
  const c = ctx(req);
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

  const task = await Task.findById(id);
  if (!task) throw notFound('Task');

  const currentTarget = await Employee.findById(task.assignedTo, { managerId: 1 }).lean();
  if (!isHR(c)) {
    if (c.role !== 'manager' || !c.employeeId || !currentTarget || String(currentTarget.managerId) !== String(c.employeeId)) {
      throw forbidden('Managers can only edit tasks for their direct reports.');
    }
  }

  if (b.assignedTo && String(b.assignedTo) !== String(task.assignedTo)) {
    const nextTarget = await Employee.findById(b.assignedTo).lean();
    if (!nextTarget || nextTarget.status === 'Exited') {
      throw badRequest('Selected employee does not exist or is exited.');
    }
    if (!isHR(c) && String(nextTarget.managerId) !== String(c.employeeId)) {
      throw forbidden('Managers can only assign tasks to their direct reports.');
    }
    task.assignedTo = nextTarget._id;
  }

  if (b.title !== undefined) task.title = b.title;
  if (b.description !== undefined) task.description = b.description;
  if (b.dueDate !== undefined) task.dueDate = b.dueDate;
  if (b.priority !== undefined) task.priority = b.priority;
  await task.save();

  await audit(req, 'Task updated', 'Task', task._id, {
    assignedTo: String(task.assignedTo),
    dueDate: task.dueDate,
    priority: task.priority,
  });

  const populated = await Task.findById(task._id).populate('assignedTo', 'code name dept designation').lean();
  res.json({ ...populated, id: String(task._id) });
};

/** DELETE /api/v1/tasks/:id */
export const deleteTask: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const task = await Task.findById(id);
  if (!task) throw notFound('Task');

  const target = await Employee.findById(task.assignedTo, { managerId: 1 }).lean();
  if (!isHR(c)) {
    if (c.role !== 'manager' || !c.employeeId || !target || String(target.managerId) !== String(c.employeeId)) {
      throw forbidden('Managers can only delete tasks for their direct reports.');
    }
  }

  await task.deleteOne();
  await audit(req, 'Task deleted', 'Task', id, { title: task.title });
  res.json({ ok: true });
};
