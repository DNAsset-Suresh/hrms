import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { AuditEvent, Employee, EmployeeDocument, Session, User, WorkLocation } from '../models/index.js';
import { EMP_STATUS, EMPLOYMENT_TYPES } from '../models/people.js';
import { assertCanView, isHR, isSelf, serializeEmployee, visibleEmployeeIds } from '../services/access.js';
import { audit } from '../services/audit.js';
import { createInvite, verifyPassword } from '../services/auth.js';
import { ctcAt, revisionsByEmployee } from '../services/compensation.js';
import { createEmployeeRecords, deleteEmployeeRecords, validateEmployeeRules } from '../services/employees.js';
import { withTxn } from '../services/txn.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { BANK_RE, IFSC_RE, objectId, pageQuery, parse, str, z } from '../validators/common.js';
import { changeRequestSchema, createSchema, decideChangeRequestSchema, documentUploadSchema, photoUploadSchema, selfProfileSchema, updateSchema } from '../validators/employees.validators.js';
import { dateStr } from '../validators/common.js';

async function withCurrentCtc(items: any[]) {
  const revs = await revisionsByEmployee(items.map((e) => e._id));
  const t = todayIST();
  for (const e of items) e.ctcPaise = ctcAt(e.ctcPaise, revs.get(String(e._id)) || [], t);
  return items;
}

const SORTS: Record<string, any> = { name: { name: 1 }, code: { code: 1 }, doj: { doj: -1 }, dept: { dept: 1, name: 1 } };

/** GET /api/v1/employees/ */
export const getRoot: RequestHandler = async (req, res) => {
  const c = ctx(req);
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
  const f: any = ids === null ? {} : { _id: { $in: ids } };
  if (q.dept) f.dept = q.dept;
  if (q.employmentType) f.employmentType = q.employmentType;
  if (q.workLocationId) f.workLocationId = q.workLocationId;
  if (q.managerId) f.managerId = q.managerId;
  if (q.dojFrom || q.dojTo) {
    f.doj = { ...(q.dojFrom ? { $gte: q.dojFrom } : {}), ...(q.dojTo ? { $lte: q.dojTo } : {}) };
  }
  if (q.status === 'Current' || !q.status) f.status = { $nin: ['Exited', 'Inactive'] };
  else if (q.status !== 'All') f.status = q.status;

  if (q.loginAccess) {
    const users = await User.find({ employeeId: { $ne: null } }, { employeeId: 1, status: 1 }).lean();
    if (q.loginAccess === 'none') {
      f._id = f._id ? { ...f._id, $nin: users.map((u) => u.employeeId) } : { $nin: users.map((u) => u.employeeId) };
    } else {
      const matchedIds = users.filter((u) => u.status === q.loginAccess).map((u) => u.employeeId);
      f._id = f._id ? { $in: matchedIds.filter((id) => ids === null || ids.some((v) => String(v) === String(id))) } : { $in: matchedIds };
    }
  }

  if (q.q) {
    const rx = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    f.$or = [{ name: rx }, { email: rx }, { code: rx }, { designation: rx }];
  }
  const [items, total] = await Promise.all([
    Employee.find(f).sort(SORTS[q.sort || 'code']).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    Employee.countDocuments(f),
  ]);
  await withCurrentCtc(items);
  const userRows = items.length
    ? await User.find({ employeeId: { $in: items.map((e) => e._id) } }, { employeeId: 1, status: 1 }).lean()
    : [];
  const loginMap = new Map(userRows.map((u) => [String(u.employeeId), u.status]));
  res.json({
    items: items.map((e) => ({ ...serializeEmployee(e, c), loginStatus: loginMap.get(String(e._id)) || 'none' })),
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
  const ids = await visibleEmployeeIds(c);
  const f: any = { status: { $ne: 'Exited' }, ...(ids === null ? {} : { _id: { $in: ids } }) };
  const items = await Employee.find(f, { code: 1, name: 1, dept: 1, managerId: 1, role: 1 }).sort({ name: 1 }).limit(2000).lean();
  res.json({ items: items.map((e) => ({ id: String(e._id), code: e.code, name: e.name, dept: e.dept, role: e.role, managerId: e.managerId ? String(e.managerId) : null })) });
};

/** GET /api/v1/employees/me */
export const getMe: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const e = await Employee.findById(c.employeeId).lean();
  if (!e) throw notFound('Employee');
  await withCurrentCtc([e]);
  const [mgr, wl, user] = await Promise.all([
    e.managerId ? Employee.findById(e.managerId, { name: 1, code: 1 }).lean() : null,
    e.workLocationId ? WorkLocation.findById(e.workLocationId, { name: 1, address: 1, radiusMeters: 1, active: 1 }).lean() : null,
    User.findOne({ employeeId: e._id }, { status: 1, role: 1, permissions: 1, lastLoginAt: 1 }).lean(),
  ]);
  res.json({
    ...serializeEmployee(e, c),
    manager: mgr ? { id: String(mgr._id), name: mgr.name, code: mgr.code } : null,
    workLocation: wl ? { id: String(wl._id), name: wl.name, address: wl.address, radiusMeters: wl.radiusMeters, active: wl.active } : null,
    account: user ? { id: String(user._id), status: user.status, role: user.role, permissions: user.permissions ?? [], lastLoginAt: user.lastLoginAt || null } : undefined,
  });
};

/** PATCH /api/v1/employees/me/profile */
export const patchMeProfile: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(selfProfileSchema, req.body);
  const e = await Employee.findById(c.employeeId);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  if (b.phone !== undefined) e.phone = b.phone;
  if (b.personalEmail !== undefined) e.personalEmail = b.personalEmail;
  if (b.address !== undefined) e.address = b.address;
  if (b.emergencyContact !== undefined) {
    e.emergencyContact = {
      name: b.emergencyContact.name ?? e.emergencyContact?.name ?? '',
      relation: b.emergencyContact.relation ?? e.emergencyContact?.relation ?? '',
      phone: b.emergencyContact.phone ?? e.emergencyContact?.phone ?? '',
    };
  }
  await e.save();
  await audit(req, 'Profile updated', 'Employee', e._id, { fields: Object.keys(b) });
  res.json(serializeEmployee(e.toObject(), c));
};

/** Bank details change requires re-entering the password; the change is audited without values.
 * PUT /api/v1/employees/me/bank
 */
export const putMeBank: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ bankAccount: z.string().trim().regex(BANK_RE, 'Bank account number must be 9 to 18 digits.'), ifsc: z.string().trim().toUpperCase().regex(IFSC_RE, 'IFSC must look like HDFC0001234.'), password: z.string().max(200) }), req.body);
  const u = await User.findById(c.userId);
  if (!u?.passwordHash || !(await verifyPassword(u.passwordHash, b.password))) throw badRequest('Password is incorrect.');
  await Employee.updateOne({ _id: c.employeeId }, { bankAccount: b.bankAccount, ifsc: b.ifsc });
  await audit(req, 'Bank details changed', 'Employee', c.employeeId, {});
  res.json({ ok: true, message: 'Bank details updated. Payroll uses them from the next calculation.' });
};

/** GET /api/v1/employees/:id */
export const getById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  await assertCanView(c, id);
  const e = await Employee.findById(id).lean();
  if (!e) throw notFound('Employee');
  await withCurrentCtc([e]);
  const [mgr, wl, user] = await Promise.all([
    e.managerId ? Employee.findById(e.managerId, { name: 1, code: 1 }).lean() : null,
    e.workLocationId ? WorkLocation.findById(e.workLocationId, { name: 1, address: 1, radiusMeters: 1, active: 1 }).lean() : null,
    isHR(c) || isSelf(c, e._id) ? User.findOne({ employeeId: e._id }, { status: 1, email: 1, role: 1, permissions: 1, lastLoginAt: 1 }).lean() : null,
  ]);
  res.json({
    ...serializeEmployee(e, c),
    manager: mgr ? { id: String(mgr._id), name: mgr.name, code: mgr.code } : null,
    workLocation: wl ? { id: String(wl._id), name: wl.name, address: wl.address, radiusMeters: wl.radiusMeters, active: wl.active } : null,
    account: user ? { id: String(user._id), status: user.status, role: user.role, permissions: user.permissions ?? [], lastLoginAt: user.lastLoginAt || null } : undefined,
  });
};

/** Full identifiers for HR or the employee themself. Every reveal is audited.
 * POST /api/v1/employees/:id/reveal
 */
export const postByIdReveal: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw notFound('Employee');
  const e = await Employee.findById(id).lean();
  if (!e) throw notFound('Employee');
  await audit(req, 'Sensitive identifiers viewed', 'Employee', id, {});
  const s = serializeEmployee(e, c, { reveal: true }) as any;
  res.json({ pan: s.pan, uan: s.uan, esic: s.esic, bankAccount: s.bankAccount, ifsc: s.ifsc });
};

/** POST /api/v1/employees/ */
export const postRoot: RequestHandler = async (req, res) => {
  const b = parse(createSchema, req.body);
  const { ctc, ...rest } = b;
  const { emp, user } = await withTxn((session) => createEmployeeRecords(req, { ...(rest as any), ctcPaise: ctc, managerId: rest.managerId || null }, session));
  if (!user) {
    return res.status(201).json({
      employee: serializeEmployee(emp.toObject(), ctx(req)),
      setupUrl: null,
      delivery: 'Employee record created without login access. HR can activate login later from the Employee Profile.',
    });
  }
  const inv = await createInvite(user._id);
  res.status(201).json({ employee: serializeEmployee(emp.toObject(), ctx(req)), setupUrl: inv.url, delivery: 'Not emailed. Share the one-time setup link with the employee through a trusted channel.' });
};

/** PATCH /api/v1/employees/:id */
export const patchById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(updateSchema.extend({ version: z.number().int().optional() }), req.body);
  const e = await Employee.findById(id);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  if (b.version !== undefined && b.version !== (e as any).version) throw badRequest('This record changed since you opened it. Reload and try again.');
  if (b.code !== undefined) {
    const normalizedCode = b.code.trim().toUpperCase();
    if (normalizedCode !== e.code) {
      const dup = await Employee.exists({ _id: { $ne: id }, code: normalizedCode });
      if (dup) throw badRequest(`Employee ID ${normalizedCode} is already in use.`);
    }
    b.code = normalizedCode;
  }
  await validateEmployeeRules({ ...b, doj: e.doj, dob: b.dob ?? e.dob ?? undefined, managerId: b.managerId || undefined } as any, id);
  const { version: _v, ...fields } = b;
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) (e as any)[k] = k === 'managerId' || k === 'workLocationId' ? v || null : v;
  await e.save();
  if (b.role || b.email || b.name) await User.updateOne({ employeeId: e._id }, { ...(b.role ? { role: b.role } : {}), ...(b.email ? { email: b.email } : {}), ...(b.name ? { displayName: b.name } : {}) });
  await audit(req, 'Employee updated', 'Employee', e._id, { fields: Object.keys(fields) });
  res.json(serializeEmployee(e.toObject(), ctx(req)));
};

/** DELETE /api/v1/employees/:id */
export const deleteById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (isSelf(c, id)) throw badRequest('You cannot delete your own employee record.');
  const result = await withTxn((session) => deleteEmployeeRecords(req, id, session));
  res.json(result);
};

/** PUT /api/v1/employees/:id/photo */
export const putPhoto: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('You can only update your own profile photo.');
  const b = parse(photoUploadSchema, req.body);
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.dataUrl)) {
    throw badRequest('Profile photo must be a valid JPEG, PNG, or WebP image.');
  }
  const e = await Employee.findById(id);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  e.profilePhoto = b.dataUrl;
  await e.save();
  await audit(req, 'Profile photo updated', 'Employee', e._id, {});
  res.json({ ok: true, profilePhoto: e.profilePhoto });
};

/** DELETE /api/v1/employees/:id/photo */
export const deletePhoto: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('You can only remove your own profile photo.');
  const e = await Employee.findById(id);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  e.profilePhoto = '';
  await e.save();
  await audit(req, 'Profile photo removed', 'Employee', e._id, {});
  res.json({ ok: true });
};

/** GET /api/v1/employees/:id/documents */
export const getDocuments: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('Employee documents are visible only to HR and the employee.');
  const exists = await Employee.exists({ _id: id });
  if (!exists) throw notFound('Employee');
  const docs = await EmployeeDocument.find({ employeeId: id }, { dataBase64: 0 })
    .sort({ createdAt: -1 })
    .populate('uploadedBy', 'displayName role')
    .lean();
  res.json({
    items: docs.map((d: any) => ({
      id: String(d._id),
      employeeId: String(d.employeeId),
      category: d.category,
      title: d.title,
      filename: d.filename,
      contentType: d.contentType,
      size: d.size,
      expiryDate: d.expiryDate || '',
      uploadedBy: d.uploadedBy ? { id: String(d.uploadedBy._id), name: d.uploadedBy.displayName, role: d.uploadedBy.role } : null,
      createdAt: d.createdAt,
    })),
  });
};

/** POST /api/v1/employees/:id/documents */
export const postDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('You can only upload documents to your own profile.');
  const b = parse(documentUploadSchema, req.body);
  if (!isHR(c) && b.category === 'Offer Letter') {
    throw forbidden('Only HR can upload Offer Letters.');
  }
  const emp = await Employee.findById(id, { status: 1 }).lean();
  if (!emp) throw notFound('Employee');
  if (emp.status === 'Exited') throw badRequest('Exited employee records are read-only.');

  const doc = await EmployeeDocument.create({
    employeeId: id,
    category: b.category,
    title: b.title,
    filename: b.filename,
    contentType: b.contentType,
    size: b.size,
    dataBase64: b.dataBase64,
    expiryDate: b.expiryDate || '',
    uploadedBy: c.userId,
  });
  await audit(req, 'Employee document uploaded', 'EmployeeDocument', doc._id, { employeeId: id, category: b.category, title: b.title });
  res.status(201).json({
    id: String(doc._id),
    employeeId: String(doc.employeeId),
    category: doc.category,
    title: doc.title,
    filename: doc.filename,
    contentType: doc.contentType,
    size: doc.size,
    expiryDate: doc.expiryDate || '',
    createdAt: doc.createdAt,
  });
};

/** GET /api/v1/employees/:id/documents/:docId/download */
export const getDocumentDownload: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const docId = parse(objectId, req.params.docId);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('Employee documents are visible only to HR and the employee.');
  const doc = await EmployeeDocument.findOne({ _id: docId, employeeId: id }).lean();
  if (!doc) throw notFound('Document');
  await audit(req, 'Employee document downloaded', 'EmployeeDocument', doc._id, { employeeId: id, category: doc.category });
  res.json({
    id: String(doc._id),
    filename: doc.filename,
    contentType: doc.contentType,
    dataBase64: doc.dataBase64,
  });
};

/** DELETE /api/v1/employees/:id/documents/:docId */
export const deleteDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const docId = parse(objectId, req.params.docId);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('You cannot delete this document.');
  const doc = await EmployeeDocument.findOne({ _id: docId, employeeId: id });
  if (!doc) throw notFound('Document');
  if (!isHR(c)) {
    if (doc.category === 'Offer Letter' || String(doc.uploadedBy) !== String(c.userId)) {
      throw forbidden('Only HR can delete this document.');
    }
  }
  await EmployeeDocument.deleteOne({ _id: doc._id });
  await audit(req, 'Employee document deleted', 'EmployeeDocument', doc._id, { employeeId: id, category: doc.category, title: doc.title });
  res.json({ ok: true, id: docId });
};

/** PATCH /api/v1/employees/:id/tax-profile */
export const patchTaxProfile: RequestHandler = async (req, res) => {
  const c = ctx(req);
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
  const e = await Employee.findById(id);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records are read-only.');
  e.taxProfile = {
    regime: b.regime,
    declaredDeductionsPaise: Math.round((b.declaredDeductionsRupees || 0) * 100),
    notes: b.notes || '',
  };
  await e.save();
  await audit(req, 'Tax profile updated', 'Employee', e._id, { regime: b.regime });
  res.json(serializeEmployee(e.toObject(), c));
};

/** POST /api/v1/employees/:id/activate-account */
export const postActivateAccount: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const e = await Employee.findById(id);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited' || e.status === 'Inactive') {
    throw badRequest('Reactivate the employee before activating their login account.');
  }
  let u = await User.findOne({ employeeId: e._id });
  if (!u) {
    u = await User.create({ email: e.email, role: e.role, employeeId: e._id, displayName: e.name, status: 'invited' });
    const inv = await createInvite(u._id);
    await audit(req, 'Login account created for employee', 'Employee', e._id, { userId: String(u._id) });
    return res.status(201).json({ ok: true, status: u.status, setupUrl: inv.url });
  }
  if (u.status === 'disabled') {
    u.status = u.passwordHash ? 'active' : 'invited';
    await u.save();
    await audit(req, 'Login account reactivated', 'Employee', e._id, { userId: String(u._id) });
  }
  if (!u.passwordHash) {
    const inv = await createInvite(u._id);
    return res.json({ ok: true, status: u.status, setupUrl: inv.url });
  }
  res.json({ ok: true, status: u.status, setupUrl: null });
};

/** POST /api/v1/employees/:id/deactivate */
export const postDeactivate: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (isSelf(c, id)) throw badRequest('You cannot deactivate your own employee record.');
  const b = parse(z.object({ reason: str(300).optional() }), req.body);
  const e = await Employee.findById(id);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records cannot be modified.');
  e.status = 'Inactive';
  e.deactivatedAt = new Date();
  e.deactivationReason = b.reason || '';
  await e.save();
  const u = await User.findOne({ employeeId: e._id });
  if (u) {
    u.status = 'disabled';
    await u.save();
    await Session.deleteMany({ userId: u._id });
  }
  await audit(req, 'Employee deactivated', 'Employee', e._id, { reason: b.reason || '' });
  res.json(serializeEmployee(e.toObject(), c));
};

/** POST /api/v1/employees/:id/reactivate */
export const postReactivate: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ status: z.enum(['Active', 'On Probation']).default('Active') }), req.body);
  const e = await Employee.findById(id);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited') throw badRequest('Exited employee records cannot be reactivated.');
  e.status = b.status;
  e.deactivatedAt = null;
  e.deactivationReason = '';
  await e.save();
  const u = await User.findOne({ employeeId: e._id });
  if (u && u.status === 'disabled') {
    u.status = u.passwordHash ? 'active' : 'invited';
    await u.save();
  }
  await audit(req, 'Employee reactivated', 'Employee', e._id, { status: b.status });
  res.json(serializeEmployee(e.toObject(), c));
};

/** GET /api/v1/employees/:id/history */
export const getHistory: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  if (!isHR(c) && !isSelf(c, id)) throw forbidden('Profile change history is visible only to HR and the employee.');
  const exists = await Employee.exists({ _id: id });
  if (!exists) throw notFound('Employee');
  const events = await AuditEvent.find({
    $or: [
      { entity: 'Employee', entityId: id },
      { entity: 'EmployeeDocument', 'detail.employeeId': id },
    ],
  })
    .sort({ at: -1 })
    .limit(100)
    .lean();
  res.json({ items: events });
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
  const id = parse(objectId, req.params.id);
  if (!isSelf(c, id)) throw forbidden('Only the employee can submit a self-service change request.');
  const b = parse(changeRequestSchema, req.body);
  const e = await Employee.findById(id);
  if (!e) throw notFound('Employee');
  if (e.status === 'Exited' || e.status === 'Inactive') throw badRequest('Inactive or exited records cannot be edited.');
  const currentValue = String((e as any)[b.field] ?? '');
  e.profileChangeRequests.push({
    field: b.field,
    label: FIELD_LABELS[b.field] || b.field,
    currentValue: ['pan', 'uan', 'esic'].includes(b.field) ? '' : currentValue,
    requestedValue: b.requestedValue,
    reason: b.reason,
    status: 'Pending',
  } as any);
  await e.save();
  await audit(req, 'Profile change requested', 'Employee', e._id, { field: b.field });
  res.status(201).json(serializeEmployee(e.toObject(), c));
};

/** POST /api/v1/employees/:id/change-requests/:reqId/decide */
export const postDecideChangeRequest: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const reqId = parse(objectId, req.params.reqId);
  const b = parse(decideChangeRequestSchema, req.body);
  const e = await Employee.findById(id);
  if (!e) throw notFound('Employee');
  const item: any = e.profileChangeRequests.id(reqId);
  if (!item) throw notFound('Change request');
  if (item.status !== 'Pending') throw badRequest('This change request has already been decided.');
  item.status = b.decision === 'approve' ? 'Approved' : 'Rejected';
  item.decidedAt = new Date();
  item.decidedBy = c.displayName;
  item.decisionNote = b.note || '';
  if (b.decision === 'approve') {
    (e as any)[item.field] = item.requestedValue;
    if (item.field === 'email' || item.field === 'name') {
      await User.updateOne(
        { employeeId: e._id },
        item.field === 'email' ? { email: item.requestedValue.toLowerCase() } : { displayName: item.requestedValue },
      );
    }
  }
  await e.save();
  await audit(req, `Profile change request ${item.status.toLowerCase()}`, 'Employee', e._id, { field: item.field });
  res.json(serializeEmployee(e.toObject(), c));
};
