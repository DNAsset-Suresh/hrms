import type { RequestHandler } from 'express';
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import {
  auditEvents,
  employeeDocuments,
  employeeProfileChangeRequests,
  employees,
  sessions,
  users,
  workLocations,
} from '../db/schema/index.js';
import { EMP_STATUS, EMPLOYMENT_TYPES } from '../db/schema/common.js';
import { escapeLike, fromDbDate, toDbDate, withIds } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { assertCanView, isHR, isSelf, serializeEmployee, visibleEmployeeIds } from '../services/access.js';
import { audit } from '../services/audit.js';
import { createInvite, verifyPassword } from '../services/auth.js';
import { ctcAt, revisionsByEmployee } from '../services/compensation.js';
import { createEmployeeRecords, deleteEmployeeRecords, validateEmployeeRules } from '../services/employees.js';
import { withTxn } from '../services/txn.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { BANK_RE, IFSC_RE, dateStr, objectId, pageQuery, parse, str, z } from '../validators/common.js';
import {
  changeRequestSchema,
  createSchema,
  decideChangeRequestSchema,
  documentUploadSchema,
  photoUploadSchema,
  selfProfileSchema,
  updateSchema,
} from '../validators/employees.validators.js';

async function withCurrentCtc<T extends { id: string; ctcPaise: number }>(items: T[]) {
  if (!items.length) return items;
  const revs = await revisionsByEmployee(items.map((e) => e.id));
  const t = todayIST();
  for (const e of items) e.ctcPaise = ctcAt(e.ctcPaise, revs.get(e.id) || [], t);
  return items;
}

async function fetchChangeRequestsMap(employeeIds: string[]) {
  if (!employeeIds.length) return new Map<string, (typeof employeeProfileChangeRequests.$inferSelect)[]>();
  const db = getDb();
  const rows = await db
    .select()
    .from(employeeProfileChangeRequests)
    .where(inArray(employeeProfileChangeRequests.employeeId, employeeIds))
    .orderBy(asc(employeeProfileChangeRequests.requestedAt));
  const map = new Map<string, (typeof employeeProfileChangeRequests.$inferSelect)[]>();
  for (const r of rows) {
    const list = map.get(r.employeeId) || [];
    list.push(r);
    map.set(r.employeeId, list);
  }
  return map;
}

/** GET /api/v1/employees/ */
export const getRoot: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (c.role === 'employee') throw forbidden('The employee directory is available to HR and managers.');
  const q = parse(
    pageQuery.extend({
      q: str(80).optional(),
      dept: str(80).optional(),
      status: z.enum([...EMP_STATUS, 'Current', 'All']).optional(),
      employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
      workLocationId: objectId.optional(),
      managerId: objectId.optional(),
      loginAccess: z.enum(['active', 'invited', 'disabled', 'none']).optional(),
      dojFrom: dateStr.optional(),
      dojTo: dateStr.optional(),
      sort: z.enum(['name', 'code', 'doj', 'dept']).optional(),
    }),
    req.query,
  );
  const ids = await visibleEmployeeIds(c);
  const conds = [];
  if (ids !== null) {
    if (!ids.length) return res.json({ items: [], total: 0, page: q.page, limit: q.limit });
    conds.push(inArray(employees.id, ids));
  }
  if (q.dept) conds.push(eq(employees.dept, q.dept));
  if (q.employmentType) conds.push(eq(employees.employmentType, q.employmentType));
  if (q.workLocationId) conds.push(eq(employees.workLocationId, q.workLocationId));
  if (q.managerId) conds.push(eq(employees.managerId, q.managerId));
  if (q.dojFrom) conds.push(gte(employees.doj, q.dojFrom));
  if (q.dojTo) conds.push(lte(employees.doj, q.dojTo));
  if (q.status === 'Current' || !q.status) conds.push(notInArray(employees.status, ['Exited', 'Inactive']));
  else if (q.status !== 'All') conds.push(eq(employees.status, q.status));

  if (q.loginAccess) {
    const userRowsAll = await db
      .select({ employeeId: users.employeeId, status: users.status })
      .from(users)
      .where(isNotNull(users.employeeId));
    const linkedIds = userRowsAll.map((u) => u.employeeId!).filter(Boolean);
    if (q.loginAccess === 'none') {
      if (linkedIds.length) conds.push(notInArray(employees.id, linkedIds));
    } else {
      const matchedIds = userRowsAll.filter((u) => u.status === q.loginAccess).map((u) => u.employeeId!).filter(Boolean);
      if (!matchedIds.length) return res.json({ items: [], total: 0, page: q.page, limit: q.limit });
      conds.push(inArray(employees.id, matchedIds));
    }
  }

  if (q.q) {
    const pattern = `%${escapeLike(q.q)}%`;
    conds.push(or(ilike(employees.name, pattern), ilike(employees.email, pattern), ilike(employees.code, pattern), ilike(employees.designation, pattern)));
  }

  const whereClause = conds.length ? and(...conds) : undefined;
  const orderCols =
    q.sort === 'name'
      ? [asc(employees.name)]
      : q.sort === 'doj'
        ? [desc(employees.doj)]
        : q.sort === 'dept'
          ? [asc(employees.dept), asc(employees.name)]
          : [asc(employees.code)];

  const [items, totalRows] = await Promise.all([
    db
      .select()
      .from(employees)
      .where(whereClause)
      .orderBy(...orderCols)
      .offset((q.page - 1) * q.limit)
      .limit(q.limit),
    db.select({ count: sql<number>`count(*)::int` }).from(employees).where(whereClause),
  ]);

  const total = totalRows[0]?.count ?? 0;
  await withCurrentCtc(items);
  const itemIds = items.map((e) => e.id);
  const [userRows, crMap] = await Promise.all([
    itemIds.length ? db.select({ employeeId: users.employeeId, status: users.status }).from(users).where(inArray(users.employeeId, itemIds)) : [],
    fetchChangeRequestsMap(itemIds),
  ]);
  const loginMap = new Map(userRows.map((u) => [String(u.employeeId), u.status]));
  res.json({
    items: items.map((e) => ({
      ...serializeEmployee(e, c, { changeRequests: crMap.get(e.id) || [] }),
      loginStatus: loginMap.get(e.id) || 'none',
    })),
    total,
    page: q.page,
    limit: q.limit,
  });
};

/** Minimal list for pickers. Managers see their team; HR sees everyone.
 * GET /api/v1/employees/options
 */
export const getOptions: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const ids = await visibleEmployeeIds(c);
  if (ids !== null && !ids.length) return res.json({ items: [] });
  const conds = [ne(employees.status, 'Exited')];
  if (ids !== null) conds.push(inArray(employees.id, ids));
  const items = await db
    .select({
      id: employees.id,
      code: employees.code,
      name: employees.name,
      dept: employees.dept,
      managerId: employees.managerId,
      role: employees.role,
    })
    .from(employees)
    .where(and(...conds))
    .orderBy(asc(employees.name))
    .limit(2000);
  res.json({
    items: items.map((e) => ({
      id: e.id,
      _id: e.id,
      code: e.code,
      name: e.name,
      dept: e.dept,
      role: e.role,
      managerId: e.managerId ? e.managerId : null,
    })),
  });
};

/** GET /api/v1/employees/me */
export const getMe: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw notFound('Employee');
  const [e] = await db.select().from(employees).where(eq(employees.id, c.employeeId)).limit(1);
  if (!e) throw notFound('Employee');
  await withCurrentCtc([e]);
  const [mgr, wl, user, changeRequests] = await Promise.all([
    e.managerId ? db.select({ id: employees.id, name: employees.name, code: employees.code }).from(employees).where(eq(employees.id, e.managerId)).limit(1).then((r) => r[0] ?? null) : null,
    e.workLocationId
      ? db
          .select({ id: workLocations.id, name: workLocations.name, address: workLocations.address, radiusMeters: workLocations.radiusMeters, active: workLocations.active })
          .from(workLocations)
          .where(eq(workLocations.id, e.workLocationId))
          .limit(1)
          .then((r) => r[0] ?? null)
      : null,
    db
      .select({ id: users.id, status: users.status, role: users.role, permissions: users.permissions, lastLoginAt: users.lastLoginAt })
      .from(users)
      .where(eq(users.employeeId, e.id))
      .limit(1)
      .then((r) => r[0] ?? null),
    db.select().from(employeeProfileChangeRequests).where(eq(employeeProfileChangeRequests.employeeId, e.id)).orderBy(asc(employeeProfileChangeRequests.requestedAt)),
  ]);
  res.json({
    ...serializeEmployee(e, c, { changeRequests }),
    manager: mgr ? { id: mgr.id, name: mgr.name, code: mgr.code } : null,
    workLocation: wl ? { id: wl.id, name: wl.name, address: wl.address, radiusMeters: wl.radiusMeters, active: wl.active } : null,
    account: user ? { id: user.id, status: user.status, role: user.role, permissions: user.permissions ?? [], lastLoginAt: user.lastLoginAt || null } : undefined,
  });
};

/** PATCH /api/v1/employees/me/profile */
export const patchMeProfile: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw notFound('Employee');
  const b = parse(selfProfileSchema, req.body);
  const [e] = await db.select().from(employees).where(eq(employees.id, c.employeeId)).limit(1);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  const patch: Partial<typeof employees.$inferInsert> = { updatedAt: new Date() };
  if (b.phone !== undefined) patch.phone = b.phone;
  if (b.personalEmail !== undefined) patch.personalEmail = b.personalEmail;
  if (b.address !== undefined) patch.address = b.address;
  if (b.emergencyContact !== undefined) {
    if (b.emergencyContact.name !== undefined) patch.emergencyContactName = b.emergencyContact.name;
    if (b.emergencyContact.relation !== undefined) patch.emergencyContactRelation = b.emergencyContact.relation;
    if (b.emergencyContact.phone !== undefined) patch.emergencyContactPhone = b.emergencyContact.phone;
  }
  const [updated] = await db.update(employees).set(patch).where(eq(employees.id, e.id)).returning();
  const changeRequests = await db.select().from(employeeProfileChangeRequests).where(eq(employeeProfileChangeRequests.employeeId, e.id));
  await audit(req, 'Profile updated', 'Employee', e.id, { fields: Object.keys(b) });
  res.json(serializeEmployee(updated, c, { changeRequests }));
};

/** Bank details change requires re-entering the password; the change is audited without values.
 * PUT /api/v1/employees/me/bank
 */
export const putMeBank: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw notFound('Employee');
  const b = parse(
    z.object({
      bankAccount: z.string().trim().regex(BANK_RE, 'Bank account number must be 9 to 18 digits.'),
      ifsc: z.string().trim().toUpperCase().regex(IFSC_RE, 'IFSC must look like HDFC0001234.'),
      password: z.string().max(200),
    }),
    req.body,
  );
  const [u] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, c.userId)).limit(1);
  if (!u?.passwordHash || !(await verifyPassword(u.passwordHash, b.password))) throw badRequest('Password is incorrect.');
  await db.update(employees).set({ bankAccount: b.bankAccount, ifsc: b.ifsc, updatedAt: new Date() }).where(eq(employees.id, c.employeeId));
  await audit(req, 'Bank details changed', 'Employee', c.employeeId, {});
  res.json({ ok: true, message: 'Bank details updated. Payroll uses them from the next calculation.' });
};

/** GET /api/v1/employees/:id */
export const getById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  await assertCanView(c, id);
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  await withCurrentCtc([e]);
  const [mgr, wl, user, changeRequests] = await Promise.all([
    e.managerId ? db.select({ id: employees.id, name: employees.name, code: employees.code }).from(employees).where(eq(employees.id, e.managerId)).limit(1).then((r) => r[0] ?? null) : null,
    e.workLocationId
      ? db
          .select({ id: workLocations.id, name: workLocations.name, address: workLocations.address, radiusMeters: workLocations.radiusMeters, active: workLocations.active })
          .from(workLocations)
          .where(eq(workLocations.id, e.workLocationId))
          .limit(1)
          .then((r) => r[0] ?? null)
      : null,
    isHR(c) || isSelf(c, e.id)
      ? db
          .select({ id: users.id, status: users.status, email: users.email, role: users.role, permissions: users.permissions, lastLoginAt: users.lastLoginAt })
          .from(users)
          .where(eq(users.employeeId, e.id))
          .limit(1)
          .then((r) => r[0] ?? null)
      : null,
    isHR(c) || isSelf(c, e.id)
      ? db.select().from(employeeProfileChangeRequests).where(eq(employeeProfileChangeRequests.employeeId, e.id)).orderBy(asc(employeeProfileChangeRequests.requestedAt))
      : [],
  ]);
  res.json({
    ...serializeEmployee(e, c, { changeRequests }),
    manager: mgr ? { id: mgr.id, name: mgr.name, code: mgr.code } : null,
    workLocation: wl ? { id: wl.id, name: wl.name, address: wl.address, radiusMeters: wl.radiusMeters, active: wl.active } : null,
    account: user ? { id: user.id, status: user.status, role: user.role, permissions: user.permissions ?? [], lastLoginAt: user.lastLoginAt || null } : undefined,
  });
};

/** Full identifiers for HR or the employee themself. Every reveal is audited.
 * POST /api/v1/employees/:id/reveal
 */
export const postByIdReveal: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw notFound('Employee');
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  await audit(req, 'Sensitive identifiers viewed', 'Employee', id, {});
  const s = serializeEmployee(e, c, { reveal: true }) as any;
  res.json({ pan: s.pan, uan: s.uan, esic: s.esic, bankAccount: s.bankAccount, ifsc: s.ifsc });
};

/** POST /api/v1/employees/ */
export const postRoot: RequestHandler = async (req, res) => {
  const b = parse(createSchema, req.body);
  const { ctc, ...rest } = b;
  const { emp, user } = await withTxn((tx) => createEmployeeRecords(req, { ...(rest as any), ctcPaise: ctc, managerId: rest.managerId || null }, tx));
  if (!user) {
    return res.status(201).json({
      employee: serializeEmployee(emp, ctx(req)),
      setupUrl: null,
      delivery: 'Employee record created without login access. HR can activate login later from the Employee Profile.',
    });
  }
  const inv = await createInvite(user.id);
  res.status(201).json({
    employee: serializeEmployee(emp, ctx(req)),
    setupUrl: inv.url,
    delivery: 'Not emailed. Share the one-time setup link with the employee through a trusted channel.',
  });
};

/** PATCH /api/v1/employees/:id */
export const patchById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(updateSchema.extend({ version: z.number().int().optional() }), req.body);
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  if (b.version !== undefined && b.version !== e.version) {
    throw badRequest('This record changed since you opened it. Reload and try again.');
  }
  if (b.code !== undefined) {
    const normalizedCode = b.code.trim().toUpperCase();
    if (normalizedCode !== e.code) {
      const [dup] = await db.select({ id: employees.id }).from(employees).where(and(ne(employees.id, id), eq(employees.code, normalizedCode))).limit(1);
      if (dup) throw badRequest(`Employee ID ${normalizedCode} is already in use.`);
    }
    b.code = normalizedCode;
  }
  await validateEmployeeRules({ ...b, doj: e.doj, dob: b.dob ?? e.dob ?? undefined, managerId: b.managerId || undefined } as any, id);
  const { version: _v, ...fields } = b;
  const patch: Partial<typeof employees.$inferInsert> = { updatedAt: new Date(), version: e.version + 1 };
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (k === 'managerId' || k === 'workLocationId') (patch as any)[k] = v || null;
    else if (k === 'dob' || k === 'probationEndDate' || k === 'confirmationDate' || k === 'lwd') (patch as any)[k] = toDbDate(v as string);
    else if (k === 'email' && typeof v === 'string') (patch as any)[k] = v.trim().toLowerCase();
    else (patch as any)[k] = v;
  }
  const whereCond = b.version !== undefined ? and(eq(employees.id, id), eq(employees.version, b.version)) : eq(employees.id, id);
  const [updated] = await db.update(employees).set(patch).where(whereCond).returning();
  if (!updated) throw badRequest('This record changed since you opened it. Reload and try again.');

  if (b.role || b.email || b.name) {
    const uPatch: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
    if (b.role) uPatch.role = b.role;
    if (b.email) uPatch.email = b.email.trim().toLowerCase();
    if (b.name) uPatch.displayName = b.name;
    await db.update(users).set(uPatch).where(eq(users.employeeId, e.id));
  }
  const changeRequests = await db.select().from(employeeProfileChangeRequests).where(eq(employeeProfileChangeRequests.employeeId, e.id));
  await audit(req, 'Employee updated', 'Employee', e.id, { fields: Object.keys(fields) });
  res.json(serializeEmployee(updated, ctx(req), { changeRequests }));
};

/** DELETE /api/v1/employees/:id */
export const deleteById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (isSelf(c, id)) throw badRequest('You cannot delete your own employee record.');
  const result = await withTxn((tx) => deleteEmployeeRecords(req, id, tx));
  res.json(result);
};

/** PUT /api/v1/employees/:id/photo */
export const putPhoto: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('You can only update your own profile photo.');
  const b = parse(photoUploadSchema, req.body);
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.dataUrl)) {
    throw badRequest('Profile photo must be a valid JPEG, PNG, or WebP image.');
  }
  const [e] = await db.select({ id: employees.id, status: employees.status }).from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  await db.update(employees).set({ profilePhoto: b.dataUrl, updatedAt: new Date() }).where(eq(employees.id, id));
  await audit(req, 'Profile photo updated', 'Employee', id, {});
  res.json({ ok: true, profilePhoto: b.dataUrl });
};

/** DELETE /api/v1/employees/:id/photo */
export const deletePhoto: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('You can only remove your own profile photo.');
  const [e] = await db.select({ id: employees.id, status: employees.status }).from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  await db.update(employees).set({ profilePhoto: '', updatedAt: new Date() }).where(eq(employees.id, id));
  await audit(req, 'Profile photo removed', 'Employee', id, {});
  res.json({ ok: true });
};

/** GET /api/v1/employees/:id/documents */
export const getDocuments: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('Employee documents are visible only to HR and the employee.');
  const [exists] = await db.select({ id: employees.id }).from(employees).where(eq(employees.id, id)).limit(1);
  if (!exists) throw notFound('Employee');
  const docs = await db
    .select({
      doc: {
        id: employeeDocuments.id,
        employeeId: employeeDocuments.employeeId,
        category: employeeDocuments.category,
        title: employeeDocuments.title,
        filename: employeeDocuments.filename,
        contentType: employeeDocuments.contentType,
        size: employeeDocuments.size,
        expiryDate: employeeDocuments.expiryDate,
        createdAt: employeeDocuments.createdAt,
      },
      uploader: {
        id: users.id,
        displayName: users.displayName,
        role: users.role,
      },
    })
    .from(employeeDocuments)
    .leftJoin(users, eq(employeeDocuments.uploadedBy, users.id))
    .where(eq(employeeDocuments.employeeId, id))
    .orderBy(desc(employeeDocuments.createdAt));
  res.json({
    items: docs.map(({ doc: d, uploader }) => ({
      id: d.id,
      _id: d.id,
      employeeId: d.employeeId,
      category: d.category,
      title: d.title,
      filename: d.filename,
      contentType: d.contentType,
      size: d.size,
      expiryDate: fromDbDate(d.expiryDate),
      uploadedBy: uploader ? { id: uploader.id, name: uploader.displayName, role: uploader.role } : null,
      createdAt: d.createdAt,
    })),
  });
};

/** POST /api/v1/employees/:id/documents */
export const postDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('You can only upload documents to your own profile.');
  const b = parse(documentUploadSchema, req.body);
  if (!isHR(c) && b.category === 'Offer Letter') {
    throw forbidden('Only HR can upload Offer Letters.');
  }
  const [emp] = await db.select({ status: employees.status }).from(employees).where(eq(employees.id, id)).limit(1);
  if (!emp) throw notFound('Employee');
  if (emp.status === 'Exited') throw badRequest('Exited employee records are read-only.');

  const buf = Buffer.from(b.dataBase64, 'base64');
  const [doc] = await db
    .insert(employeeDocuments)
    .values({
      employeeId: id,
      category: b.category,
      title: b.title,
      filename: b.filename,
      contentType: b.contentType,
      size: b.size,
      data: buf,
      expiryDate: toDbDate(b.expiryDate),
      uploadedBy: c.userId,
    })
    .returning({
      id: employeeDocuments.id,
      employeeId: employeeDocuments.employeeId,
      category: employeeDocuments.category,
      title: employeeDocuments.title,
      filename: employeeDocuments.filename,
      contentType: employeeDocuments.contentType,
      size: employeeDocuments.size,
      expiryDate: employeeDocuments.expiryDate,
      createdAt: employeeDocuments.createdAt,
    });
  await audit(req, 'Employee document uploaded', 'EmployeeDocument', doc.id, { employeeId: id, category: b.category, title: b.title });
  res.status(201).json({
    id: doc.id,
    _id: doc.id,
    employeeId: doc.employeeId,
    category: doc.category,
    title: doc.title,
    filename: doc.filename,
    contentType: doc.contentType,
    size: doc.size,
    expiryDate: fromDbDate(doc.expiryDate),
    createdAt: doc.createdAt,
  });
};

/** GET /api/v1/employees/:id/documents/:docId/download */
export const getDocumentDownload: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const docId = parse(objectId, req.params.docId);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('Employee documents are visible only to HR and the employee.');
  const [doc] = await db
    .select()
    .from(employeeDocuments)
    .where(and(eq(employeeDocuments.id, docId), eq(employeeDocuments.employeeId, id)))
    .limit(1);
  if (!doc) throw notFound('Document');
  await audit(req, 'Employee document downloaded', 'EmployeeDocument', doc.id, { employeeId: id, category: doc.category });
  res.json({
    id: doc.id,
    filename: doc.filename,
    contentType: doc.contentType,
    dataBase64: doc.data ? doc.data.toString('base64') : '',
  });
};

/** DELETE /api/v1/employees/:id/documents/:docId */
export const deleteDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const docId = parse(objectId, req.params.docId);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('You cannot delete this document.');
  const [doc] = await db
    .select()
    .from(employeeDocuments)
    .where(and(eq(employeeDocuments.id, docId), eq(employeeDocuments.employeeId, id)))
    .limit(1);
  if (!doc) throw notFound('Document');
  if (!isHR(c)) {
    if (doc.category === 'Offer Letter' || String(doc.uploadedBy) !== String(c.userId)) {
      throw forbidden('Only HR can delete this document.');
    }
  }
  await db.delete(employeeDocuments).where(eq(employeeDocuments.id, doc.id));
  await audit(req, 'Employee document deleted', 'EmployeeDocument', doc.id, { employeeId: id, category: doc.category, title: doc.title });
  res.json({ ok: true, id: docId });
};

/** PATCH /api/v1/employees/:id/tax-profile */
export const patchTaxProfile: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('You can only update your own tax declaration.');
  const b = parse(
    z.object({
      regime: z.enum(['New', 'Old']),
      declaredDeductionsRupees: z.number().min(0).max(50_00_000).optional(),
      notes: str(300).optional(),
    }),
    req.body,
  );
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  const [updated] = await db
    .update(employees)
    .set({
      taxRegime: b.regime,
      taxDeclaredDeductionsPaise: Math.round((b.declaredDeductionsRupees || 0) * 100),
      taxNotes: b.notes || '',
      updatedAt: new Date(),
    })
    .where(eq(employees.id, id))
    .returning();
  const changeRequests = await db.select().from(employeeProfileChangeRequests).where(eq(employeeProfileChangeRequests.employeeId, id));
  await audit(req, 'Tax profile updated', 'Employee', id, { regime: b.regime });
  res.json(serializeEmployee(updated, c, { changeRequests }));
};

/** POST /api/v1/employees/:id/activate-account */
export const postActivateAccount: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited' || e.status === 'Inactive') {
    throw badRequest('Reactivate the employee before activating their login account.');
  }
  let [u] = await db.select().from(users).where(eq(users.employeeId, e.id)).limit(1);
  if (!u) {
    [u] = await db
      .insert(users)
      .values({ email: e.email, role: e.role, employeeId: e.id, displayName: e.name, status: 'invited' })
      .returning();
    const inv = await createInvite(u.id);
    await audit(req, 'Login account created for employee', 'Employee', e.id, { userId: u.id });
    return res.status(201).json({ ok: true, status: u.status, setupUrl: inv.url });
  }
  if (u.status === 'disabled') {
    const nextStatus = u.passwordHash ? 'active' : 'invited';
    [u] = await db.update(users).set({ status: nextStatus, updatedAt: new Date() }).where(eq(users.id, u.id)).returning();
    await audit(req, 'Login account reactivated', 'Employee', e.id, { userId: u.id });
  }
  if (!u.passwordHash) {
    const inv = await createInvite(u.id);
    return res.json({ ok: true, status: u.status, setupUrl: inv.url });
  }
  res.json({ ok: true, status: u.status, setupUrl: null });
};

/** POST /api/v1/employees/:id/deactivate */
export const postDeactivate: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (isSelf(c, id)) throw badRequest('You cannot deactivate your own employee record.');
  const b = parse(z.object({ reason: str(300).optional() }), req.body);
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records cannot be modified.');
  const [updated] = await db
    .update(employees)
    .set({
      status: 'Inactive',
      deactivatedAt: new Date(),
      deactivationReason: b.reason || '',
      updatedAt: new Date(),
    })
    .where(eq(employees.id, id))
    .returning();
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.employeeId, id)).limit(1);
  if (u) {
    await db.update(users).set({ status: 'disabled', updatedAt: new Date() }).where(eq(users.id, u.id));
    await db.delete(sessions).where(eq(sessions.userId, u.id));
  }
  const changeRequests = await db.select().from(employeeProfileChangeRequests).where(eq(employeeProfileChangeRequests.employeeId, id));
  await audit(req, 'Employee deactivated', 'Employee', id, { reason: b.reason || '' });
  res.json(serializeEmployee(updated, c, { changeRequests }));
};

/** POST /api/v1/employees/:id/reactivate */
export const postReactivate: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ status: z.enum(['Active', 'On Probation']).default('Active') }), req.body);
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records cannot be reactivated.');
  const [updated] = await db
    .update(employees)
    .set({ status: b.status, deactivatedAt: null, deactivationReason: '', updatedAt: new Date() })
    .where(eq(employees.id, id))
    .returning();
  const [u] = await db.select({ id: users.id, status: users.status, passwordHash: users.passwordHash }).from(users).where(eq(users.employeeId, id)).limit(1);
  if (u && u.status === 'disabled') {
    await db
      .update(users)
      .set({ status: u.passwordHash ? 'active' : 'invited', updatedAt: new Date() })
      .where(eq(users.id, u.id));
  }
  const changeRequests = await db.select().from(employeeProfileChangeRequests).where(eq(employeeProfileChangeRequests.employeeId, id));
  await audit(req, 'Employee reactivated', 'Employee', id, { status: b.status });
  res.json(serializeEmployee(updated, c, { changeRequests }));
};

/** GET /api/v1/employees/:id/history */
export const getHistory: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('Profile change history is visible only to HR and the employee.');
  const [exists] = await db.select({ id: employees.id }).from(employees).where(eq(employees.id, id)).limit(1);
  if (!exists) throw notFound('Employee');
  const events = await db
    .select()
    .from(auditEvents)
    .where(
      or(
        and(eq(auditEvents.entity, 'Employee'), eq(auditEvents.entityId, id)),
        and(eq(auditEvents.entity, 'EmployeeDocument'), sql`${auditEvents.detail}->>'employeeId' = ${id}`),
      ),
    )
    .orderBy(desc(auditEvents.at))
    .limit(100);
  res.json({ items: withIds(events) });
};

const FIELD_LABELS: Record<string, string> = {
  name: 'Full name',
  dob: 'Date of birth',
  gender: 'Gender',
  email: 'Official email',
  pan: 'PAN',
  uan: 'UAN',
  esic: 'ESI IP',
};

/** POST /api/v1/employees/:id/change-requests */
export const postChangeRequest: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  if (!isSelf(c, id)) throw forbidden('Only the employee can submit a self-service change request.');
  const b = parse(changeRequestSchema, req.body);
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited' || e.status === 'Inactive') throw badRequest('Inactive or exited records cannot be edited.');
  const currentValue = String((e as any)[b.field] ?? '');
  await db.insert(employeeProfileChangeRequests).values({
    employeeId: e.id,
    field: b.field,
    label: FIELD_LABELS[b.field] || b.field,
    currentValue: ['pan', 'uan', 'esic'].includes(b.field) ? '' : currentValue,
    requestedValue: b.requestedValue,
    reason: b.reason,
    status: 'Pending',
  });
  const changeRequests = await db
    .select()
    .from(employeeProfileChangeRequests)
    .where(eq(employeeProfileChangeRequests.employeeId, e.id))
    .orderBy(asc(employeeProfileChangeRequests.requestedAt));
  await audit(req, 'Profile change requested', 'Employee', e.id, { field: b.field });
  res.status(201).json(serializeEmployee(e, c, { changeRequests }));
};

/** POST /api/v1/employees/:id/change-requests/:reqId/decide */
export const postDecideChangeRequest: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const reqId = parse(objectId, req.params.reqId);
  const b = parse(decideChangeRequestSchema, req.body);
  const [e] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!e) throw notFound('Employee');
  const [item] = await db
    .select()
    .from(employeeProfileChangeRequests)
    .where(and(eq(employeeProfileChangeRequests.id, reqId), eq(employeeProfileChangeRequests.employeeId, id)))
    .limit(1);
  if (!item) throw notFound('Change request');
  if (item.status !== 'Pending') throw badRequest('This change request has already been decided.');
  const nextStatus = b.decision === 'approve' ? 'Approved' : 'Rejected';
  await db
    .update(employeeProfileChangeRequests)
    .set({
      status: nextStatus,
      decidedAt: new Date(),
      decidedBy: c.displayName,
      decisionNote: b.note || '',
    })
    .where(eq(employeeProfileChangeRequests.id, item.id));

  let updatedEmp = e;
  if (b.decision === 'approve') {
    const patch: Partial<typeof employees.$inferInsert> = { updatedAt: new Date() };
    if (item.field === 'dob') patch.dob = toDbDate(item.requestedValue);
    else if (item.field === 'email') patch.email = item.requestedValue.toLowerCase();
    else (patch as any)[item.field] = item.requestedValue;
    [updatedEmp] = await db.update(employees).set(patch).where(eq(employees.id, e.id)).returning();

    if (item.field === 'email' || item.field === 'name') {
      await db
        .update(users)
        .set(item.field === 'email' ? { email: item.requestedValue.toLowerCase(), updatedAt: new Date() } : { displayName: item.requestedValue, updatedAt: new Date() })
        .where(eq(users.employeeId, e.id));
    }
  }
  const changeRequests = await db
    .select()
    .from(employeeProfileChangeRequests)
    .where(eq(employeeProfileChangeRequests.employeeId, e.id))
    .orderBy(asc(employeeProfileChangeRequests.requestedAt));
  await audit(req, `Profile change request ${nextStatus.toLowerCase()}`, 'Employee', e.id, { field: item.field });
  res.json(serializeEmployee(updatedEmp, c, { changeRequests }));
};
