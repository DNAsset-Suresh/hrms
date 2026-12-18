import type { RequestHandler } from 'express';
import { type Response } from 'express';
import { loadEnv } from '../config/env.js';
import { COOKIE } from '../middleware/auth.js';
import { ctx } from '../middleware/context.js';
import { Employee, Session, User } from '../models/index.js';
import { PERMISSION_ACTIONS, PERMISSION_MODULES } from '../models/common.js';
import { EMPLOYMENT_TYPES } from '../models/people.js';
import { audit } from '../services/audit.js';
import { checkPasswordPolicy, completeSetup, createInvite, hashPassword, login, revokeAllSessions, verifyPassword } from '../services/auth.js';
import { createEmployeeRecords } from '../services/employees.js';
import { getSettings } from '../services/settings.js';
import { withTxn } from '../services/txn.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { email, mobilePhone, objectId, parse, reqStr, str, z } from '../validators/common.js';
import { sendUserInvitation } from '../services/email.js';

function setCookie(res: Response, token: string, expires: Date) {
  const env = loadEnv();
  res.cookie(COOKIE, token, { httpOnly: true, secure: env.isProd, sameSite: 'lax', path: '/', expires });
}

/** POST /api/v1/auth/login */
export const postLogin: RequestHandler = async (req, res) => {
  const b = parse(z.object({ email: z.string().max(254), password: z.string().max(200) }), req.body);
  const s = await login(b.email, b.password, { ip: req.ip, userAgent: req.get('user-agent') });
  setCookie(res, s.token, s.expiresAt);
  req.auth = { userId: s.user._id, role: s.user.role as any, displayName: s.user.displayName } as any;
  await audit(req, 'Signed in', 'User', s.user._id, {});
  res.json({ ok: true, csrfToken: s.csrfToken });
};

/** POST /api/v1/auth/logout */
export const postLogout: RequestHandler = async (req, res) => {
  if (req.auth) {
    await Session.deleteOne({ _id: req.auth.sessionId });
    await audit(req, 'Signed out', 'User', req.auth.userId, {});
  }
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
};

/** GET /api/v1/auth/me */
export const getMe: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const emp = c.employeeId ? await Employee.findById(c.employeeId, { code: 1, name: 1, dept: 1, designation: 1, status: 1, managerId: 1 }).lean() : null;
  const reports = c.employeeId ? await Employee.countDocuments({ managerId: c.employeeId, status: { $ne: 'Exited' } }) : 0;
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
    employee: emp ? { id: String(emp._id), code: emp.code, name: emp.name, dept: emp.dept, designation: emp.designation, status: emp.status } : null,
    directReports: reports,
    csrfToken: c.csrfToken,
  });
};

/** POST /api/v1/auth/password */
export const postPassword: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ currentPassword: z.string().max(200), newPassword: z.string().max(200) }), req.body);
  const u = await User.findById(c.userId);
  if (!u?.passwordHash || !(await verifyPassword(u.passwordHash, b.currentPassword))) throw badRequest('Current password is incorrect.');
  if (b.currentPassword === b.newPassword) throw badRequest('Choose a password different from the current one.');
  checkPasswordPolicy(b.newPassword, u.email);
  u.passwordHash = await hashPassword(b.newPassword);
  u.passwordChangedAt = new Date();
  await u.save();
  await revokeAllSessions(u._id, c.sessionId); // sign out other devices
  await audit(req, 'Password changed', 'User', u._id, {});
  res.json({ ok: true, message: 'Password changed. Other sessions were signed out.' });
};

/** POST /api/v1/auth/setup */
export const postSetup: RequestHandler = async (req, res) => {
  const b = parse(z.object({ token: z.string().max(200), password: z.string().max(200) }), req.body);
  const u = await completeSetup(b.token, b.password);
  await audit(null, 'Account setup completed', 'User', u._id, {});
  res.json({ ok: true, message: 'Your password is set. You can now sign in.' });
};

const modulePermSchema = z
  .record(
    z.enum(PERMISSION_MODULES),
    z.record(z.enum(PERMISSION_ACTIONS), z.boolean()),
  )
  .optional();

/** POST /api/v1/users */
export const postCreateUser: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(
    z.object({
      email: email,
      displayName: reqStr(120),
      role: z.enum(['employee', 'manager', 'hr']),
      employeeId: objectId.optional(),
      modulePermissions: modulePermSchema,
    }),
    req.body
  );
  if (b.role === 'hr' && !c.isSuperAdmin) {
    throw forbidden('Only a Super Admin can create HR Admin accounts.');
  }
  const normalizedEmail = b.email.toLowerCase().trim();
  const existing = await User.findOne({ email: normalizedEmail });
  if (existing) throw conflict('An account with this email address already exists.');

  let emp = null;
  if (b.employeeId) {
    emp = await Employee.findById(b.employeeId);
    if (!emp) throw notFound('Employee');
  }

  const u = await User.create({
    email: normalizedEmail,
    displayName: b.displayName.trim(),
    role: b.role,
    employeeId: b.employeeId || null,
    status: 'invited',
    permissions: [],
    ...(b.role === 'hr' && b.modulePermissions ? { modulePermissions: b.modulePermissions } : {}),
  });

  const inv = await createInvite(u._id);
  const sendRes = await sendUserInvitation({
    to: u.email,
    name: u.displayName,
    setupUrl: inv.url,
    isReset: false,
  });

  await audit(req, 'User account created', 'User', u._id, { role: b.role, email: u.email });

  res.status(201).json({
    user: {
      id: String(u._id),
      email: u.email,
      role: u.role,
      displayName: u.displayName,
      status: u.status,
      permissions: u.permissions,
      modulePermissions: (u as any).modulePermissions,
      employeeId: u.employeeId ? String(u.employeeId) : null,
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
    const emp = await Employee.findById(b.existingEmployeeId);
    if (!emp || emp.status === 'Exited') throw notFound('Active employee');

    const prevRole = emp.role;
    emp.role = b.role;
    if (b.dept) emp.dept = b.dept;
    if (b.designation) emp.designation = b.designation;
    if (b.managerId !== undefined) emp.managerId = (b.managerId || null) as any;
    await emp.save();

    let u = await User.findOne({ $or: [{ employeeId: emp._id }, { email: emp.email.toLowerCase() }] });
    let setupUrl: string | undefined;
    let delivery: string | undefined;
    let expiresInDays: number | undefined;

    if (u) {
      if (String(u._id) === String(c.userId)) {
        throw forbidden('You cannot modify your own role or permissions.');
      }
      u.role = b.role;
      u.employeeId = emp._id;
      u.displayName = emp.name;
      if (b.role === 'hr') {
        if (b.modulePermissions) (u as any).modulePermissions = b.modulePermissions;
        if (b.isSuperAdmin) u.permissions = Array.from(new Set([...(u.permissions || []), 'super_admin']));
      } else {
        (u as any).modulePermissions = undefined;
        u.permissions = [];
      }
      await u.save();
    } else {
      const perms = b.role === 'hr' && b.isSuperAdmin ? ['super_admin'] : [];
      u = await User.create({
        email: emp.email.toLowerCase(),
        displayName: emp.name,
        role: b.role,
        employeeId: emp._id,
        status: 'invited',
        permissions: perms,
        ...(b.role === 'hr' && b.modulePermissions ? { modulePermissions: b.modulePermissions } : {}),
      });
      const inv = await createInvite(u._id);
      const sendRes = await sendUserInvitation({ to: u.email, name: u.displayName, setupUrl: inv.url, isReset: false });
      setupUrl = inv.url;
      expiresInDays = inv.expiresInDays;
      delivery = sendRes.note || (sendRes.ok ? `Invitation emailed to ${u.email}` : 'Setup link generated. Share with user.');
    }

    await audit(req, 'Employee linked to role account', 'User', u._id, {
      employeeCode: emp.code,
      previousRole: prevRole,
      newRole: b.role,
    });

    return res.status(200).json({
      employee: { id: String(emp._id), code: emp.code, name: emp.name, email: emp.email, role: emp.role },
      user: {
        id: String(u._id),
        email: u.email,
        role: u.role,
        displayName: u.displayName,
        status: u.status,
        permissions: u.permissions,
        modulePermissions: (u as any).modulePermissions,
        employeeId: String(emp._id),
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
  const [dupEmp, dupUser, settings] = await Promise.all([
    Employee.exists({ email: normalizedEmail }),
    User.exists({ email: normalizedEmail }),
    getSettings(),
  ]);
  if (dupEmp || dupUser) {
    throw conflict('An employee or user account with this email address already exists. Link the existing employee instead.');
  }

  const dept = b.dept?.trim() || settings.departments[0] || 'Engineering';
  const state = b.state?.trim() || settings.workStates[0] || 'Tamil Nadu';
  const designation = b.designation?.trim() || (b.role === 'manager' ? 'Manager' : b.role === 'hr' ? 'HR Administrator' : 'Associate');
  const doj = b.doj || todayIST();

  const { emp, user } = await withTxn((session) =>
    createEmployeeRecords(
      req,
      {
        name: b.name!.trim(),
        email: normalizedEmail,
        phone: b.phone || '',
        doj,
        dept,
        designation,
        managerId: b.managerId || null,
        role: b.role,
        state,
        workLocationId: b.workLocationId || null,
        ctcPaise: Math.round((b.ctc || 0) * 100),
        createLogin: b.createLogin,
      },
      session,
    ),
  );

  if (b.employmentType && b.employmentType !== 'Full-Time') {
    await Employee.updateOne({ _id: emp._id }, { $set: { employmentType: b.employmentType } });
  }

  let setupUrl: string | undefined;
  let delivery: string | undefined;
  let expiresInDays: number | undefined;

  if (user) {
    if (b.role === 'hr') {
      const update: any = {};
      if (b.modulePermissions) update.modulePermissions = b.modulePermissions;
      if (b.isSuperAdmin) update.permissions = ['super_admin'];
      if (Object.keys(update).length) {
        await User.updateOne({ _id: user._id }, { $set: update });
      }
    }
    const inv = await createInvite(user._id);
    const sendRes = await sendUserInvitation({ to: user.email, name: user.displayName, setupUrl: inv.url, isReset: false });
    setupUrl = inv.url;
    expiresInDays = inv.expiresInDays;
    delivery = sendRes.note || (sendRes.ok ? `Invitation emailed to ${user.email}` : 'Setup link generated. Share with user.');
  }

  await audit(req, 'User provisioned', 'Employee', emp._id, {
    code: emp.code,
    role: b.role,
    createLogin: b.createLogin,
  });

  res.status(201).json({
    employee: { id: String(emp._id), code: emp.code, name: emp.name, email: emp.email, role: emp.role },
    user: user
      ? {
        id: String(user._id),
        email: user.email,
        role: user.role,
        displayName: user.displayName,
        status: user.status,
        employeeId: String(emp._id),
      }
      : null,
    setupUrl,
    expiresInDays,
    delivery,
  });
};

/** GET /api/v1/users/ */
export const getRoot: RequestHandler = async (req, res) => {
  const q = parse(
    z.object({
      q: z.string().optional(),
      role: z.enum(['employee', 'manager', 'hr']).optional(),
      status: z.enum(['Active', 'invited', 'disabled']).optional(),
    }),
    req.query
  );

  const filter: any = {};
  if (q.role) filter.role = q.role;
  if (q.status) filter.status = q.status;
  if (q.q && q.q.trim()) {
    const escaped = q.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { displayName: { $regex: escaped, $options: 'i' } },
      { email: { $regex: escaped, $options: 'i' } },
    ];
  }

  const users = await User.find(filter, { passwordHash: 0, invite: 0 })
    .populate('employeeId', 'code dept designation phone doj employmentType workLocationId managerId status')
    .sort({ createdAt: -1 })
    .limit(1000)
    .lean();
  res.json({
    items: users.map((u: any) => {
      const emp = u.employeeId && typeof u.employeeId === 'object' ? u.employeeId : null;
      return {
        id: String(u._id),
        email: u.email,
        role: u.role,
        displayName: u.displayName,
        status: u.status,
        permissions: u.permissions || [],
        modulePermissions: u.modulePermissions,
        isSuperAdmin: u.role === 'hr' && ((u.permissions || []).includes('super_admin') || u.modulePermissions === undefined),
        employeeId: emp ? String(emp._id) : (u.employeeId ? String(u.employeeId) : null),
        employee: emp
          ? {
            id: String(emp._id),
            code: emp.code,
            dept: emp.dept,
            designation: emp.designation,
            phone: emp.phone || '',
            doj: emp.doj || '',
            employmentType: emp.employmentType || 'Full-time',
            workLocationId: emp.workLocationId ? String(emp.workLocationId) : '',
            managerId: emp.managerId ? String(emp.managerId) : '',
            status: emp.status,
          }
          : null,
        lastLoginAt: u.lastLoginAt,
      };
    }),
  });
};

/** POST /api/v1/users/:id/invite */
export const postByIdInvite: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const u = await User.findById(id);
  if (!u) throw notFound('User');
  if (u.status === 'disabled') throw badRequest('Enable the account before sending a new setup link.');
  const inv = await createInvite(u._id);
  const isReset = u.status === 'active';
  if (isReset) {
    // A reset: invalidate the old password and all sessions.
    u.passwordHash = null;
    u.status = 'invited';
    await u.save();
    await revokeAllSessions(u._id);
  }
  const sendRes = await sendUserInvitation({
    to: u.email,
    name: u.displayName,
    setupUrl: inv.url,
    isReset,
  });
  await audit(req, isReset ? 'Password reset initiated' : 'Setup link issued', 'User', u._id, {});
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
    req.body
  );
  const isSelfAccount = String(c.userId) === id;
  if (isSelfAccount && (b.status === 'disabled' || b.role || b.permissions || b.modulePermissions !== undefined)) {
    throw forbidden('You cannot disable your own account or change your own role or permissions.');
  }
  const u = await User.findById(id);
  if (!u) throw notFound('User');

  if ((b.role === 'hr' || b.modulePermissions !== undefined || b.permissions?.includes('super_admin')) && !c.isSuperAdmin) {
    throw forbidden('Only a Super Admin can configure HR Admin roles or permissions.');
  }

  // Last enabled admin protection
  if ((b.status === 'disabled' || (b.role && b.role !== 'hr')) && u.role === 'hr') {
    const activeAdmins = await User.countDocuments({ role: 'hr', status: { $ne: 'disabled' }, _id: { $ne: u._id } });
    if (activeAdmins === 0) {
      throw badRequest('Cannot disable or demote the last active HR administrator account.');
    }
  }

  if (b.status === 'active' && !u.passwordHash) throw badRequest('This account has no password yet; issue a setup link instead.');
  if (b.status) u.status = b.status;
  if (b.displayName) u.displayName = b.displayName.trim();
  if (b.role) u.role = b.role;
  if (b.permissions) {
    if (u.role !== 'hr') throw badRequest('Special HR capabilities can only be granted to HR accounts.');
    u.permissions = b.permissions;
  }
  if (b.modulePermissions !== undefined) {
    if (u.role !== 'hr') throw badRequest('Module permissions can only be configured for HR Admin accounts.');
    (u as any).modulePermissions = b.modulePermissions === null ? undefined : b.modulePermissions;
    u.markModified('modulePermissions');
  }
  await u.save();

  if (u.employeeId && (b.role || b.displayName || b.dept || b.designation || b.phone !== undefined || b.managerId !== undefined)) {
    const empPatch: any = {};
    if (b.role) empPatch.role = b.role;
    if (b.displayName) empPatch.name = b.displayName.trim();
    if (b.dept) empPatch.dept = b.dept;
    if (b.designation) empPatch.designation = b.designation;
    if (b.phone !== undefined) empPatch.phone = b.phone;
    if (b.managerId !== undefined) empPatch.managerId = b.managerId || null;
    if (Object.keys(empPatch).length) {
      await Employee.updateOne({ _id: u.employeeId }, { $set: empPatch });
    }
  }

  if (b.status === 'disabled') await revokeAllSessions(u._id);
  await audit(req, 'Account updated', 'User', u._id, b);
  res.json({ ok: true });
};
