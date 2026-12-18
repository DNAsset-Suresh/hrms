import type { RequestHandler, Response } from 'express';
import { and, desc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { loadEnv } from '../config/env.js';
import { employees, sessions, users } from '../db/schema/index.js';
import { EMPLOYMENT_TYPES, PERMISSION_ACTIONS, PERMISSION_MODULES, type ModulePermissions } from '../db/schema/common.js';
import { escapeLike, fromDbDate, isPgErrorCode } from '../db/serialize.js';
import { COOKIE } from '../middleware/auth.js';
import { ctx } from '../middleware/context.js';
import { audit } from '../services/audit.js';
import { checkPasswordPolicy, completeSetup, createInvite, hashPassword, login, revokeAllSessions, verifyPassword } from '../services/auth.js';
import { sendUserInvitation } from '../services/email.js';
import { createEmployeeRecords } from '../services/employees.js';
import { getSettings } from '../services/settings.js';
import { withTxn } from '../services/txn.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { email, mobilePhone, objectId, parse, reqStr, str, z } from '../validators/common.js';

function setCookie(res: Response, token: string, expires: Date) {
  const env = loadEnv();
  res.cookie(COOKIE, token, { httpOnly: true, secure: env.isProd, sameSite: 'lax', path: '/', expires });
}

/** POST /api/v1/auth/login */
export const postLogin: RequestHandler = async (req, res) => {
  const b = parse(z.object({ email: z.string().max(254), password: z.string().max(200) }), req.body);
  const s = await login(b.email, b.password, { ip: req.ip, userAgent: req.get('user-agent') });
  setCookie(res, s.token, s.expiresAt);
  req.auth = { userId: s.user.id, role: s.user.role as any, displayName: s.user.displayName } as any;
  await audit(req, 'Signed in', 'User', s.user.id, {});
  res.json({ ok: true, csrfToken: s.csrfToken });
};

/** POST /api/v1/auth/logout */
export const postLogout: RequestHandler = async (req, res) => {
  if (req.auth) {
    const db = getDb();
    await db.delete(sessions).where(eq(sessions.id, req.auth.sessionId));
    await audit(req, 'Signed out', 'User', req.auth.userId, {});
  }
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
};

/** GET /api/v1/auth/me */
export const getMe: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const emp = c.employeeId
    ? (
        await db
          .select({
            id: employees.id,
            code: employees.code,
            name: employees.name,
            dept: employees.dept,
            designation: employees.designation,
            status: employees.status,
            managerId: employees.managerId,
          })
          .from(employees)
          .where(eq(employees.id, c.employeeId))
          .limit(1)
      )[0] ?? null
    : null;
  const reports = c.employeeId
    ? (
        await db
          .select({ count: sql<number>`count(*)::int` })
          .from(employees)
          .where(and(eq(employees.managerId, c.employeeId), ne(employees.status, 'Exited')))
      )[0]?.count ?? 0
    : 0;
  res.json({
    user: {
      id: String(c.userId),
      email: c.email,
      role: c.role,
      displayName: c.displayName,
      permissions: c.permissions,
      modulePermissions: c.modulePermissions,
      isSuperAdmin: c.isSuperAdmin,
    },
    employee: emp ? { id: emp.id, code: emp.code, name: emp.name, dept: emp.dept, designation: emp.designation, status: emp.status } : null,
    directReports: reports,
    csrfToken: c.csrfToken,
  });
};

/** POST /api/v1/auth/password */
export const postPassword: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(z.object({ currentPassword: z.string().max(200), newPassword: z.string().max(200) }), req.body);
  const [u] = await db.select().from(users).where(eq(users.id, c.userId)).limit(1);
  if (!u?.passwordHash || !(await verifyPassword(u.passwordHash, b.currentPassword))) throw badRequest('Current password is incorrect.');
  if (b.currentPassword === b.newPassword) throw badRequest('Choose a password different from the current one.');
  checkPasswordPolicy(b.newPassword, u.email);
  const passwordHash = await hashPassword(b.newPassword);
  const now = new Date();
  await db.update(users).set({ passwordHash, passwordChangedAt: now, updatedAt: now }).where(eq(users.id, u.id));
  await revokeAllSessions(u.id, c.sessionId); // sign out other devices
  await audit(req, 'Password changed', 'User', u.id, {});
  res.json({ ok: true, message: 'Password changed. Other sessions were signed out.' });
};

/** POST /api/v1/auth/setup */
export const postSetup: RequestHandler = async (req, res) => {
  const b = parse(z.object({ token: z.string().max(200), password: z.string().max(200) }), req.body);
  const u = await completeSetup(b.token, b.password);
  await audit(null, 'Account setup completed', 'User', u.id, {});
  res.json({ ok: true, message: 'Your password is set. You can now sign in.' });
};

const modulePermSchema = z
  .record(z.enum(PERMISSION_MODULES), z.record(z.enum(PERMISSION_ACTIONS), z.boolean()))
  .optional();

/** POST /api/v1/users */
export const postCreateUser: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(
    z.object({
      email: email,
      displayName: reqStr(120),
      role: z.enum(['employee', 'manager', 'hr']),
      employeeId: objectId.optional(),
      modulePermissions: modulePermSchema,
    }),
    req.body,
  );
  if (b.role === 'hr' && !c.isSuperAdmin) {
    throw forbidden('Only a Super Admin can create HR Admin accounts.');
  }
  const normalizedEmail = b.email.toLowerCase().trim();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, normalizedEmail)).limit(1);
  if (existing) throw conflict('An account with this email address already exists.');

  if (b.employeeId) {
    const [emp] = await db.select({ id: employees.id }).from(employees).where(eq(employees.id, b.employeeId)).limit(1);
    if (!emp) throw notFound('Employee');
  }

  let u: typeof users.$inferSelect;
  try {
    [u] = await db
      .insert(users)
      .values({
        email: normalizedEmail,
        displayName: b.displayName.trim(),
        role: b.role,
        employeeId: b.employeeId || null,
        status: 'invited',
        permissions: [],
        ...(b.role === 'hr' && b.modulePermissions ? { modulePermissions: b.modulePermissions as ModulePermissions } : {}),
      })
      .returning();
  } catch (e) {
    if (isPgErrorCode(e, '23505')) throw conflict('An account with this email address or linked employee already exists.');
    throw e;
  }

  const inv = await createInvite(u.id);
  const sendRes = await sendUserInvitation({
    to: u.email,
    name: u.displayName,
    setupUrl: inv.url,
    isReset: false,
  });

  await audit(req, 'User account created', 'User', u.id, { role: b.role, email: u.email });

  res.status(201).json({
    user: {
      id: u.id,
      email: u.email,
      role: u.role,
      displayName: u.displayName,
      status: u.status,
      permissions: u.permissions,
      modulePermissions: u.modulePermissions ?? undefined,
      employeeId: u.employeeId ?? null,
    },
    setupUrl: inv.url,
    expiresInDays: inv.expiresInDays,
    delivery: sendRes.note || (sendRes.ok ? `Invitation emailed to ${u.email}` : 'Setup link generated. Share with user.'),
    emailStatus: sendRes.status,
  });
};

/** POST /api/v1/users/provision
 * Creates a new Employee/Manager/HR Admin OR links/promotes an existing Employee without duplication.
 */
export const postProvisionUser: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(
    z.object({
      role: z.enum(['employee', 'manager', 'hr']),
      existingEmployeeId: objectId.optional(),
      name: str(120).optional(),
      email: email.optional(),
      phone: mobilePhone.optional(),
      dept: str(80).optional(),
      designation: str(120).optional(),
      managerId: objectId.nullable().optional(),
      doj: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
      workLocationId: objectId.nullable().optional(),
      state: str(80).optional(),
      ctc: z.coerce.number().min(0).max(1e9).optional(),
      createLogin: z.boolean().default(true),
      modulePermissions: modulePermSchema,
      isSuperAdmin: z.boolean().optional(),
    }),
    req.body,
  );

  if (b.role === 'hr' && !c.isSuperAdmin) {
    throw forbidden('Only a Super Admin can create or promote HR Admin accounts.');
  }
  if (b.isSuperAdmin && !c.isSuperAdmin) {
    throw forbidden('Only a Super Admin can grant Super Admin access.');
  }

  // Branch 1: Link / promote existing employee without creating a duplicate Employee record
  if (b.existingEmployeeId) {
    const [emp] = await db.select().from(employees).where(eq(employees.id, b.existingEmployeeId)).limit(1);
    if (!emp || emp.status === 'Exited') throw notFound('Active employee');

    const prevRole = emp.role;
    const empPatch: Partial<typeof employees.$inferInsert> = {
      role: b.role,
      updatedAt: new Date(),
      ...(b.dept ? { dept: b.dept } : {}),
      ...(b.designation ? { designation: b.designation } : {}),
      ...(b.managerId !== undefined ? { managerId: b.managerId || null } : {}),
    };
    const [updatedEmp] = await db.update(employees).set(empPatch).where(eq(employees.id, emp.id)).returning();

    let [u] = await db
      .select()
      .from(users)
      .where(or(eq(users.employeeId, emp.id), eq(users.email, emp.email.toLowerCase())))
      .limit(1);
    let setupUrl: string | undefined;
    let delivery: string | undefined;
    let expiresInDays: number | undefined;

    if (u) {
      if (u.id === c.userId) {
        throw forbidden('You cannot modify your own role or permissions.');
      }
      const nextPerms =
        b.role === 'hr' ? (b.isSuperAdmin ? Array.from(new Set([...(u.permissions || []), 'super_admin'])) : u.permissions) : [];
      const nextModPerms =
        b.role === 'hr'
          ? b.modulePermissions
            ? (b.modulePermissions as ModulePermissions)
            : u.modulePermissions
          : null;
      [u] = await db
        .update(users)
        .set({
          role: b.role,
          employeeId: emp.id,
          displayName: emp.name,
          permissions: nextPerms,
          modulePermissions: nextModPerms,
          updatedAt: new Date(),
        })
        .where(eq(users.id, u.id))
        .returning();
    } else {
      const perms = b.role === 'hr' && b.isSuperAdmin ? ['super_admin'] : [];
      [u] = await db
        .insert(users)
        .values({
          email: emp.email.toLowerCase(),
          displayName: emp.name,
          role: b.role,
          employeeId: emp.id,
          status: 'invited',
          permissions: perms,
          ...(b.role === 'hr' && b.modulePermissions ? { modulePermissions: b.modulePermissions as ModulePermissions } : {}),
        })
        .returning();
      const inv = await createInvite(u.id);
      const sendRes = await sendUserInvitation({ to: u.email, name: u.displayName, setupUrl: inv.url, isReset: false });
      setupUrl = inv.url;
      expiresInDays = inv.expiresInDays;
      delivery = sendRes.note || (sendRes.ok ? `Invitation emailed to ${u.email}` : 'Setup link generated. Share with user.');
    }

    await audit(req, 'Employee linked to role account', 'User', u.id, {
      employeeCode: emp.code,
      previousRole: prevRole,
      newRole: b.role,
    });

    return res.status(200).json({
      employee: { id: updatedEmp.id, code: updatedEmp.code, name: updatedEmp.name, email: updatedEmp.email, role: updatedEmp.role },
      user: {
        id: u.id,
        email: u.email,
        role: u.role,
        displayName: u.displayName,
        status: u.status,
        permissions: u.permissions,
        modulePermissions: u.modulePermissions ?? undefined,
        employeeId: updatedEmp.id,
      },
      setupUrl,
      expiresInDays,
      delivery,
    });
  }

  // Branch 2: Create brand-new Employee (+ optional User account) atomically
  if (!b.name?.trim() || !b.email?.trim()) {
    throw badRequest('Full name and email address are required.');
  }
  const normalizedEmail = b.email.toLowerCase().trim();
  const [[dupEmp], [dupUser], settings] = await Promise.all([
    db.select({ id: employees.id }).from(employees).where(eq(employees.email, normalizedEmail)).limit(1),
    db.select({ id: users.id }).from(users).where(eq(users.email, normalizedEmail)).limit(1),
    getSettings(),
  ]);
  if (dupEmp || dupUser) {
    throw conflict('An employee or user account with this email address already exists. Link the existing employee instead.');
  }

  const dept = b.dept?.trim() || settings.departments[0] || 'Engineering';
  const state = b.state?.trim() || settings.workStates[0] || 'Tamil Nadu';
  const designation = b.designation?.trim() || (b.role === 'manager' ? 'Manager' : b.role === 'hr' ? 'HR Administrator' : 'Associate');
  const doj = b.doj || todayIST();

  const { emp, user } = await withTxn((tx) =>
    createEmployeeRecords(
      req,
      {
        name: b.name!.trim(),
        email: normalizedEmail,
        phone: b.phone || '',
        doj,
        dept,
        designation,
        employmentType: b.employmentType || 'Full-Time',
        managerId: b.managerId || null,
        role: b.role,
        state,
        workLocationId: b.workLocationId || null,
        ctcPaise: Math.round((b.ctc || 0) * 100),
        createLogin: b.createLogin,
      },
      tx,
    ),
  );

  let setupUrl: string | undefined;
  let delivery: string | undefined;
  let expiresInDays: number | undefined;

  if (user) {
    if (b.role === 'hr') {
      const update: Partial<typeof users.$inferInsert> = {};
      if (b.modulePermissions) update.modulePermissions = b.modulePermissions as ModulePermissions;
      if (b.isSuperAdmin) update.permissions = ['super_admin'];
      if (Object.keys(update).length) {
        update.updatedAt = new Date();
        await db.update(users).set(update).where(eq(users.id, user.id));
      }
    }
    const inv = await createInvite(user.id);
    const sendRes = await sendUserInvitation({ to: user.email, name: user.displayName, setupUrl: inv.url, isReset: false });
    setupUrl = inv.url;
    expiresInDays = inv.expiresInDays;
    delivery = sendRes.note || (sendRes.ok ? `Invitation emailed to ${user.email}` : 'Setup link generated. Share with user.');
  }

  await audit(req, 'User provisioned', 'Employee', emp.id, {
    code: emp.code,
    role: b.role,
    createLogin: b.createLogin,
  });

  res.status(201).json({
    employee: { id: emp.id, code: emp.code, name: emp.name, email: emp.email, role: emp.role },
    user: user
      ? {
          id: user.id,
          email: user.email,
          role: user.role,
          displayName: user.displayName,
          status: user.status,
          employeeId: emp.id,
        }
      : null,
    setupUrl,
    expiresInDays,
    delivery,
  });
};

/** GET /api/v1/users/ */
export const getRoot: RequestHandler = async (req, res) => {
  const db = getDb();
  const q = parse(
    z.object({
      q: z.string().optional(),
      role: z.enum(['employee', 'manager', 'hr']).optional(),
      status: z.enum(['Active', 'invited', 'disabled']).optional(),
    }),
    req.query,
  );

  const conds = [];
  if (q.role) conds.push(eq(users.role, q.role));
  if (q.status) conds.push(eq(users.status, q.status));
  if (q.q && q.q.trim()) {
    const pattern = `%${escapeLike(q.q.trim())}%`;
    conds.push(or(ilike(users.displayName, pattern), ilike(users.email, pattern)));
  }

  const rows = await db
    .select({
      u: {
        id: users.id,
        email: users.email,
        role: users.role,
        displayName: users.displayName,
        status: users.status,
        permissions: users.permissions,
        modulePermissions: users.modulePermissions,
        employeeId: users.employeeId,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      },
      emp: {
        id: employees.id,
        code: employees.code,
        dept: employees.dept,
        designation: employees.designation,
        phone: employees.phone,
        doj: employees.doj,
        employmentType: employees.employmentType,
        workLocationId: employees.workLocationId,
        managerId: employees.managerId,
        status: employees.status,
      },
    })
    .from(users)
    .leftJoin(employees, eq(users.employeeId, employees.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(users.createdAt))
    .limit(1000);

  res.json({
    items: rows.map(({ u, emp }) => ({
      id: u.id,
      email: u.email,
      role: u.role,
      displayName: u.displayName,
      status: u.status,
      permissions: u.permissions || [],
      modulePermissions: u.modulePermissions ?? undefined,
      isSuperAdmin: u.role === 'hr' && ((u.permissions || []).includes('super_admin') || u.modulePermissions == null),
      employeeId: emp ? emp.id : u.employeeId ?? null,
      employee: emp
        ? {
            id: emp.id,
            code: emp.code,
            dept: emp.dept,
            designation: emp.designation,
            phone: emp.phone || '',
            doj: fromDbDate(emp.doj),
            employmentType: emp.employmentType || 'Full-time',
            workLocationId: emp.workLocationId ? emp.workLocationId : '',
            managerId: emp.managerId ? emp.managerId : '',
            status: emp.status,
          }
        : null,
      lastLoginAt: u.lastLoginAt,
    })),
  });
};

/** POST /api/v1/users/:id/invite */
export const postByIdInvite: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!u) throw notFound('User');
  if (u.status === 'disabled') throw badRequest('Enable the account before sending a new setup link.');
  const inv = await createInvite(u.id);
  const isReset = u.status === 'active';
  if (isReset) {
    // A reset: invalidate the old password and all sessions.
    await db
      .update(users)
      .set({ passwordHash: null, status: 'invited', updatedAt: new Date() })
      .where(eq(users.id, u.id));
    await revokeAllSessions(u.id);
  }
  const sendRes = await sendUserInvitation({
    to: u.email,
    name: u.displayName,
    setupUrl: inv.url,
    isReset,
  });
  await audit(req, isReset ? 'Password reset initiated' : 'Setup link issued', 'User', u.id, {});
  res.json({
    setupUrl: inv.url,
    expiresInDays: inv.expiresInDays,
    delivery: sendRes.note || (sendRes.ok ? `Invitation emailed to ${u.email}` : 'Not emailed. Share this one-time link with the person through a trusted channel.'),
    emailStatus: sendRes.status,
  });
};

/** PATCH /api/v1/users/:id */
export const patchById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      displayName: z.string().max(120).optional(),
      role: z.enum(['employee', 'manager', 'hr']).optional(),
      status: z.enum(['active', 'disabled']).optional(),
      permissions: z.array(z.enum(['cases', 'super_admin'])).optional(),
      modulePermissions: modulePermSchema.nullable(),
      dept: str(80).optional(),
      designation: str(120).optional(),
      phone: str(30).optional(),
      managerId: objectId.nullable().optional(),
    }),
    req.body,
  );
  const isSelfAccount = String(c.userId) === id;
  if (isSelfAccount && (b.status === 'disabled' || b.role || b.permissions || b.modulePermissions !== undefined)) {
    throw forbidden('You cannot disable your own account or change your own role or permissions.');
  }
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!u) throw notFound('User');

  if ((b.role === 'hr' || b.modulePermissions !== undefined || b.permissions?.includes('super_admin')) && !c.isSuperAdmin) {
    throw forbidden('Only a Super Admin can configure HR Admin roles or permissions.');
  }

  // Last enabled admin protection
  if ((b.status === 'disabled' || (b.role && b.role !== 'hr')) && u.role === 'hr') {
    const [{ count: activeAdmins }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(and(eq(users.role, 'hr'), ne(users.status, 'disabled'), ne(users.id, u.id)));
    if (activeAdmins === 0) {
      throw badRequest('Cannot disable or demote the last active HR administrator account.');
    }
  }

  if (b.status === 'active' && !u.passwordHash) throw badRequest('This account has no password yet; issue a setup link instead.');

  const nextRole = b.role ?? u.role;
  const userPatch: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
  if (b.status) userPatch.status = b.status;
  if (b.displayName) userPatch.displayName = b.displayName.trim();
  if (b.role) userPatch.role = b.role;
  if (b.permissions) {
    if (nextRole !== 'hr') throw badRequest('Special HR capabilities can only be granted to HR accounts.');
    userPatch.permissions = b.permissions;
  }
  if (b.modulePermissions !== undefined) {
    if (nextRole !== 'hr') throw badRequest('Module permissions can only be configured for HR Admin accounts.');
    userPatch.modulePermissions = b.modulePermissions === null ? null : (b.modulePermissions as ModulePermissions);
  }
  await db.update(users).set(userPatch).where(eq(users.id, u.id));

  if (u.employeeId && (b.role || b.displayName || b.dept || b.designation || b.phone !== undefined || b.managerId !== undefined)) {
    const empPatch: Partial<typeof employees.$inferInsert> = { updatedAt: new Date() };
    if (b.role) empPatch.role = b.role;
    if (b.displayName) empPatch.name = b.displayName.trim();
    if (b.dept) empPatch.dept = b.dept;
    if (b.designation) empPatch.designation = b.designation;
    if (b.phone !== undefined) empPatch.phone = b.phone;
    if (b.managerId !== undefined) empPatch.managerId = b.managerId || null;
    await db.update(employees).set(empPatch).where(eq(employees.id, u.employeeId));
  }

  if (b.status === 'disabled') await revokeAllSessions(u.id);
  await audit(req, 'Account updated', 'User', u.id, b);
  res.json({ ok: true });
};
