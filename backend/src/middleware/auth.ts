import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { sessions, users } from '../db/schema/index.js';
import { loadEnv } from '../config/env.js';
import { forbidden, unauthorized } from '../utils/errors.js';
import type { ModulePermissions, PermissionAction, PermissionModule, Role } from '../db/schema/common.js';
import './context.js';

export const COOKIE = 'hrms_sid';
const IDLE_MS = 2 * 60 * 60 * 1000;

export function hashToken(token: string) {
  return crypto.createHmac('sha256', loadEnv().sessionSecret).update(token).digest('hex');
}

/** Resolves the session cookie into req.auth. Identity always comes from the server. */
export async function loadSession(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE];
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return next();
  const db = getDb();
  const [s] = await db.select().from(sessions).where(eq(sessions.tokenHash, hashToken(token))).limit(1);
  if (!s || s.expiresAt < new Date() || Date.now() - s.lastSeenAt.getTime() > IDLE_MS) {
    if (s) await db.delete(sessions).where(eq(sessions.id, s.id));
    return next();
  }
  const [u] = await db.select().from(users).where(eq(users.id, s.userId)).limit(1);
  if (!u || u.status !== 'active') {
    await db.delete(sessions).where(eq(sessions.id, s.id));
    return next();
  }
  // Touch at most once a minute to limit writes.
  if (Date.now() - s.lastSeenAt.getTime() > 60_000) {
    await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, s.id));
  }
  const modPerms = (u.modulePermissions ?? undefined) as ModulePermissions | undefined;
  const perms = u.permissions ?? [];
  const isSuper = u.role === 'hr' && (perms.includes('super_admin') || modPerms == null);
  req.auth = {
    userId: u.id,
    sessionId: s.id,
    role: u.role as Role,
    email: u.email,
    displayName: u.displayName,
    employeeId: u.employeeId ?? null,
    permissions: perms,
    modulePermissions: modPerms,
    isSuperAdmin: isSuper,
    csrfToken: s.csrfToken,
  };
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth) return next(unauthorized('Your session has ended. Please sign in again.'));
  next();
}

/** Double-submit check: mutations must echo the session's CSRF token in a header. */
export function csrf(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !req.auth) return next();
  const sent = req.get('x-csrf-token') || '';
  const a = Buffer.from(sent);
  const b = Buffer.from(req.auth.csrfToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return next(forbidden('Security token missing or expired. Refresh the page and try again.'));
  next();
}

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(unauthorized());
    if (!roles.includes(req.auth.role)) return next(forbidden());
    next();
  };

/** Checks granular HR Admin permission when modulePermissions is configured on the account. */
export const requirePermission =
  (mod: PermissionModule, action: PermissionAction) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(unauthorized());
    if (req.auth.role === 'hr' && !req.auth.isSuperAdmin && req.auth.modulePermissions) {
      if (!req.auth.modulePermissions?.[mod]?.[action]) {
        return next(forbidden(`Missing "${mod}:${action}" permission.`));
      }
    }
    next();
  };

export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth) return next(unauthorized());
  if (!req.auth.isSuperAdmin) return next(forbidden('Only a Super Admin can configure HR Admin permissions.'));
  next();
}

export const requireEmployee = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.auth?.employeeId) return next(forbidden('This action needs an employee profile linked to your account.'));
  next();
};
