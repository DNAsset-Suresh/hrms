import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { eq } from 'drizzle-orm';
import { COOKIE, hashToken } from '../middleware/auth.js';
import { getDb } from '../config/db.js';
import { sessions, users } from '../db/schema/index.js';
import { log } from '../utils/logger.js';

const IDLE_MS = 2 * 60 * 60 * 1000;
let io: SocketIOServer | null = null;

function parseCookieHeader(raw?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

/**
 * Attaches Socket.IO to the HTTP server and authenticates connections using the
 * existing `hrms_sid` session cookie. Each authenticated employee joins only their
 * own private room `emp:<employeeId>`.
 */
export function initSocket(httpServer: HttpServer) {
  if (io) return io;
  io = new SocketIOServer(httpServer, {
    path: '/socket.io',
    cors: { origin: true, credentials: true },
  });

  io.use(async (socket, next) => {
    try {
      const cookies = parseCookieHeader(socket.request.headers.cookie);
      const token = cookies[COOKIE];
      if (typeof token !== 'string' || token.length < 20 || token.length > 200) {
        return next(new Error('Unauthorized'));
      }
      const db = getDb();
      const [s] = await db.select().from(sessions).where(eq(sessions.tokenHash, hashToken(token))).limit(1);
      if (!s || s.expiresAt < new Date() || Date.now() - new Date(s.lastSeenAt).getTime() > IDLE_MS) {
        return next(new Error('Session expired'));
      }
      const [u] = await db
        .select({ id: users.id, role: users.role, employeeId: users.employeeId, status: users.status })
        .from(users)
        .where(eq(users.id, s.userId))
        .limit(1);
      if (!u || u.status !== 'active') {
        return next(new Error('Account inactive'));
      }
      socket.data.userId = u.id;
      socket.data.employeeId = u.employeeId ?? null;
      socket.data.role = u.role;
      next();
    } catch (err) {
      next(err instanceof Error ? err : new Error('Authentication error'));
    }
  });

  io.on('connection', (socket) => {
    const { userId, employeeId } = socket.data as { userId: string; employeeId: string | null };
    socket.join(`user:${userId}`);
    if (employeeId) socket.join(`emp:${employeeId}`);
  });

  log('info', 'Socket.IO initialized');
  return io;
}

export function emitNotificationToEmployee(employeeId: string, notification: any, unreadCount: number) {
  if (!io || !employeeId) return;
  io.to(`emp:${employeeId}`).emit('notification:new', {
    notification: { ...notification, id: String(notification._id ?? notification.id) },
    unreadCount,
  });
}

export function emitUnreadCount(employeeId: string, unreadCount: number) {
  if (!io || !employeeId) return;
  io.to(`emp:${employeeId}`).emit('notification:unread_count', { unreadCount });
}
