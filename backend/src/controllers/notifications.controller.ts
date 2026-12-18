import type { RequestHandler } from 'express';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { notifications } from '../db/schema/index.js';
import { withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { audit } from '../services/audit.js';
import {
  broadcastHrAnnouncement,
  syncExitLwdReminders,
  syncHrLifecycleReminders,
  syncTaskDeadlineReminders,
} from '../services/notifications.js';
import { emitUnreadCount } from '../services/socket.js';
import { notFound } from '../utils/errors.js';
import { objectId, pageQuery, parse, reqStr, str, z } from '../validators/common.js';

/** GET /api/v1/notifications */
export const getNotifications: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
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

  const conds: SQL[] = [eq(notifications.recipientEmployeeId, c.employeeId)];
  if (q.unreadOnly === '1') conds.push(eq(notifications.read, false));
  if (q.type && q.type !== 'all') conds.push(eq(notifications.type, q.type));
  const whereClause = and(...conds);

  const [items, totalRows, unreadRows] = await Promise.all([
    db
      .select()
      .from(notifications)
      .where(whereClause)
      .orderBy(desc(notifications.createdAt))
      .offset((q.page - 1) * q.limit)
      .limit(q.limit),
    db.select({ count: sql<number>`count(*)::int` }).from(notifications).where(whereClause),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.recipientEmployeeId, c.employeeId), eq(notifications.read, false))),
  ]);

  res.json({
    items: items.map((n) => withId(n)),
    unreadCount: unreadRows[0]?.count ?? 0,
    total: totalRows[0]?.count ?? 0,
    page: q.page,
    limit: q.limit,
  });
};

/** GET /api/v1/notifications/unread-count */
export const getUnreadCount: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) return res.json({ unreadCount: 0 });
  await Promise.all([
    syncTaskDeadlineReminders(c.employeeId),
    syncHrLifecycleReminders(c.employeeId, c.role === 'hr'),
    syncExitLwdReminders(c.employeeId, c.role === 'hr'),
  ]);
  const [{ count: unreadCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.recipientEmployeeId, c.employeeId), eq(notifications.read, false)));
  res.json({ unreadCount });
};

/** POST /api/v1/notifications/:id/read */
export const postMarkRead: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!c.employeeId) throw notFound('Notification');

  const now = new Date();
  const [n] = await db
    .update(notifications)
    .set({ read: true, readAt: now, updatedAt: now })
    .where(and(eq(notifications.id, id), eq(notifications.recipientEmployeeId, c.employeeId)))
    .returning();
  if (!n) throw notFound('Notification');

  const [{ count: unreadCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.recipientEmployeeId, c.employeeId), eq(notifications.read, false)));
  emitUnreadCount(c.employeeId, unreadCount);
  res.json({ ...withId(n), unreadCount });
};

/** POST /api/v1/notifications/read-all */
export const postMarkAllRead: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) return res.json({ ok: true, unreadCount: 0 });
  const now = new Date();
  await db
    .update(notifications)
    .set({ read: true, readAt: now, updatedAt: now })
    .where(and(eq(notifications.recipientEmployeeId, c.employeeId), eq(notifications.read, false)));
  emitUnreadCount(c.employeeId, 0);
  res.json({ ok: true, unreadCount: 0 });
};

/** DELETE /api/v1/notifications/clear-read */
export const deleteClearRead: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) return res.json({ ok: true, deletedCount: 0 });
  const deleted = await db
    .delete(notifications)
    .where(and(eq(notifications.recipientEmployeeId, c.employeeId), eq(notifications.read, true)))
    .returning({ id: notifications.id });
  const [{ count: unreadCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.recipientEmployeeId, c.employeeId), eq(notifications.read, false)));
  emitUnreadCount(c.employeeId, unreadCount);
  res.json({ ok: true, deletedCount: deleted.length, unreadCount });
};

/** DELETE /api/v1/notifications/:id */
export const deleteNotification: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!c.employeeId) throw notFound('Notification');

  const [deleted] = await db
    .delete(notifications)
    .where(and(eq(notifications.id, id), eq(notifications.recipientEmployeeId, c.employeeId)))
    .returning({ id: notifications.id });
  if (!deleted) throw notFound('Notification');

  const [{ count: unreadCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.recipientEmployeeId, c.employeeId), eq(notifications.read, false)));
  emitUnreadCount(c.employeeId, unreadCount);
  res.json({ ok: true, id: deleted.id, unreadCount });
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
    senderUserId: c.userId,
  });
  await audit(req, 'HR announcement sent', 'Notification', null, {
    kind: b.kind,
    title: b.title,
    sentCount: result.sentCount,
  });
  res.status(201).json(result);
};
