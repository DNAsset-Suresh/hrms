import type { RequestHandler } from 'express';
import { ctx, type AuthContext } from '../middleware/context.js';
import { Asset, Case, Employee, Exit, User } from '../models/index.js';
import { assertCanDecide, assertCanView, isHR, isSelf, scopeFilter } from '../services/access.js';
import { audit } from '../services/audit.js';
import { revokeAllSessions } from '../services/auth.js';
import { assertAttachable } from '../services/files.js';
import { createNotification } from '../services/notifications.js';
import { nextCode } from '../services/sequence.js';
import { getSettings } from '../services/settings.js';
import { previewSettlement, settle } from '../services/settlement.js';
import { generateExitDocumentPdf, type ExitDocKind } from '../services/exitDocuments.js';
import { withTxn } from '../services/txn.js';
import { addDays, todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { dateStr, objectId, parse, reqStr, rupeesToPaise, str, z } from '../validators/common.js';

// ---------------- Helpdesk & confidential cases ----------------
// Visible to the requester; confidential cases (Grievance/POSH) require HR + 'cases' permission; operational queries are visible to HR.
const confidentialReader = (c: AuthContext) => isHR(c) && c.permissions.includes('cases');
const canReadCase = (c: AuthContext, k: any) => {
  if (isSelf(c, (k.requesterId as any)?._id ?? k.requesterId)) return true;
  if (k.confidential) return confidentialReader(c);
  return isHR(c);
};

function shapeCase(k: any, c: AuthContext) {
  const staff = k.confidential ? confidentialReader(c) : isHR(c);
  return { ...k, notes: (k.notes || []).filter((n: any) => staff || !n.private) };
}

/** GET /api/v1/cases */
export const getCases: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(z.object({ status: z.enum(['Open', 'In progress', 'Resolved', 'Closed']).optional() }), req.query);
  let f: any = { requesterId: c.employeeId ?? null };
  if (confidentialReader(c)) f = {};
  else if (isHR(c)) f = { $or: [{ confidential: false }, { requesterId: c.employeeId ?? null }] };
  if (q.status) f.status = q.status;
  const items = await Case.find(f).sort({ createdAt: -1 }).limit(500).populate('requesterId', 'code name').populate('attachmentFileIds', 'filename size').lean();
  res.json({ items: items.map((k) => shapeCase(k, c)), canManage: isHR(c) });
};

/** POST /api/v1/cases */
export const postCases: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(
    z.object({
      type: z.enum(['HR query', 'Payroll query', 'IT', 'Facilities', 'Grievance', 'POSH complaint']),
      priority: z.enum(['Low', 'Medium', 'High']).optional().default('Medium'),
      subject: reqStr(200),
      details: reqStr(5000),
      attachmentFileId: objectId.optional(),
    }),
    req.body,
  );
  const att = await assertAttachable(b.attachmentFileId, c.userId, 'case');
  const code = await nextCode('case', 'HD-', 4);
  const confidential = ['Grievance', 'POSH complaint'].includes(b.type);
  const k = await Case.create(<any>{
    code,
    requesterId: c.employeeId,
    type: b.type,
    priority: b.priority,
    subject: b.subject,
    details: b.details,
    confidential,
    attachmentFileIds: att ? [att] : [],
  });
  await audit(req, 'Case opened', 'Case', k._id, { code, type: b.type }); // no case text in audit
  // Notify appropriate HR users
  const hrUsers = await User.find({ role: 'hr', status: 'active', employeeId: { $ne: null } }, { employeeId: 1, permissions: 1 }).lean();
  for (const hu of hrUsers) {
    if (!hu.employeeId || String(hu.employeeId) === String(c.employeeId)) continue;
    if (confidential && !(hu.permissions || []).includes('cases')) continue;
    await createNotification({
      recipientEmployeeId: hu.employeeId,
      type: 'hr_update',
      title: `New Helpdesk Ticket: ${code}`,
      message: `${c.displayName} opened a ${b.priority} priority ${b.type}: ${b.subject}`,
      relatedEntity: 'Case',
      relatedId: String(k._id),
      actionUrl: '/cases',
      dedupeKey: `case_open:${String(k._id)}:${String(hu.employeeId)}`,
    });
  }
  res.status(201).json(k.toObject());
};

/** GET /api/v1/cases/:id */
export const getCasesById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const k = await Case.findById(parse(objectId, req.params.id)).populate('requesterId', 'code name').populate('attachmentFileIds', 'filename size').lean();
  if (!k || !canReadCase(c, k)) throw notFound('Case');
  res.json(shapeCase(k, c));
};

/** POST /api/v1/cases/:id/notes */
export const postCasesByIdNotes: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ text: reqStr(5000), private: z.boolean().default(false) }), req.body);
  const k = await Case.findById(parse(objectId, req.params.id));
  if (!k) throw notFound('Case');
  const staff = k.confidential ? confidentialReader(c) : isHR(c);
  if (!staff && !isSelf(c, k.requesterId)) throw notFound('Case');
  if (b.private && !staff) throw forbidden('Only authorised HR can add private notes.');
  if (k.status === 'Closed') throw unprocessable('This case is closed.');
  k.notes.push({ byUserId: c.userId, byName: c.displayName, text: b.text, private: b.private } as any);
  await k.save();
  await audit(req, 'Case note added', 'Case', k._id, { private: b.private });
  if (!b.private && !isSelf(c, k.requesterId)) {
    await createNotification({
      recipientEmployeeId: k.requesterId,
      type: 'hr_update',
      title: `Update on Ticket ${k.code}`,
      message: `${c.displayName} commented on "${k.subject}": ${b.text.slice(0, 100)}`,
      relatedEntity: 'Case',
      relatedId: String(k._id),
      actionUrl: '/cases',
      dedupeKey: `case_note:${String(k._id)}:${k.notes.length}`,
    });
  }
  res.json(shapeCase(k.toObject(), c));
};

const CASE_MOVES: Record<string, string[]> = { Open: ['In progress', 'Resolved'], 'In progress': ['Resolved', 'Open'], Resolved: ['Closed', 'In progress'], Closed: [] };

/** POST /api/v1/cases/:id/status */
export const postCasesByIdStatus: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ status: z.enum(['Open', 'In progress', 'Resolved', 'Closed']) }), req.body);
  const k = await Case.findById(parse(objectId, req.params.id)).lean();
  if (!k) throw notFound('Case');
  const staff = k.confidential ? confidentialReader(c) : isHR(c);
  if (!staff) throw notFound('Case');
  if (isSelf(c, k.requesterId)) throw forbidden('You cannot handle your own case.');
  if (!CASE_MOVES[k.status].includes(b.status)) throw unprocessable(`Cannot move a case from ${k.status} to ${b.status}.`);
  const u = await Case.findOneAndUpdate({ _id: k._id, status: k.status }, { status: b.status, ...(b.status === 'Resolved' ? { resolvedAt: new Date() } : {}) }, { returnDocument: 'after' });
  if (!u) throw conflict('Case changed. Refresh and try again.');
  await audit(req, 'Case status changed', 'Case', k._id, { to: b.status });
  await createNotification({
    recipientEmployeeId: k.requesterId,
    type: 'hr_update',
    title: `Ticket ${k.code} ${b.status}`,
    message: `Your ${k.type} "${k.subject}" was marked as ${b.status} by ${c.displayName}.`,
    relatedEntity: 'Case',
    relatedId: String(k._id),
    actionUrl: '/cases',
    dedupeKey: `case_status:${String(k._id)}:${b.status}:${Date.now()}`,
  });
  res.json(shapeCase(u.toObject(), c));
};

// ---------------- Assets ----------------
/** GET /api/v1/assets */
export const getAssets: RequestHandler = async (req, res) => {
  const c = ctx(req);
  if (isHR(c)) return res.json({ items: await Asset.find().sort({ code: 1 }).populate('assignedTo', 'code name').lean() });
  res.json({ items: await Asset.find({ assignedTo: c.employeeId ?? null }, { valuePaise: 0 }).lean() });
};

/** POST /api/v1/assets */
export const postAssets: RequestHandler = async (req, res) => {
  const b = parse(z.object({ type: reqStr(60), model: reqStr(120), serial: reqStr(80), purchaseDate: dateStr, value: rupeesToPaise }), req.body);
  if (b.purchaseDate > todayIST()) throw badRequest('Purchase date cannot be in the future.');
  const dup = await Asset.findOne({ serial: b.serial }).collation({ locale: 'en', strength: 2 }).lean();
  if (dup) throw conflict(`Serial ${b.serial} is already registered as ${dup.code}.`);
  const code = await nextCode('asset', 'AST-', 4);
  const a = await Asset.create({ code, type: b.type, model: b.model, serial: b.serial, purchaseDate: b.purchaseDate, valuePaise: b.value, history: [{ action: 'Added to stock', on: todayIST(), byUserId: ctx(req).userId }] });
  await audit(req, 'Asset added', 'Asset', a._id, { code, serial: b.serial });
  res.status(201).json(a.toObject());
};

/** POST /api/v1/assets/:id/:action */
export const postAssetsByIdByAction: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const action = parse(z.enum(['assign', 'return', 'repair', 'repaired', 'retire']), req.params.action);
  const b = parse(z.object({ employeeId: objectId.optional(), condition: z.enum(['Good', 'Damaged', 'Lost']).optional(), note: str(300).optional() }), req.body);
  const today = todayIST();
  let upd;
  if (action === 'assign') {
    if (!b.employeeId) throw badRequest('Choose an employee.');
    const e = await Employee.findById(b.employeeId).lean();
    if (!e || e.status === 'Exited') throw badRequest('Assets can only be assigned to current employees.');
    upd = await Asset.findOneAndUpdate({ _id: id, status: 'In stock', assignedTo: null }, { status: 'Assigned', assignedTo: e._id, assignedOn: today, $push: { history: { action: 'Assigned', employeeId: e._id, on: today, byUserId: c.userId, note: b.note } } }, { returnDocument: 'after' });
    if (!upd) throw conflict('This asset is not in stock (it may already be assigned, under repair or retired).');
  } else if (action === 'return') {
    if (!b.condition) throw badRequest('Record the return condition.');
    const a = await Asset.findById(id).lean();
    if (!a || a.status !== 'Assigned') throw conflict('This asset is not assigned.');
    const next = b.condition === 'Good' ? 'In stock' : b.condition === 'Damaged' ? 'Under repair' : 'Retired';
    upd = await Asset.findOneAndUpdate({ _id: id, status: 'Assigned', assignedTo: a.assignedTo }, { status: next, assignedTo: null, assignedOn: '', $push: { history: { action: 'Returned', employeeId: a.assignedTo, condition: b.condition, on: today, byUserId: c.userId, note: b.note } } }, { returnDocument: 'after' });
    if (!upd) throw conflict('Asset changed. Refresh and try again.');
  } else {
    const from: Record<string, string[]> = { repair: ['In stock'], repaired: ['Under repair'], retire: ['In stock', 'Under repair'] };
    const to: Record<string, string> = { repair: 'Under repair', repaired: 'In stock', retire: 'Retired' };
    upd = await Asset.findOneAndUpdate({ _id: id, status: { $in: from[action] as any } }, { status: to[action], $push: { history: { action: to[action], on: today, byUserId: c.userId, note: b.note } } }, { returnDocument: 'after' });
    if (!upd) throw conflict(`This asset cannot be moved to ${to[action]} from its current state.`);
  }
  await audit(req, `Asset ${action}`, 'Asset', id, { employeeId: b.employeeId, condition: b.condition });
  res.json(upd.toObject());
};

/** PATCH /api/v1/assets/:id */
export const patchAssetsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      type: reqStr(60).optional(),
      model: reqStr(120).optional(),
      serial: reqStr(80).optional(),
      purchaseDate: dateStr.optional(),
      value: rupeesToPaise.optional(),
    }),
    req.body,
  );
  const existing = await Asset.findById(id);
  if (!existing) throw notFound('Asset');
  if (b.purchaseDate && b.purchaseDate > todayIST()) throw badRequest('Purchase date cannot be in the future.');
  if (b.serial && b.serial.toLowerCase() !== existing.serial.toLowerCase()) {
    const dup = await Asset.findOne({ _id: { $ne: id }, serial: b.serial }).collation({ locale: 'en', strength: 2 }).lean();
    if (dup) throw conflict(`Serial ${b.serial} is already registered as ${dup.code}.`);
  }
  if (b.type !== undefined) existing.type = b.type;
  if (b.model !== undefined) existing.set('model', b.model);
  if (b.serial !== undefined) existing.serial = b.serial;
  if (b.purchaseDate !== undefined) existing.purchaseDate = b.purchaseDate;
  if (b.value !== undefined) existing.valuePaise = b.value;
  existing.history.push({ action: 'Details updated', on: todayIST(), byUserId: c.userId } as any);
  await existing.save();
  await audit(req, 'Asset updated', 'Asset', id, { code: existing.code, serial: existing.serial });
  res.json(existing.toObject());
};

/** DELETE /api/v1/assets/:id */
export const deleteAssetsById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const existing = await Asset.findById(id).lean();
  if (!existing) throw notFound('Asset');
  if (existing.status === 'Assigned' || existing.assignedTo) {
    throw conflict('Assigned assets cannot be deleted. Record the asset return first.');
  }
  await Asset.deleteOne({ _id: id });
  await audit(req, 'Asset deleted', 'Asset', id, { code: existing.code, serial: existing.serial });
  res.json({ ok: true, id: String(id) });
};

// ---------------- Offboarding ----------------
const EXIT_DEPTS = ['IT', 'Manager', 'HR', 'Accounts', 'Asset Management'] as const;
const EXIT_TYPES = ['Resignation', 'Termination', 'Retirement', 'Contract End', 'Contract end', 'Absconding', 'Other'] as const;
const EXIT_DOC_TYPES: ExitDocKind[] = [
  'Resignation Letter',
  'Termination Letter',
  'Handover Confirmation',
  'Relieving Letter',
  'Experience Certificate',
  'F&F Settlement Statement',
];

const EXIT_TASKS = [
  { key: 'handover', title: 'Knowledge transfer and handover', department: 'Manager', owner: 'Manager', status: 'Pending' },
  { key: 'it_clearance', title: 'IT systems & credentials clearance', department: 'IT', owner: 'IT', status: 'Pending' },
  { key: 'assets', title: 'Company assets returned', department: 'Asset Management', owner: 'Asset Management', status: 'Pending' },
  { key: 'nodues', title: 'Finance no-dues: advances, loans, claims', department: 'Accounts', owner: 'Accounts', status: 'Pending' },
  { key: 'interview', title: 'Exit interview completed', department: 'HR', owner: 'HR', status: 'Pending' },
  { key: 'access', title: 'System access revoked', department: 'HR', owner: 'HR', status: 'Pending' },
];

function allClearanceDone(x: any): boolean {
  const tasks = x.tasks || [];
  return tasks.length > 0 && tasks.every((t: any) => Boolean(t.doneAt) || t.status === 'Completed');
}

function deriveApprovalStatus(x: any): 'Pending' | 'Approved' | 'Rejected' {
  if (x.status === 'Rejected') return 'Rejected';
  if (x.status === 'Settled') return 'Approved';
  if (x.status === 'Approved') return allClearanceDone(x) ? 'Approved' : 'Pending';
  return 'Pending';
}

function deriveProcessStatus(x: any): string {
  if (x.processStatus) return x.processStatus;
  if (x.status === 'Settled') return 'Closed';
  if (x.status === 'Rejected' || x.status === 'Withdrawn') return 'Cancelled';
  if (x.status === 'Approved') {
    if (allClearanceDone(x)) return 'F&F Pending';
    return 'Notice Period';
  }
  return 'Initiated';
}

function recomputeApprovedProcessStatus(x: any) {
  if (x.status !== 'Approved') return;
  const tasks = x.tasks || [];
  const allDone = allClearanceDone(x);
  const anyDone = tasks.some((t: any) => Boolean(t.doneAt) || t.status === 'Completed' || t.status === 'In Progress');
  x.approvalStatus = allDone ? 'Approved' : 'Pending';
  if (allDone) x.processStatus = 'F&F Pending';
  else if (anyDone) x.processStatus = 'Clearance Pending';
  else x.processStatus = 'Notice Period';
}

async function notifyHRUsers(title: string, message: string, relatedId: string, dedupeKey?: string) {
  try {
    const hrs = await Employee.find({ role: 'hr', status: { $nin: ['Exited', 'Inactive'] } }, { _id: 1 }).lean();
    await Promise.all(
      hrs.map((hr) =>
        createNotification({
          recipientEmployeeId: hr._id,
          type: 'exit_update',
          title,
          message,
          relatedEntity: 'Exit',
          relatedId,
          actionUrl: '/offboarding',
          ...(dedupeKey ? { dedupeKey: `${dedupeKey}:${hr._id}` } : {}),
        }),
      ),
    );
  } catch {
    // Non-blocking notification
  }
}

async function notifyEmployeeSafe(employeeId: unknown, title: string, message: string, relatedId: string, dedupeKey?: string) {
  if (!employeeId) return;
  try {
    await createNotification({
      recipientEmployeeId: String(employeeId),
      type: 'exit_update',
      title,
      message,
      relatedEntity: 'Exit',
      relatedId,
      actionUrl: '/offboarding',
      ...(dedupeKey ? { dedupeKey } : {}),
    });
  } catch {
    // Non-blocking notification
  }
}

/** GET /api/v1/exits */
export const getExits: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const f = await scopeFilter(c);
  const q = parse(
    z.object({
      search: str(100).optional(),
      processStatus: str(40).optional(),
      approvalStatus: str(40).optional(),
      type: str(40).optional(),
    }),
    req.query,
  );
  const raw = await Exit.find(f, { settlement: 0 })
    .sort({ createdAt: -1 })
    .limit(400)
    .populate('employeeId', 'code name dept designation managerId status doj')
    .lean();

  const normalized = raw.map((x: any) => ({
    ...x,
    approvalStatus: deriveApprovalStatus(x),
    processStatus: deriveProcessStatus(x),
  }));

  const summary = {
    total: normalized.length,
    inProgress: normalized.filter((x) => ['Initiated', 'Notice Period', 'Clearance Pending', 'F&F Pending', 'Ready to Close'].includes(x.processStatus)).length,
    pendingApproval: normalized.filter((x) => x.approvalStatus === 'Pending' && x.processStatus !== 'Cancelled').length,
    pendingClearance: normalized.filter((x) => x.processStatus === 'Clearance Pending' || (x.status === 'Approved' && (x.tasks || []).some((t: any) => !t.doneAt))).length,
    ffPending: normalized.filter((x) => x.processStatus === 'F&F Pending' || (x.status === 'Approved' && (x.tasks || []).every((t: any) => !!t.doneAt))).length,
    closed: normalized.filter((x) => x.processStatus === 'Closed' || x.status === 'Settled').length,
  };

  let items = normalized;
  if (q.search) {
    const s = q.search.toLowerCase();
    items = items.filter(
      (x: any) =>
        x.code?.toLowerCase().includes(s) ||
        x.employeeId?.name?.toLowerCase().includes(s) ||
        x.employeeId?.code?.toLowerCase().includes(s) ||
        x.employeeId?.dept?.toLowerCase().includes(s),
    );
  }
  if (q.processStatus) items = items.filter((x) => x.processStatus === q.processStatus);
  if (q.approvalStatus) items = items.filter((x) => x.approvalStatus === q.approvalStatus);
  if (q.type) items = items.filter((x) => x.type === q.type);

  res.json({ items, summary });
};

/** GET /api/v1/exits/export */
export const getExitsExport: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const f = await scopeFilter(c);
  const items = await Exit.find(f, { settlement: 0 })
    .sort({ createdAt: -1 })
    .limit(500)
    .populate('employeeId', 'code name dept designation')
    .lean();
  const headers = ['Code', 'Employee Code', 'Employee Name', 'Department', 'Type', 'Initiated By', 'Submitted On', 'Expected LWD', 'Actual LWD', 'Notice Days', 'Approval Status', 'Process Status'];
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    headers.map(esc).join(','),
    ...items.map((x: any) =>
      [
        x.code,
        x.employeeId?.code,
        x.employeeId?.name,
        x.employeeId?.dept,
        x.type,
        x.initiatedBy,
        x.submittedOn,
        x.expectedLwd || x.proposedLwd || '',
        x.actualLwd || x.lwd || '',
        x.noticeDays ?? '',
        deriveApprovalStatus(x),
        deriveProcessStatus(x),
      ]
        .map(esc)
        .join(','),
    ),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="offboarding-separations.csv"');
  res.send('\uFEFF' + lines.join('\r\n'));
};

/** GET /api/v1/exits/:id */
export const getExitsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const x = await Exit.findById(parse(objectId, req.params.id))
    .populate('employeeId', 'code name dept designation managerId status doj')
    .populate('supportingFileIds', 'originalName mime size')
    .populate('exitDocuments.fileId', 'originalName mime size')
    .populate('tasks.assignedTo', 'code name dept')
    .populate('tasks.supportingFileIds', 'originalName mime size')
    .lean();
  if (!x) throw notFound('Exit');
  await assertCanView(c, (x.employeeId as any)._id);
  // Settlement amounts are pay data: HR and the employee only.
  if (!isHR(c) && !isSelf(c, (x.employeeId as any)._id)) delete (x as any).settlement;
  res.json({
    ...x,
    approvalStatus: deriveApprovalStatus(x),
    processStatus: deriveProcessStatus(x),
  });
};

/** POST /api/v1/exits/resign */
export const postExitsResign: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const s = await getSettings();
  const b = parse(
    z.object({
      reason: reqStr(1000),
      proposedLwd: dateStr,
      remarks: str(1000).optional(),
      supportingFileIds: z.array(objectId).max(5).optional(),
    }),
    req.body,
  );
  const today = todayIST();
  if (b.proposedLwd < today) throw badRequest('Last working day cannot be in the past.');
  const fileIds: any[] = [];
  for (const fid of b.supportingFileIds || []) {
    const verified = await assertAttachable(fid, c.userId, 'exit');
    if (verified) fileIds.push(verified);
  }
  try {
    const code = await nextCode('exit', 'EX-', 3);
    const expectedLwd = addDays(today, s.noticeDays);
    const emp = await Employee.findById(c.employeeId, { name: 1, code: 1, managerId: 1 }).lean();
    const x = await Exit.create(<any>{
      code,
      employeeId: c.employeeId,
      type: 'Resignation',
      reason: b.reason,
      remarks: b.remarks || '',
      initiatedBy: 'Employee',
      submittedOn: today,
      proposedLwd: b.proposedLwd,
      expectedLwd,
      noticeDays: s.noticeDays,
      tasks: EXIT_TASKS,
      supportingFileIds: fileIds,
      status: 'Submitted',
      approvalStatus: 'Pending',
      processStatus: 'Initiated',
      approvalHistory: [
        {
          action: 'Resignation Submitted',
          by: c.userId,
          byName: c.displayName,
          role: c.role,
          at: new Date(),
          note: b.reason,
          fromStatus: '',
          toStatus: 'Pending',
        },
      ],
    });
    await audit(req, 'Resignation submitted', 'Exit', x._id, { proposedLwd: b.proposedLwd });
    await notifyHRUsers(
      'New Resignation Submitted',
      `${emp?.name || c.displayName} (${emp?.code || ''}) submitted a resignation (proposed LWD: ${b.proposedLwd}).`,
      String(x._id),
    );
    if (emp?.managerId) {
      await notifyEmployeeSafe(
        emp.managerId,
        'Team Resignation Submitted',
        `${emp.name} (${emp.code}) submitted a resignation (proposed LWD: ${b.proposedLwd}).`,
        String(x._id),
      );
    }
    res.status(201).json({ ...x.toObject(), policyLwd: expectedLwd });
  } catch (e: any) {
    if (e?.code === 11000) throw conflict('You already have an open resignation.');
    throw e;
  }
};

/** POST /api/v1/exits */
export const postExits: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const s = await getSettings();
  const b = parse(
    z.object({
      employeeId: objectId,
      type: z.enum(EXIT_TYPES),
      reason: reqStr(1000),
      lwd: dateStr,
      initiationDate: dateStr.optional(),
      noticeDays: z.number().int().min(0).max(365).optional(),
      noticeWaived: z.boolean().default(false),
      remarks: str(1000).optional(),
      supportingFileIds: z.array(objectId).max(5).optional(),
    }),
    req.body,
  );
  if (isSelf(c, b.employeeId)) throw forbidden('You cannot start your own separation here; use Resign in My workspace.');
  const e = await Employee.findById(b.employeeId).lean();
  if (!e || e.status === 'Exited') throw badRequest('Choose a current employee.');
  const fileIds: any[] = [];
  for (const fid of b.supportingFileIds || []) {
    const verified = await assertAttachable(fid, c.userId, 'exit');
    if (verified) fileIds.push(verified);
  }
  const initDate = b.initiationDate || todayIST();
  const noticeDays = b.noticeDays ?? s.noticeDays;
  const expectedLwd = addDays(initDate, noticeDays);
  try {
    const out = await withTxn(async (session) => {
      const code = await nextCode('exit', 'EX-', 3);
      const [x] = await Exit.create(
        [
          {
            code,
            employeeId: e._id,
            type: b.type,
            reason: b.reason,
            remarks: b.remarks || '',
            initiatedBy: 'HR',
            submittedOn: initDate,
            proposedLwd: b.lwd,
            expectedLwd,
            lwd: b.lwd,
            actualLwd: b.lwd,
            noticeDays,
            noticeWaived: b.noticeWaived,
            tasks: EXIT_TASKS,
            supportingFileIds: fileIds,
            status: 'Approved',
            approvalStatus: 'Pending',
            processStatus: 'Notice Period',
            reviewerId: c.userId,
            decidedAt: new Date(),
            approvalHistory: [
              {
                action: `Separation Initiated (${b.type})`,
                by: c.userId,
                byName: c.displayName,
                role: c.role,
                at: new Date(),
                note: b.reason,
                fromStatus: '',
                toStatus: 'Notice Period',
              },
            ],
          },
        ],
        { session },
      );
      await Employee.updateOne({ _id: e._id }, { status: 'Notice Period', lwd: b.lwd }, { session });
      await audit(req, 'Separation initiated by HR', 'Exit', x._id, { type: b.type, lwd: b.lwd }, session);
      return x;
    });
    await notifyEmployeeSafe(
      e._id,
      'Separation Initiated',
      `HR initiated a ${b.type} separation (${out.code}). Last working day: ${b.lwd}.`,
      String(out._id),
    );
    if (e.managerId) {
      await notifyEmployeeSafe(
        e.managerId,
        'Team Separation Initiated',
        `Separation (${b.type}) initiated for ${e.name} (${e.code}). Handover clearance assigned.`,
        String(out._id),
      );
    }
    res.status(201).json(out.toObject());
  } catch (err: any) {
    if (err?.code === 11000) throw conflict('This employee already has an open separation.');
    throw err;
  }
};

/** POST /api/v1/exits/:id/recommend */
export const postExitsByIdRecommend: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(
    z.object({
      decision: z.enum(['Recommend Approve', 'Recommend Reject']),
      note: str(500).optional(),
    }),
    req.body,
  );
  const x = await Exit.findById(parse(objectId, req.params.id));
  if (!x) throw notFound('Exit');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot recommend your own separation.');
  await assertCanDecide(c, x.employeeId);
  if (x.status !== 'Submitted') throw conflict('Recommendations are only accepted while approval is pending.');
  x.managerRecommendation = {
    decision: b.decision,
    note: b.note || '',
    by: c.userId,
    at: new Date(),
  } as any;
  x.approvalHistory.push({
    action: `Manager Recommendation: ${b.decision}`,
    by: c.userId,
    byName: c.displayName,
    role: c.role,
    at: new Date(),
    note: b.note || '',
    fromStatus: 'Pending',
    toStatus: 'Pending',
  } as any);
  await x.save();
  await audit(req, 'Exit manager recommendation', 'Exit', x._id, { decision: b.decision });
  await notifyHRUsers(
    'Manager Recommendation Recorded',
    `${c.displayName} recorded "${b.decision}" for separation ${x.code}.`,
    String(x._id),
  );
  res.json(x.toObject());
};

/** POST /api/v1/exits/:id/decide */
export const postExitsByIdDecide: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ decision: z.enum(['approve', 'reject']), lwd: dateStr.optional(), noticeWaived: z.boolean().optional(), reason: str(500).optional() }), req.body);
  const x = await Exit.findById(parse(objectId, req.params.id)).lean();
  if (!x) throw notFound('Exit');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot approve or reject your own separation.');
  await assertCanDecide(c, x.employeeId);
  if (b.decision === 'reject' && !b.reason) throw badRequest('Give a reason when rejecting.');
  const lwd = b.lwd || x.proposedLwd!;
  if (b.decision === 'approve' && lwd < x.submittedOn) throw badRequest('Last working day cannot be before the resignation date.');
  if (b.noticeWaived && !isHR(c)) throw forbidden('Only HR can waive the notice period.');
  const out = await withTxn(async (session) => {
    const historyEntry = {
      action: b.decision === 'approve' ? 'Separation Approved' : 'Separation Rejected',
      by: c.userId,
      byName: c.displayName,
      role: c.role,
      at: new Date(),
      note: b.reason || '',
      fromStatus: 'Pending',
      toStatus: b.decision === 'approve' ? 'Approved' : 'Rejected',
    };
    const u = await Exit.findOneAndUpdate(
      { _id: x._id, status: 'Submitted' },
      b.decision === 'approve'
        ? {
            status: 'Approved',
            approvalStatus: 'Pending',
            processStatus: 'Notice Period',
            lwd,
            actualLwd: lwd,
            noticeWaived: !!b.noticeWaived,
            reviewerId: c.userId,
            decidedAt: new Date(),
            decisionReason: b.reason || '',
            $push: { approvalHistory: historyEntry },
          }
        : {
            status: 'Rejected',
            approvalStatus: 'Rejected',
            processStatus: 'Cancelled',
            reviewerId: c.userId,
            decidedAt: new Date(),
            decisionReason: b.reason,
            $push: { approvalHistory: historyEntry },
          },
      { returnDocument: 'after', session },
    );
    if (!u) throw conflict('This resignation has already been decided.');
    if (b.decision === 'approve') await Employee.updateOne({ _id: x.employeeId }, { status: 'Notice Period', lwd }, { session });
    await audit(req, b.decision === 'approve' ? 'Resignation approved' : 'Resignation rejected', 'Exit', x._id, { lwd, reason: b.reason }, session);
    return u;
  });
  await notifyEmployeeSafe(
    x.employeeId,
    b.decision === 'approve' ? 'Separation Approved' : 'Separation Rejected',
    b.decision === 'approve'
      ? `Your separation (${x.code}) was approved. Last working day: ${lwd}.`
      : `Your separation (${x.code}) was rejected.${b.reason ? ` Reason: ${b.reason}` : ''}`,
    String(x._id),
  );
  res.json(out.toObject());
};

/** POST /api/v1/exits/:id/withdraw */
export const postExitsByIdWithdraw: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const x = await Exit.findById(parse(objectId, req.params.id)).lean();
  if (!x || !isSelf(c, x.employeeId)) throw notFound('Exit');
  const u = await Exit.findOneAndUpdate(
    { _id: x._id, status: 'Submitted' },
    {
      status: 'Withdrawn',
      processStatus: 'Cancelled',
      cancellationReason: 'Withdrawn by employee',
      cancelledAt: new Date(),
      cancelledBy: c.userId,
      $push: {
        approvalHistory: {
          action: 'Resignation Withdrawn',
          by: c.userId,
          byName: c.displayName,
          role: c.role,
          at: new Date(),
          note: 'Withdrawn before decision',
          fromStatus: 'Pending',
          toStatus: 'Cancelled',
        },
      },
    },
    { returnDocument: 'after' },
  );
  if (!u) throw conflict('Only a resignation awaiting a decision can be withdrawn. Contact HR otherwise.');
  await audit(req, 'Resignation withdrawn', 'Exit', x._id, {});
  res.json(u.toObject());
};

/** POST /api/v1/exits/:id/cancel */
export const postExitsByIdCancel: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ reason: reqStr(500) }), req.body);
  const existing = await Exit.findById(parse(objectId, req.params.id)).lean();
  if (!existing) throw notFound('Exit');
  if (isSelf(c, existing.employeeId)) throw forbidden('You cannot cancel your own separation.');
  if (existing.status === 'Settled' || existing.processStatus === 'Closed') {
    throw conflict('Closed separations cannot be cancelled.');
  }
  if (existing.processStatus === 'Cancelled' || existing.status === 'Withdrawn' || existing.status === 'Rejected') {
    throw conflict('This separation is already cancelled or rejected.');
  }
  const approval = deriveApprovalStatus(existing);
  if (approval !== 'Pending' && approval !== 'Approved') {
    throw conflict('Only separations with Pending or Approved status can be cancelled.');
  }
  const prev = deriveProcessStatus(existing);
  const emp = await Employee.findById(existing.employeeId, { name: 1, code: 1, managerId: 1 }).lean();

  const updated = await withTxn(async (session) => {
    const now = new Date();
    const u = await Exit.findOneAndUpdate(
      {
        _id: existing._id,
        status: { $in: ['Submitted', 'Approved'] },
        processStatus: { $ne: 'Cancelled' },
      },
      {
        status: 'Withdrawn',
        processStatus: 'Cancelled',
        cancellationReason: b.reason,
        cancelledAt: now,
        cancelledBy: c.userId,
        $push: {
          approvalHistory: {
            action: 'Separation Cancelled by HR',
            by: c.userId,
            byName: c.displayName,
            role: c.role,
            at: now,
            note: b.reason,
            fromStatus: prev,
            toStatus: 'Cancelled',
          },
        },
      },
      { returnDocument: 'after', session },
    );
    if (!u) throw conflict('This separation has already been cancelled or closed.');
    await Employee.updateOne(
      { _id: existing.employeeId, status: { $in: ['Notice', 'Notice Period', 'Resigned'] } },
      { status: 'Active', $unset: { lwd: 1 } },
      { session },
    );
    await audit(req, 'Separation cancelled', 'Exit', existing._id, { reason: b.reason, previousStatus: prev }, session);
    return u;
  });

  const empLabel = emp ? `${emp.name} (${emp.code})` : 'Employee';
  await notifyEmployeeSafe(
    existing.employeeId,
    'Separation Cancelled',
    `Your separation (${existing.code}) was cancelled by HR. Reason: ${b.reason}`,
    String(existing._id),
    `exit-cancel:${existing._id}:${existing.employeeId}`,
  );
  if (emp?.managerId && String(emp.managerId) !== String(c.employeeId || '')) {
    await notifyEmployeeSafe(
      emp.managerId,
      'Team Separation Cancelled',
      `Separation ${existing.code} for ${empLabel} was cancelled by HR. Reason: ${b.reason}`,
      String(existing._id),
      `exit-cancel:${existing._id}:${emp.managerId}`,
    );
  }
  await notifyHRUsers(
    'Separation Cancelled',
    `Separation ${existing.code} for ${empLabel} was cancelled by ${c.displayName}. Reason: ${b.reason}`,
    String(existing._id),
    `exit-cancel:${existing._id}`,
  );

  res.json(updated.toObject());
};

/** DELETE /api/v1/exits/:id */
export const deleteExitsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const existing = await Exit.findById(id).lean();
  if (!existing) throw notFound('Exit');
  if (isSelf(c, existing.employeeId)) throw forbidden('You cannot delete your own separation record.');
  const isDeletable =
    existing.processStatus === 'Cancelled' ||
    existing.status === 'Withdrawn' ||
    existing.status === 'Rejected';
  if (!isDeletable || existing.status === 'Settled' || existing.processStatus === 'Closed') {
    throw conflict('Only cancelled, withdrawn, or rejected separation records can be deleted. Cancel the separation first.');
  }
  await Exit.deleteOne({ _id: existing._id });
  await audit(req, 'Separation record deleted', 'Exit', existing._id, {
    code: existing.code,
    employeeId: existing.employeeId,
    processStatus: existing.processStatus || existing.status,
  });
  res.json({ ok: true, id: String(existing._id) });
};

/** PATCH /api/v1/exits/:id */
export const patchExitsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(
    z.object({
      lwd: dateStr.optional(),
      actualLwd: dateStr.optional(),
      noticeDays: z.number().int().min(0).max(365).optional(),
      noticeWaived: z.boolean().optional(),
      earlyReleaseApproved: z.boolean().optional(),
      remarks: str(1000).optional(),
      exitInterview: z
        .union([
          str(3000),
          z.object({
            reasonForLeaving: str(500).optional(),
            feedback: str(2000).optional(),
            hrRemarks: str(1500).optional(),
            summary: str(3000).optional(),
          }),
        ])
        .optional(),
      settlementAdjustments: z
        .object({
          arrearsPaise: z.number().int().min(0).optional(),
          incentivesPaise: z.number().int().min(0).optional(),
          advancesLoansPaise: z.number().int().min(0).optional(),
          assetRecoveryPaise: z.number().int().min(0).optional(),
          otherAdjustmentsPaise: z.number().int().optional(),
          otherAdjustmentsNote: str(300).optional(),
          noticeRecoveryOverridePaise: z.number().int().min(0).optional(),
        })
        .optional(),
    }),
    req.body,
  );
  const x = await Exit.findById(parse(objectId, req.params.id));
  if (!x || x.status !== 'Approved') throw conflict('Only approved, unsettled separations can be edited.');
  if (isSelf(c, x.employeeId)) throw forbidden();
  const nextLwd = b.actualLwd || b.lwd;
  if (nextLwd) {
    x.lwd = nextLwd;
    x.actualLwd = nextLwd;
    await Employee.updateOne({ _id: x.employeeId }, { lwd: nextLwd });
  }
  if (b.noticeDays !== undefined) x.noticeDays = b.noticeDays;
  if (b.noticeWaived !== undefined) x.noticeWaived = b.noticeWaived;
  if (b.earlyReleaseApproved !== undefined) {
    x.earlyReleaseApproved = b.earlyReleaseApproved;
    if (b.earlyReleaseApproved) {
      x.earlyReleaseBy = c.userId as any;
      x.earlyReleaseAt = new Date();
    }
  }
  if (b.remarks !== undefined) x.remarks = b.remarks;
  if (b.exitInterview !== undefined) {
    if (typeof b.exitInterview === 'string') {
      x.exitInterview = { done: true, summary: b.exitInterview, feedback: b.exitInterview, at: new Date(), recordedBy: c.userId } as any;
    } else {
      const summary = [b.exitInterview.reasonForLeaving, b.exitInterview.feedback, b.exitInterview.hrRemarks].filter(Boolean).join(' · ') || b.exitInterview.summary || '';
      x.exitInterview = {
        done: true,
        reasonForLeaving: b.exitInterview.reasonForLeaving || '',
        feedback: b.exitInterview.feedback || '',
        hrRemarks: b.exitInterview.hrRemarks || '',
        summary,
        at: new Date(),
        recordedBy: c.userId,
      } as any;
    }
  }
  if (b.settlementAdjustments) {
    x.settlementAdjustments = {
      ...(x.settlementAdjustments || {}),
      ...b.settlementAdjustments,
    } as any;
  }
  await x.save();
  await audit(req, 'Separation updated', 'Exit', x._id, { lwd: nextLwd, noticeWaived: b.noticeWaived, earlyReleaseApproved: b.earlyReleaseApproved });
  res.json(x.toObject());
};

/** POST /api/v1/exits/:id/tasks */
export const postExitsByIdTasks: RequestHandler = async (req, res) => {
  const b = parse(
    z.object({
      title: reqStr(200),
      department: z.enum(EXIT_DEPTS),
      assignedTo: objectId.optional(),
      dueDate: dateStr.optional(),
      note: str(500).optional(),
    }),
    req.body,
  );
  const x = await Exit.findById(parse(objectId, req.params.id));
  if (!x) throw notFound('Exit');
  if (x.status !== 'Approved') throw unprocessable('Clearance tasks can only be added to approved separations.');
  const key = `custom_${Date.now().toString(36)}`;
  x.tasks.push({
    key,
    title: b.title,
    department: b.department,
    owner: b.department,
    assignedTo: b.assignedTo as any,
    dueDate: b.dueDate,
    status: 'Pending',
    note: b.note || '',
  } as any);
  recomputeApprovedProcessStatus(x);
  await x.save();
  await audit(req, 'Exit clearance task added', 'Exit', x._id, { key, department: b.department });
  if (b.assignedTo) {
    await notifyEmployeeSafe(
      b.assignedTo,
      'Exit Clearance Task Assigned',
      `You were assigned clearance task "${b.title}" (${b.department}) for separation ${x.code}.`,
      String(x._id),
    );
  }
  res.status(201).json(x.toObject());
};

/** POST /api/v1/exits/:id/tasks/:key */
export const postExitsByIdTasksByKey: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const key = parse(reqStr(60), req.params.key);
  const b = parse(
    z.object({
      done: z.boolean().optional(),
      status: z.enum(['Pending', 'In Progress', 'Completed']).optional(),
      note: str(500).optional(),
      assignedTo: objectId.optional(),
      dueDate: dateStr.optional(),
      supportingFileIds: z.array(objectId).max(5).optional(),
    }),
    req.body,
  );
  const x = await Exit.findById(parse(objectId, req.params.id));
  if (!x) throw notFound('Exit');
  if (x.status !== 'Approved') throw unprocessable('Clearance applies to approved, unsettled separations.');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot clear your own exit tasks.');
  const t = x.tasks.find((k) => k.key === key);
  if (!t) throw notFound('Clearance task');

  if (!isHR(c)) {
    const actor = c.employeeId ? await Employee.findById(c.employeeId, { dept: 1 }).lean() : null;
    const isAssigned = t.assignedTo && String(t.assignedTo) === String(c.employeeId);
    const isItUser = (t.department === 'IT' || t.owner === 'IT') && actor?.dept === 'IT';
    const isMgrTask = t.department === 'Manager' || t.key === 'handover';
    if (isMgrTask) {
      await assertCanDecide(c, x.employeeId);
    } else if (!isItUser && !isAssigned) {
      throw forbidden('You do not have permission to update this clearance item.');
    }
  }

  const nextDone = b.status ? b.status === 'Completed' : b.done !== undefined ? b.done : Boolean(t.doneAt);
  const nextStatus = b.status || (nextDone ? 'Completed' : 'Pending');

  if (nextDone) {
    if (key === 'assets' && (await Asset.exists({ assignedTo: x.employeeId }))) throw unprocessable('Assets are still assigned. Record their return first.');
    if (key === 'interview' && !x.exitInterview?.done) throw unprocessable('Record the exit interview summary first.');
    if (key === 'access') {
      if ((x.actualLwd || x.lwd || '') > todayIST()) throw unprocessable('Access can be revoked on or after the last working day.');
      const u = await User.findOneAndUpdate({ employeeId: x.employeeId }, { status: 'disabled' }, { returnDocument: 'after' });
      if (u) await revokeAllSessions(u._id);
      x.accessRevokedAt = new Date();
      x.accessRevokedBy = c.userId as any;
    }
  } else if (key === 'access' && t.doneAt) {
    throw unprocessable('Access revocation cannot be undone here; re-enable the account in Accounts if needed.');
  }

  if (b.supportingFileIds?.length) {
    const verified: any[] = [];
    for (const fid of b.supportingFileIds) {
      const f = await assertAttachable(fid, c.userId, 'exit');
      if (f) verified.push(f);
    }
    t.supportingFileIds = [...(t.supportingFileIds || []), ...verified] as any;
  }
  if (b.assignedTo !== undefined) t.assignedTo = b.assignedTo as any;
  if (b.dueDate !== undefined) t.dueDate = b.dueDate;
  t.status = nextStatus as any;
  t.doneAt = nextDone ? t.doneAt || new Date() : (undefined as any);
  t.doneBy = nextDone ? (t.doneBy || (c.userId as any)) : (undefined as any);
  if (b.note !== undefined) t.note = b.note;

  recomputeApprovedProcessStatus(x);
  await x.save();
  await audit(req, nextDone ? 'Exit clearance completed' : 'Exit clearance updated', 'Exit', x._id, { task: key, status: nextStatus });
  res.json(x.toObject());
};

/** POST /api/v1/exits/:id/revoke-access */
export const postExitsByIdRevokeAccess: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const x = await Exit.findById(parse(objectId, req.params.id));
  if (!x) throw notFound('Exit');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot revoke your own access.');
  if (x.status !== 'Approved' && x.status !== 'Settled') throw conflict('Separation must be approved first.');
  const u = await User.findOneAndUpdate({ employeeId: x.employeeId }, { status: 'disabled' }, { returnDocument: 'after' });
  if (u) await revokeAllSessions(u._id);
  x.accessRevokedAt = new Date();
  x.accessRevokedBy = c.userId as any;
  const accessTask = x.tasks.find((t) => t.key === 'access');
  if (accessTask && !accessTask.doneAt) {
    accessTask.status = 'Completed' as any;
    accessTask.doneAt = new Date();
    accessTask.doneBy = c.userId as any;
  }
  recomputeApprovedProcessStatus(x);
  await x.save();
  await audit(req, 'Employee system access deactivated & sessions revoked', 'Exit', x._id, { employeeId: x.employeeId });
  res.json(x.toObject());
};

/** GET /api/v1/exits/:id/settlement */
export const getExitsByIdSettlement: RequestHandler = async (req, res) => {
  const x = await Exit.findById(parse(objectId, req.params.id)).lean();
  if (!x) throw notFound('Exit');
  if (x.status === 'Settled') return res.json({ final: true, ...(x.settlement as any), settlementPayment: x.settlementPayment });
  res.json({ final: false, ...(await previewSettlement(String(x._id))), exit: undefined, settlementPayment: x.settlementPayment });
};

/** POST /api/v1/exits/:id/settle */
export const postExitsByIdSettle: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const x = await Exit.findById(parse(objectId, req.params.id)).lean();
  if (!x) throw notFound('Exit');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot settle your own exit.');
  const settled = await settle(req, String(x._id));
  await notifyEmployeeSafe(
    x.employeeId,
    'Full & Final Settlement Completed',
    `Your Full & Final Settlement for separation ${x.code} has been finalized.`,
    String(x._id),
  );
  res.json(settled);
};

/** POST /api/v1/exits/:id/settlement/payment */
export const postExitsByIdSettlementPayment: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ status: z.enum(['Pending', 'Approved', 'Paid']), ref: str(120).optional() }), req.body);
  const x = await Exit.findById(parse(objectId, req.params.id));
  if (!x) throw notFound('Exit');
  if (x.status !== 'Settled') throw conflict('Finalize settlement before recording payment.');
  if (b.status === 'Paid' && !b.ref) throw badRequest('Provide a payment reference when marking as Paid.');
  x.settlementPayment = {
    ...(x.settlementPayment || {}),
    status: b.status,
    ref: b.ref ?? x.settlementPayment?.ref ?? '',
    ...(b.status === 'Paid' ? { paidAt: new Date(), paidBy: c.userId } : {}),
  } as any;
  await x.save();
  await audit(req, 'Exit settlement payment updated', 'Exit', x._id, { status: b.status, ref: b.ref });
  res.json(x.toObject());
};

/** GET /api/v1/exits/:id/settlement/pdf */
export const getExitsByIdSettlementPdf: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const x = await Exit.findById(parse(objectId, req.params.id)).lean();
  if (!x) throw notFound('Exit');
  if (!isHR(c) && !(isSelf(c, x.employeeId) && x.status === 'Settled')) throw forbidden();
  const emp = await Employee.findById(x.employeeId).lean();
  const sData = x.status === 'Settled' ? x.settlement : await previewSettlement(String(x._id));
  const pdf = await generateExitDocumentPdf('F&F Settlement Statement', x, emp, sData);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${x.code}-settlement.pdf"`);
  res.send(pdf);
};

/** POST /api/v1/exits/:id/documents */
export const postExitsByIdDocuments: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(
    z.object({
      docType: z.enum([
        'Resignation Letter',
        'Termination Letter',
        'Handover Confirmation',
        'Relieving Letter',
        'Experience Certificate',
        'F&F Settlement Statement',
        'Other',
      ]),
      title: str(160).optional(),
      fileId: objectId,
    }),
    req.body,
  );
  const x = await Exit.findById(parse(objectId, req.params.id));
  if (!x) throw notFound('Exit');
  if (!isHR(c) && !isSelf(c, x.employeeId)) throw forbidden();
  if (!isHR(c) && b.docType !== 'Resignation Letter' && b.docType !== 'Handover Confirmation' && b.docType !== 'Other') {
    throw forbidden('Only HR can upload official relieving, experience, termination, or settlement documents.');
  }
  const verifiedFileId = await assertAttachable(b.fileId, c.userId, 'exit');
  if (!verifiedFileId) throw badRequest('Invalid uploaded file.');
  x.exitDocuments.push({
    docType: b.docType,
    title: b.title || b.docType,
    fileId: verifiedFileId,
    uploadedBy: c.userId,
    uploadedAt: new Date(),
  } as any);
  await x.save();
  await audit(req, 'Exit document uploaded', 'Exit', x._id, { docType: b.docType });
  res.status(201).json(x.toObject());
};

/** GET /api/v1/exits/:id/documents/:docType/pdf */
export const getExitsByIdDocumentPdf: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const docType = decodeURIComponent(String(req.params.docType || '')) as ExitDocKind;
  if (!EXIT_DOC_TYPES.includes(docType)) throw badRequest('Unsupported exit document type.');
  const x = await Exit.findById(parse(objectId, req.params.id)).lean();
  if (!x) throw notFound('Exit');
  if (!isHR(c) && !isSelf(c, x.employeeId)) throw forbidden();
  if (!isHR(c) && ['Relieving Letter', 'Experience Certificate', 'F&F Settlement Statement'].includes(docType) && x.status !== 'Settled') {
    throw forbidden('Official exit documents are available after settlement.');
  }
  const emp = await Employee.findById(x.employeeId).lean();
  const sData = docType === 'F&F Settlement Statement' ? (x.status === 'Settled' ? x.settlement : await previewSettlement(String(x._id))) : undefined;
  const pdf = await generateExitDocumentPdf(docType, x, emp, sData);
  const slug = docType.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${x.code}-${slug}.pdf"`);
  res.send(pdf);
};
