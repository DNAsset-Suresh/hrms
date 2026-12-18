import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { Notification } from '../models/index.js';
import { audit } from '../services/audit.js';
import { broadcastHrAnnouncement, syncExitLwdReminders, syncHrLifecycleReminders, syncTaskDeadlineReminders } from '../services/notifications.js';
import { emitUnreadCount } from '../services/socket.js';
import { notFound } from '../utils/errors.js';
import { objectId, pageQuery, parse, reqStr, str, z } from '../validators/common.js';

/** GET /api/v1/notifications */
export const getNotifications: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(
    pageQuery.extend({
      unreadOnly: z.enum(['1', '0']).optional(),
      type: str(40).optional(),
    }),
    req.query,
  );
  if (!c.employeeId) {
    return res.json({ items: [], unreadCount: 0, total: 0, page: q.page, limit: q.limit });
  }

  await Promise.all([
    syncTaskDeadlineReminders(c.employeeId),
    syncHrLifecycleReminders(c.employeeId, c.role === 'hr'),
    syncExitLwdReminders(c.employeeId, c.role === 'hr'),
  ]);

  const filter: any = { recipientEmployeeId: c.employeeId };
  if (q.unreadOnly === '1') filter.read = false;
  if (q.type && q.type !== 'all') filter.type = q.type;

  const [items, total, unreadCount] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ recipientEmployeeId: c.employeeId, read: false }),
  ]);

  res.json({
    items: items.map((n: any) => ({ ...n, id: String(n._id) })),
    unreadCount,
    total,
    page: q.page,
    limit: q.limit,
  });
};

/** GET /api/v1/notifications/unread-count */
export const getUnreadCount: RequestHandler = async (req, res) => {
  const c = ctx(req);
  if (!c.employeeId) return res.json({ unreadCount: 0 });
  await Promise.all([
    syncTaskDeadlineReminders(c.employeeId),
    syncHrLifecycleReminders(c.employeeId, c.role === 'hr'),
    syncExitLwdReminders(c.employeeId, c.role === 'hr'),
  ]);
  const unreadCount = await Notification.countDocuments({ recipientEmployeeId: c.employeeId, read: false });
  res.json({ unreadCount });
};

/** POST /api/v1/notifications/:id/read */
export const postMarkRead: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (!c.employeeId) throw notFound('Notification');

  const n = await Notification.findOneAndUpdate(
    { _id: id, recipientEmployeeId: c.employeeId },
    { read: true, readAt: new Date() },
    { returnDocument: 'after' },
  ).lean();
  if (!n) throw notFound('Notification');

  const unreadCount = await Notification.countDocuments({ recipientEmployeeId: c.employeeId, read: false });
  emitUnreadCount(String(c.employeeId), unreadCount);
  res.json({ ...n, id: String(n._id), unreadCount });
};

/** POST /api/v1/notifications/read-all */
export const postMarkAllRead: RequestHandler = async (req, res) => {
  const c = ctx(req);
  if (!c.employeeId) return res.json({ ok: true, unreadCount: 0 });
  await Notification.updateMany(
    { recipientEmployeeId: c.employeeId, read: false },
    { read: true, readAt: new Date() },
  );
  emitUnreadCount(String(c.employeeId), 0);
  res.json({ ok: true, unreadCount: 0 });
};

/** DELETE /api/v1/notifications/clear-read */
export const deleteClearRead: RequestHandler = async (req, res) => {
  const c = ctx(req);
  if (!c.employeeId) return res.json({ ok: true, deletedCount: 0 });
  const result = await Notification.deleteMany({ recipientEmployeeId: c.employeeId, read: true });
  const unreadCount = await Notification.countDocuments({ recipientEmployeeId: c.employeeId, read: false });
  emitUnreadCount(String(c.employeeId), unreadCount);
  res.json({ ok: true, deletedCount: result.deletedCount ?? 0, unreadCount });
};

/** DELETE /api/v1/notifications/:id */
export const deleteNotification: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (!c.employeeId) throw notFound('Notification');

  const deleted = await Notification.findOneAndDelete({ _id: id, recipientEmployeeId: c.employeeId }).lean();
  if (!deleted) throw notFound('Notification');

  const unreadCount = await Notification.countDocuments({ recipientEmployeeId: c.employeeId, read: false });
  emitUnreadCount(String(c.employeeId), unreadCount);
  res.json({ ok: true, id: String(deleted._id), unreadCount });
};

/** POST /api/v1/notifications/announce */
export const postAnnouncement: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(
    z.object({
      kind: z.enum(['announcement', 'hr_update']).default('announcement'),
      title: reqStr(140),
      message: reqStr(500),
    }),
    req.body,
  );
  const result = await broadcastHrAnnouncement({
    kind: b.kind,
    title: b.title,
    message: b.message,
    senderName: c.displayName,
    senderUserId: String(c.userId),
  });
  await audit(req, 'HR announcement sent', 'Notification', null, {
    kind: b.kind,
    title: b.title,
    sentCount: result.sentCount,
  });
  res.status(201).json(result);
};
