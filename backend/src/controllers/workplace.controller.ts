import type { RequestHandler } from 'express';
import { and, asc, desc, eq, inArray, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import {
  assetHistory,
  assets,
  caseAttachments,
  caseNotes,
  cases,
  employees,
  exitApprovalHistory,
  exitDocuments,
  exitSupportingFiles,
  exitTaskSupportingFiles,
  exitTasks,
  exits,
  storedFiles,
  users,
} from '../db/schema/index.js';
import { fromDbDate, isPgErrorCode, toDbDate, withId } from '../db/serialize.js';
import { ctx, type AuthContext } from '../middleware/context.js';
import { assertCanDecide, assertCanView, isHR, isSelf, visibleEmployeeIds } from '../services/access.js';
import { audit } from '../services/audit.js';
import { revokeAllSessions } from '../services/auth.js';
import { generateExitDocumentPdf, type ExitDocKind } from '../services/exitDocuments.js';
import { assertAttachable } from '../services/files.js';
import { createNotification } from '../services/notifications.js';
import { nextCode } from '../services/sequence.js';
import { getSettings } from '../services/settings.js';
import { previewSettlement, settle } from '../services/settlement.js';
import { withTxn } from '../services/txn.js';
import { addDays, todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { dateStr, objectId, parse, reqStr, rupeesToPaise, str, z } from '../validators/common.js';

// ---------------- Helpdesk & confidential cases ----------------
const confidentialReader = (c: AuthContext) => isHR(c) && c.permissions.includes('cases');

function shapeCase(k: any, c: AuthContext) {
  const staff = k.confidential ? confidentialReader(c) : isHR(c);
  return { ...k, notes: (k.notes || []).filter((n: any) => staff || !n.private) };
}

function canReadCase(c: AuthContext, k: { requesterId: any; confidential: boolean }) {
  const reqId = typeof k.requesterId === 'object' ? (k.requesterId?.id ?? k.requesterId?._id) : k.requesterId;
  if (isSelf(c, reqId)) return true;
  if (k.confidential) return confidentialReader(c);
  return isHR(c);
}

async function hydrateCases(rows: (typeof cases.$inferSelect)[]) {
  if (!rows.length) return [];
  const db = getDb();
  const caseIds = rows.map((r) => r.id);
  const reqIds = Array.from(new Set(rows.map((r) => r.requesterId)));
  const [notesRows, attRows, empRows] = await Promise.all([
    db.select().from(caseNotes).where(inArray(caseNotes.caseId, caseIds)).orderBy(asc(caseNotes.at)),
    db
      .select({
        caseId: caseAttachments.caseId,
        file: { id: storedFiles.id, filename: storedFiles.filename, size: storedFiles.size },
      })
      .from(caseAttachments)
      .innerJoin(storedFiles, eq(caseAttachments.fileId, storedFiles.id))
      .where(inArray(caseAttachments.caseId, caseIds)),
    empIdsQuery(reqIds),
  ]);
  const empMap = new Map(empRows.map((e) => [e.id, withId(e)]));
  const notesMap = new Map<string, any[]>();
  for (const n of notesRows) {
    const list = notesMap.get(n.caseId) || [];
    list.push(withId(n));
    notesMap.set(n.caseId, list);
  }
  const attMap = new Map<string, any[]>();
  for (const a of attRows) {
    const list = attMap.get(a.caseId) || [];
    list.push(withId(a.file));
    attMap.set(a.caseId, list);
  }
  return rows.map((r) => ({
    ...withId(r),
    requesterId: empMap.get(r.requesterId) ?? r.requesterId,
    notes: notesMap.get(r.id) || [],
    attachmentFileIds: attMap.get(r.id) || [],
  }));
}

async function empIdsQuery(ids: string[]) {
  if (!ids.length) return [];
  const db = getDb();
  return db.select({ id: employees.id, code: employees.code, name: employees.name }).from(employees).where(inArray(employees.id, ids));
}

/** GET /api/v1/cases */
export const getCases: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const q = parse(z.object({ status: z.enum(['Open', 'In progress', 'Resolved', 'Closed']).optional() }), req.query);
  const conds: SQL[] = [];
  if (!confidentialReader(c)) {
    if (isHR(c)) {
      if (c.employeeId) conds.push(or(eq(cases.confidential, false), eq(cases.requesterId, c.employeeId))!);
      else conds.push(eq(cases.confidential, false));
    } else {
      if (!c.employeeId) return res.json({ items: [], canManage: false });
      conds.push(eq(cases.requesterId, c.employeeId));
    }
  }
  if (q.status) conds.push(eq(cases.status, q.status));
  const rows = await db
    .select()
    .from(cases)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(cases.createdAt))
    .limit(500);
  const hydrated = await hydrateCases(rows);
  res.json({ items: hydrated.map((k) => shapeCase(k, c)), canManage: isHR(c) });
};

/** POST /api/v1/cases */
export const postCases: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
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

  const [k] = await db
    .insert(cases)
    .values({
      code,
      requesterId: c.employeeId,
      type: b.type,
      priority: b.priority,
      subject: b.subject,
      details: b.details,
      confidential,
    })
    .returning();
  if (att) {
    await db.insert(caseAttachments).values({ caseId: k.id, fileId: att }).onConflictDoNothing();
  }

  await audit(req, 'Case opened', 'Case', k.id, { code, type: b.type });
  const hrUsers = await db
    .select({ employeeId: users.employeeId, permissions: users.permissions })
    .from(users)
    .where(and(eq(users.role, 'hr'), eq(users.status, 'active')));
  for (const hu of hrUsers) {
    if (!hu.employeeId || String(hu.employeeId) === String(c.employeeId)) continue;
    if (confidential && !(hu.permissions || []).includes('cases')) continue;
    await createNotification({
      recipientEmployeeId: hu.employeeId,
      type: 'hr_update',
      title: `New Helpdesk Ticket: ${code}`,
      message: `${c.displayName} opened a ${b.priority} priority ${b.type}: ${b.subject}`,
      relatedEntity: 'Case',
      relatedId: k.id,
      actionUrl: '/cases',
      dedupeKey: `case_open:${k.id}:${hu.employeeId}`,
    });
  }
  const [hydrated] = await hydrateCases([k]);
  res.status(201).json(hydrated);
};

/** GET /api/v1/cases/:id */
export const getCasesById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const [row] = await db.select().from(cases).where(eq(cases.id, parse(objectId, req.params.id))).limit(1);
  if (!row) throw notFound('Case');
  const [k] = await hydrateCases([row]);
  if (!canReadCase(c, k)) throw notFound('Case');
  res.json(shapeCase(k, c));
};

/** POST /api/v1/cases/:id/notes */
export const postCasesByIdNotes: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(z.object({ text: reqStr(5000), private: z.boolean().default(false) }), req.body);
  const id = parse(objectId, req.params.id);
  const [k] = await db.select().from(cases).where(eq(cases.id, id)).limit(1);
  if (!k) throw notFound('Case');
  const staff = k.confidential ? confidentialReader(c) : isHR(c);
  if (!staff && !isSelf(c, k.requesterId)) throw notFound('Case');
  if (b.private && !staff) throw forbidden('Only authorised HR can add private notes.');
  if (k.status === 'Closed') throw unprocessable('This case is closed.');

  const now = new Date();
  await db.insert(caseNotes).values({ caseId: k.id, byUserId: c.userId, byName: c.displayName, text: b.text, private: b.private, at: now });
  const [updated] = await db.update(cases).set({ updatedAt: now }).where(eq(cases.id, k.id)).returning();
  const [hydrated] = await hydrateCases([updated]);
  await audit(req, 'Case note added', 'Case', k.id, { private: b.private });
  if (!b.private && !isSelf(c, k.requesterId)) {
    await createNotification({
      recipientEmployeeId: k.requesterId,
      type: 'hr_update',
      title: `Update on Ticket ${k.code}`,
      message: `${c.displayName} commented on "${k.subject}": ${b.text.slice(0, 100)}`,
      relatedEntity: 'Case',
      relatedId: k.id,
      actionUrl: '/cases',
      dedupeKey: `case_note:${k.id}:${hydrated.notes.length}`,
    });
  }
  res.json(shapeCase(hydrated, c));
};

const CASE_MOVES: Record<string, string[]> = {
  Open: ['In progress', 'Resolved'],
  'In progress': ['Resolved', 'Open'],
  Resolved: ['Closed', 'In progress'],
  Closed: [],
};

/** POST /api/v1/cases/:id/status */
export const postCasesByIdStatus: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(z.object({ status: z.enum(['Open', 'In progress', 'Resolved', 'Closed']) }), req.body);
  const [k] = await db.select().from(cases).where(eq(cases.id, parse(objectId, req.params.id))).limit(1);
  if (!k) throw notFound('Case');
  const staff = k.confidential ? confidentialReader(c) : isHR(c);
  if (!staff) throw notFound('Case');
  if (isSelf(c, k.requesterId)) throw forbidden('You cannot handle your own case.');
  if (!CASE_MOVES[k.status]?.includes(b.status)) throw unprocessable(`Cannot move a case from ${k.status} to ${b.status}.`);
  const now = new Date();
  const [u] = await db
    .update(cases)
    .set({ status: b.status, ...(b.status === 'Resolved' ? { resolvedAt: now } : {}), updatedAt: now })
    .where(and(eq(cases.id, k.id), eq(cases.status, k.status)))
    .returning();
  if (!u) throw conflict('Case changed. Refresh and try again.');
  await audit(req, 'Case status changed', 'Case', k.id, { to: b.status });
  await createNotification({
    recipientEmployeeId: k.requesterId,
    type: 'hr_update',
    title: `Ticket ${k.code} ${b.status}`,
    message: `Your ${k.type} "${k.subject}" was marked as ${b.status} by ${c.displayName}.`,
    relatedEntity: 'Case',
    relatedId: k.id,
    actionUrl: '/cases',
    dedupeKey: `case_status:${k.id}:${b.status}:${Date.now()}`,
  });
  const [hydrated] = await hydrateCases([u]);
  res.json(shapeCase(hydrated, c));
};

// ---------------- Assets ----------------
async function hydrateAssets(rows: (typeof assets.$inferSelect)[], hideValue = false) {
  if (!rows.length) return [];
  const db = getDb();
  const assetIds = rows.map((r) => r.id);
  const empIds = Array.from(new Set(rows.map((r) => r.assignedTo).filter((x): x is string => Boolean(x))));
  const [histRows, empRows] = await Promise.all([
    db.select().from(assetHistory).where(inArray(assetHistory.assetId, assetIds)).orderBy(asc(assetHistory.at)),
    empIdsQuery(empIds),
  ]);
  const empMap = new Map(empRows.map((e) => [e.id, withId(e)]));
  const histMap = new Map<string, any[]>();
  for (const h of histRows) {
    const list = histMap.get(h.assetId) || [];
    list.push({ ...withId(h), on: fromDbDate(h.onDate) });
    histMap.set(h.assetId, list);
  }
  return rows.map((a) => {
    const base: any = {
      ...withId(a),
      purchaseDate: fromDbDate(a.purchaseDate),
      assignedOn: fromDbDate(a.assignedOn),
      assignedTo: a.assignedTo ? (empMap.get(a.assignedTo) ?? a.assignedTo) : null,
      history: histMap.get(a.id) || [],
    };
    if (hideValue) delete base.valuePaise;
    return base;
  });
}

/** GET /api/v1/assets */
export const getAssets: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (isHR(c)) {
    const rows = await db.select().from(assets).orderBy(asc(assets.code));
    return res.json({ items: await hydrateAssets(rows) });
  }
  if (!c.employeeId) return res.json({ items: [] });
  const rows = await db.select().from(assets).where(eq(assets.assignedTo, c.employeeId));
  res.json({ items: await hydrateAssets(rows, true) });
};

/** POST /api/v1/assets */
export const postAssets: RequestHandler = async (req, res) => {
  const db = getDb();
  const b = parse(z.object({ type: reqStr(60), model: reqStr(120), serial: reqStr(80), purchaseDate: dateStr, value: rupeesToPaise }), req.body);
  if (b.purchaseDate > todayIST()) throw badRequest('Purchase date cannot be in the future.');
  const [dup] = await db.select({ code: assets.code }).from(assets).where(sql`LOWER(${assets.serial}) = LOWER(${b.serial})`).limit(1);
  if (dup) throw conflict(`Serial ${b.serial} is already registered as ${dup.code}.`);
  const code = await nextCode('asset', 'AST-', 4);
  const today = todayIST();
  const [a] = await db
    .insert(assets)
    .values({
      code,
      type: b.type,
      model: b.model,
      serial: b.serial,
      purchaseDate: b.purchaseDate,
      valuePaise: b.value,
    })
    .returning();
  await db.insert(assetHistory).values({
    assetId: a.id,
    action: 'Added to stock',
    onDate: today,
    byUserId: ctx(req).userId,
  });
  await audit(req, 'Asset added', 'Asset', a.id, { code, serial: b.serial });
  const [hydrated] = await hydrateAssets([a]);
  res.status(201).json(hydrated);
};

/** POST /api/v1/assets/:id/:action */
export const postAssetsByIdByAction: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const action = parse(z.enum(['assign', 'return', 'repair', 'repaired', 'retire']), req.params.action);
  const b = parse(z.object({ employeeId: objectId.optional(), condition: z.enum(['Good', 'Damaged', 'Lost']).optional(), note: str(300).optional() }), req.body);
  const today = todayIST();
  const now = new Date();
  let upd: typeof assets.$inferSelect;

  if (action === 'assign') {
    if (!b.employeeId) throw badRequest('Choose an employee.');
    const [e] = await db.select().from(employees).where(eq(employees.id, b.employeeId)).limit(1);
    if (!e || e.status === 'Exited') throw badRequest('Assets can only be assigned to current employees.');
    const [u] = await db
      .update(assets)
      .set({ status: 'Assigned', assignedTo: e.id, assignedOn: today, updatedAt: now })
      .where(and(eq(assets.id, id), eq(assets.status, 'In stock'), sql`${assets.assignedTo} IS NULL`))
      .returning();
    if (!u) throw conflict('This asset is not in stock (it may already be assigned, under repair or retired).');
    upd = u;
    await db.insert(assetHistory).values({ assetId: upd.id, action: 'Assigned', employeeId: e.id, onDate: today, byUserId: c.userId, note: b.note });
  } else if (action === 'return') {
    if (!b.condition) throw badRequest('Record the return condition.');
    const [a] = await db.select().from(assets).where(eq(assets.id, id)).limit(1);
    if (!a || a.status !== 'Assigned' || !a.assignedTo) throw conflict('This asset is not assigned.');
    const next = b.condition === 'Good' ? 'In stock' : b.condition === 'Damaged' ? 'Under repair' : 'Retired';
    const [u] = await db
      .update(assets)
      .set({ status: next, assignedTo: null, assignedOn: null, updatedAt: now })
      .where(and(eq(assets.id, id), eq(assets.status, 'Assigned'), eq(assets.assignedTo, a.assignedTo)))
      .returning();
    if (!u) throw conflict('Asset changed. Refresh and try again.');
    upd = u;
    await db.insert(assetHistory).values({
      assetId: upd.id,
      action: 'Returned',
      employeeId: a.assignedTo,
      condition: b.condition,
      onDate: today,
      byUserId: c.userId,
      note: b.note,
    });
  } else {
    const from: Record<string, string[]> = { repair: ['In stock'], repaired: ['Under repair'], retire: ['In stock', 'Under repair'] };
    const to: Record<string, string> = { repair: 'Under repair', repaired: 'In stock', retire: 'Retired' };
    const [u] = await db
      .update(assets)
      .set({ status: to[action], updatedAt: now })
      .where(and(eq(assets.id, id), inArray(assets.status, from[action])))
      .returning();
    if (!u) throw conflict(`This asset cannot be moved to ${to[action]} from its current state.`);
    upd = u;
    await db.insert(assetHistory).values({ assetId: upd.id, action: to[action], onDate: today, byUserId: c.userId, note: b.note });
  }

  await audit(req, `Asset ${action}`, 'Asset', id, { employeeId: b.employeeId, condition: b.condition });
  const [hydrated] = await hydrateAssets([upd]);
  res.json(hydrated);
};

/** PATCH /api/v1/assets/:id */
export const patchAssetsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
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
  const [existing] = await db.select().from(assets).where(eq(assets.id, id)).limit(1);
  if (!existing) throw notFound('Asset');
  if (b.purchaseDate && b.purchaseDate > todayIST()) throw badRequest('Purchase date cannot be in the future.');
  if (b.serial && b.serial.toLowerCase() !== existing.serial.toLowerCase()) {
    const [dup] = await db
      .select({ code: assets.code })
      .from(assets)
      .where(and(ne(assets.id, id), sql`LOWER(${assets.serial}) = LOWER(${b.serial})`))
      .limit(1);
    if (dup) throw conflict(`Serial ${b.serial} is already registered as ${dup.code}.`);
  }
  const patch: Partial<typeof assets.$inferInsert> = { updatedAt: new Date() };
  if (b.type !== undefined) patch.type = b.type;
  if (b.model !== undefined) patch.model = b.model;
  if (b.serial !== undefined) patch.serial = b.serial;
  if (b.purchaseDate !== undefined) patch.purchaseDate = b.purchaseDate;
  if (b.value !== undefined) patch.valuePaise = b.value;

  const [updated] = await db.update(assets).set(patch).where(eq(assets.id, id)).returning();
  await db.insert(assetHistory).values({ assetId: id, action: 'Details updated', onDate: todayIST(), byUserId: c.userId });
  await audit(req, 'Asset updated', 'Asset', id, { code: updated.code, serial: updated.serial });
  const [hydrated] = await hydrateAssets([updated]);
  res.json(hydrated);
};

/** DELETE /api/v1/assets/:id */
export const deleteAssetsById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [existing] = await db.select().from(assets).where(eq(assets.id, id)).limit(1);
  if (!existing) throw notFound('Asset');
  if (existing.status === 'Assigned' || existing.assignedTo) {
    throw conflict('Assigned assets cannot be deleted. Record the asset return first.');
  }
  await db.delete(assets).where(eq(assets.id, id));
  await audit(req, 'Asset deleted', 'Asset', id, { code: existing.code, serial: existing.serial });
  res.json({ ok: true, id });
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

function allClearanceDone(tasks: { doneAt?: Date | null; status?: string | null }[]): boolean {
  return tasks.length > 0 && tasks.every((t) => Boolean(t.doneAt) || t.status === 'Completed');
}

function deriveApprovalStatus(x: { status: string }, tasks: any[]): 'Pending' | 'Approved' | 'Rejected' {
  if (x.status === 'Rejected') return 'Rejected';
  if (x.status === 'Settled') return 'Approved';
  if (x.status === 'Approved') return allClearanceDone(tasks) ? 'Approved' : 'Pending';
  return 'Pending';
}

function deriveProcessStatus(x: { processStatus?: string | null; status: string }, tasks: any[]): string {
  if (x.processStatus) return x.processStatus;
  if (x.status === 'Settled') return 'Closed';
  if (x.status === 'Rejected' || x.status === 'Withdrawn') return 'Cancelled';
  if (x.status === 'Approved') {
    if (allClearanceDone(tasks)) return 'F&F Pending';
    return 'Notice Period';
  }
  return 'Initiated';
}

function computeApprovedProcessState(tasks: { doneAt?: Date | null; status?: string | null }[]) {
  const allDone = allClearanceDone(tasks);
  const anyDone = tasks.some((t) => Boolean(t.doneAt) || t.status === 'Completed' || t.status === 'In Progress');
  return {
    approvalStatus: allDone ? 'Approved' : 'Pending',
    processStatus: allDone ? 'F&F Pending' : anyDone ? 'Clearance Pending' : 'Notice Period',
  };
}

function serializeFileRef(f: { id: string; filename: string; contentType?: string; size: number }) {
  return {
    id: f.id,
    _id: f.id,
    filename: f.filename,
    originalName: f.filename,
    mime: f.contentType,
    size: f.size,
  };
}

function serializeExitBase(x: typeof exits.$inferSelect, tasks: any[]) {
  return {
    ...withId(x),
    submittedOn: fromDbDate(x.submittedOn),
    proposedLwd: fromDbDate(x.proposedLwd),
    expectedLwd: fromDbDate(x.expectedLwd),
    lwd: fromDbDate(x.lwd),
    actualLwd: fromDbDate(x.actualLwd),
    managerRecommendation: {
      decision: x.mgrRecDecision,
      note: x.mgrRecNote,
      by: x.mgrRecBy ?? undefined,
      at: x.mgrRecAt ?? undefined,
    },
    settlementPayment: {
      status: x.settlementPaymentStatus,
      ref: x.settlementPaymentRef,
      paidAt: x.settlementPaymentPaidAt ?? undefined,
      paidBy: x.settlementPaymentPaidBy ?? undefined,
      approvedAt: x.settlementPaymentApprovedAt ?? undefined,
      approvedBy: x.settlementPaymentApprovedBy ?? undefined,
    },
    approvalStatus: deriveApprovalStatus(x, tasks),
    processStatus: deriveProcessStatus(x, tasks),
  };
}

async function hydrateExits(rows: (typeof exits.$inferSelect)[], opts: { includeSettlement?: boolean } = {}) {
  if (!rows.length) return [];
  const db = getDb();
  const exitIds = rows.map((r) => r.id);
  const empIds = Array.from(new Set(rows.map((r) => r.employeeId)));

  const [empRows, taskRows, histRows, supFiles, docRows] = await Promise.all([
    db
      .select({
        id: employees.id,
        code: employees.code,
        name: employees.name,
        dept: employees.dept,
        designation: employees.designation,
        managerId: employees.managerId,
        status: employees.status,
        doj: employees.doj,
      })
      .from(employees)
      .where(inArray(employees.id, empIds)),
    db.select().from(exitTasks).where(inArray(exitTasks.exitId, exitIds)).orderBy(asc(exitTasks.sortOrder)),
    db.select().from(exitApprovalHistory).where(inArray(exitApprovalHistory.exitId, exitIds)).orderBy(asc(exitApprovalHistory.at)),
    db
      .select({
        exitId: exitSupportingFiles.exitId,
        file: { id: storedFiles.id, filename: storedFiles.filename, contentType: storedFiles.contentType, size: storedFiles.size },
      })
      .from(exitSupportingFiles)
      .innerJoin(storedFiles, eq(exitSupportingFiles.fileId, storedFiles.id))
      .where(inArray(exitSupportingFiles.exitId, exitIds)),
    db
      .select({
        doc: exitDocuments,
        file: { id: storedFiles.id, filename: storedFiles.filename, contentType: storedFiles.contentType, size: storedFiles.size },
      })
      .from(exitDocuments)
      .leftJoin(storedFiles, eq(exitDocuments.fileId, storedFiles.id))
      .where(inArray(exitDocuments.exitId, exitIds))
      .orderBy(asc(exitDocuments.uploadedAt)),
  ]);

  const taskIds = taskRows.map((t) => t.id);
  const taskEmpIds = Array.from(new Set(taskRows.map((t) => t.assignedTo).filter((x): x is string => Boolean(x))));
  const [taskEmpRows, taskFileRows] = await Promise.all([
    taskEmpIds.length
      ? db.select({ id: employees.id, code: employees.code, name: employees.name, dept: employees.dept }).from(employees).where(inArray(employees.id, taskEmpIds))
      : Promise.resolve([]),
    taskIds.length
      ? db
          .select({
            exitTaskId: exitTaskSupportingFiles.exitTaskId,
            file: { id: storedFiles.id, filename: storedFiles.filename, contentType: storedFiles.contentType, size: storedFiles.size },
          })
          .from(exitTaskSupportingFiles)
          .innerJoin(storedFiles, eq(exitTaskSupportingFiles.fileId, storedFiles.id))
          .where(inArray(exitTaskSupportingFiles.exitTaskId, taskIds))
      : Promise.resolve([]),
  ]);

  const empMap = new Map(empRows.map((e) => [e.id, { ...withId(e), doj: fromDbDate(e.doj) }]));
  const taskEmpMap = new Map(taskEmpRows.map((e) => [e.id, withId(e)]));
  const taskFilesMap = new Map<string, any[]>();
  for (const tf of taskFileRows) {
    const list = taskFilesMap.get(tf.exitTaskId) || [];
    list.push(serializeFileRef(tf.file));
    taskFilesMap.set(tf.exitTaskId, list);
  }

  const tasksMap = new Map<string, any[]>();
  for (const t of taskRows) {
    const list = tasksMap.get(t.exitId) || [];
    list.push({
      ...withId(t),
      dueDate: fromDbDate(t.dueDate),
      assignedTo: t.assignedTo ? (taskEmpMap.get(t.assignedTo) ?? t.assignedTo) : null,
      supportingFileIds: taskFilesMap.get(t.id) || [],
    });
    tasksMap.set(t.exitId, list);
  }

  const histMap = new Map<string, any[]>();
  for (const h of histRows) {
    const list = histMap.get(h.exitId) || [];
    list.push({ ...withId(h), by: h.byUserId });
    histMap.set(h.exitId, list);
  }

  const supMap = new Map<string, any[]>();
  for (const sf of supFiles) {
    const list = supMap.get(sf.exitId) || [];
    list.push(serializeFileRef(sf.file));
    supMap.set(sf.exitId, list);
  }

  const docMap = new Map<string, any[]>();
  for (const { doc, file } of docRows) {
    const list = docMap.get(doc.exitId) || [];
    list.push({
      ...withId(doc),
      fileId: file?.id ? serializeFileRef(file) : doc.fileId,
    });
    docMap.set(doc.exitId, list);
  }

  return rows.map((x) => {
    const tList = tasksMap.get(x.id) || [];
    const base = serializeExitBase(x, tList);
    if (!opts.includeSettlement) delete (base as any).settlement;
    return {
      ...base,
      employeeId: empMap.get(x.employeeId) ?? x.employeeId,
      tasks: tList,
      approvalHistory: histMap.get(x.id) || [],
      supportingFileIds: supMap.get(x.id) || [],
      exitDocuments: docMap.get(x.id) || [],
    };
  });
}

async function notifyHRUsers(title: string, message: string, relatedId: string, dedupeKey?: string) {
  try {
    const db = getDb();
    const hrs = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.role, 'hr'), notInArray(employees.status, ['Exited', 'Inactive'])));
    await Promise.all(
      hrs.map((hr) =>
        createNotification({
          recipientEmployeeId: hr.id,
          type: 'exit_update',
          title,
          message,
          relatedEntity: 'Exit',
          relatedId,
          actionUrl: '/offboarding',
          ...(dedupeKey ? { dedupeKey: `${dedupeKey}:${hr.id}` } : {}),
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
  const db = getDb();
  const q = parse(
    z.object({
      search: str(100).optional(),
      processStatus: str(40).optional(),
      approvalStatus: str(40).optional(),
      type: str(40).optional(),
    }),
    req.query,
  );
  const scopeIds = await visibleEmployeeIds(c);
  if (scopeIds !== null && !scopeIds.length) {
    return res.json({ items: [], summary: { total: 0, inProgress: 0, pendingApproval: 0, pendingClearance: 0, ffPending: 0, closed: 0 } });
  }
  const raw = await db
    .select()
    .from(exits)
    .where(scopeIds !== null ? inArray(exits.employeeId, scopeIds) : undefined)
    .orderBy(desc(exits.createdAt))
    .limit(400);

  const normalized = await hydrateExits(raw, { includeSettlement: false });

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
    items = items.filter((x: any) => {
      const emp = typeof x.employeeId === 'object' ? x.employeeId : null;
      return (
        x.code?.toLowerCase().includes(s) ||
        emp?.name?.toLowerCase().includes(s) ||
        emp?.code?.toLowerCase().includes(s) ||
        emp?.dept?.toLowerCase().includes(s)
      );
    });
  }
  if (q.processStatus) items = items.filter((x) => x.processStatus === q.processStatus);
  if (q.approvalStatus) items = items.filter((x) => x.approvalStatus === q.approvalStatus);
  if (q.type) items = items.filter((x) => x.type === q.type);

  res.json({ items, summary });
};

/** GET /api/v1/exits/export */
export const getExitsExport: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const scopeIds = await visibleEmployeeIds(c);
  const raw =
    scopeIds !== null && !scopeIds.length
      ? []
      : await db
          .select()
          .from(exits)
          .where(scopeIds !== null ? inArray(exits.employeeId, scopeIds) : undefined)
          .orderBy(desc(exits.createdAt))
          .limit(500);
  const items = await hydrateExits(raw, { includeSettlement: false });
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
        x.approvalStatus,
        x.processStatus,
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
  const db = getDb();
  const [row] = await db.select().from(exits).where(eq(exits.id, parse(objectId, req.params.id))).limit(1);
  if (!row) throw notFound('Exit');
  await assertCanView(c, row.employeeId);
  const showSettlement = isHR(c) || isSelf(c, row.employeeId);
  const [hydrated] = await hydrateExits([row], { includeSettlement: showSettlement });
  res.json(hydrated);
};

/** POST /api/v1/exits/resign */
export const postExitsResign: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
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
  const fileIds: string[] = [];
  for (const fid of b.supportingFileIds || []) {
    const verified = await assertAttachable(fid, c.userId, 'exit');
    if (verified) fileIds.push(verified);
  }
  try {
    const code = await nextCode('exit', 'EX-', 3);
    const expectedLwd = addDays(today, s.noticeDays);
    const [emp] = await db
      .select({ name: employees.name, code: employees.code, managerId: employees.managerId })
      .from(employees)
      .where(eq(employees.id, c.employeeId))
      .limit(1);

    const created = await withTxn(async (tx) => {
      const [x] = await tx
        .insert(exits)
        .values({
          code,
          employeeId: c.employeeId!,
          type: 'Resignation',
          reason: b.reason,
          remarks: b.remarks || '',
          initiatedBy: 'Employee',
          submittedOn: today,
          proposedLwd: b.proposedLwd,
          expectedLwd,
          noticeDays: s.noticeDays,
          status: 'Submitted',
          approvalStatus: 'Pending',
          processStatus: 'Initiated',
        })
        .returning();

      await tx.insert(exitTasks).values(
        EXIT_TASKS.map((t, idx) => ({
          exitId: x.id,
          sortOrder: idx,
          key: t.key,
          title: t.title,
          department: t.department,
          owner: t.owner,
          status: t.status,
        })),
      );
      if (fileIds.length) {
        await tx.insert(exitSupportingFiles).values(fileIds.map((fileId) => ({ exitId: x.id, fileId })));
      }
      await tx.insert(exitApprovalHistory).values({
        exitId: x.id,
        action: 'Resignation Submitted',
        byUserId: c.userId,
        byName: c.displayName,
        role: c.role,
        at: new Date(),
        note: b.reason,
        fromStatus: '',
        toStatus: 'Pending',
      });
      await audit(req, 'Resignation submitted', 'Exit', x.id, { proposedLwd: b.proposedLwd }, tx);
      return x;
    });

    await notifyHRUsers(
      'New Resignation Submitted',
      `${emp?.name || c.displayName} (${emp?.code || ''}) submitted a resignation (proposed LWD: ${b.proposedLwd}).`,
      created.id,
    );
    if (emp?.managerId) {
      await notifyEmployeeSafe(
        emp.managerId,
        'Team Resignation Submitted',
        `${emp.name} (${emp.code}) submitted a resignation (proposed LWD: ${b.proposedLwd}).`,
        created.id,
      );
    }
    const [hydrated] = await hydrateExits([created], { includeSettlement: true });
    res.status(201).json({ ...hydrated, policyLwd: expectedLwd });
  } catch (e: any) {
    if (isPgErrorCode(e, '23505')) throw conflict('You already have an open resignation.');
    throw e;
  }
};

/** POST /api/v1/exits */
export const postExits: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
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
  const [e] = await db.select().from(employees).where(eq(employees.id, b.employeeId)).limit(1);
  if (!e || e.status === 'Exited') throw badRequest('Choose a current employee.');
  const fileIds: string[] = [];
  for (const fid of b.supportingFileIds || []) {
    const verified = await assertAttachable(fid, c.userId, 'exit');
    if (verified) fileIds.push(verified);
  }
  const initDate = b.initiationDate || todayIST();
  const noticeDays = b.noticeDays ?? s.noticeDays;
  const expectedLwd = addDays(initDate, noticeDays);
  try {
    const out = await withTxn(async (tx) => {
      const code = await nextCode('exit', 'EX-', 3);
      const now = new Date();
      const [x] = await tx
        .insert(exits)
        .values({
          code,
          employeeId: e.id,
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
          status: 'Approved',
          approvalStatus: 'Pending',
          processStatus: 'Notice Period',
          reviewerId: c.userId,
          decidedAt: now,
        })
        .returning();

      await tx.insert(exitTasks).values(
        EXIT_TASKS.map((t, idx) => ({
          exitId: x.id,
          sortOrder: idx,
          key: t.key,
          title: t.title,
          department: t.department,
          owner: t.owner,
          status: t.status,
        })),
      );
      if (fileIds.length) {
        await tx.insert(exitSupportingFiles).values(fileIds.map((fileId) => ({ exitId: x.id, fileId })));
      }
      await tx.insert(exitApprovalHistory).values({
        exitId: x.id,
        action: `Separation Initiated (${b.type})`,
        byUserId: c.userId,
        byName: c.displayName,
        role: c.role,
        at: now,
        note: b.reason,
        fromStatus: '',
        toStatus: 'Notice Period',
      });
      await tx.update(employees).set({ status: 'Notice Period', lwd: b.lwd, updatedAt: now }).where(eq(employees.id, e.id));
      await audit(req, 'Separation initiated by HR', 'Exit', x.id, { type: b.type, lwd: b.lwd }, tx);
      return x;
    });
    await notifyEmployeeSafe(
      e.id,
      'Separation Initiated',
      `HR initiated a ${b.type} separation (${out.code}). Last working day: ${b.lwd}.`,
      out.id,
    );
    if (e.managerId) {
      await notifyEmployeeSafe(
        e.managerId,
        'Team Separation Initiated',
        `Separation (${b.type}) initiated for ${e.name} (${e.code}). Handover clearance assigned.`,
        out.id,
      );
    }
    const [hydrated] = await hydrateExits([out], { includeSettlement: true });
    res.status(201).json(hydrated);
  } catch (err: any) {
    if (isPgErrorCode(err, '23505')) throw conflict('This employee already has an open separation.');
    throw err;
  }
};

/** POST /api/v1/exits/:id/recommend */
export const postExitsByIdRecommend: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      decision: z.enum(['Recommend Approve', 'Recommend Reject']),
      note: str(500).optional(),
    }),
    req.body,
  );
  const [x] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!x) throw notFound('Exit');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot recommend your own separation.');
  await assertCanDecide(c, x.employeeId);
  if (x.status !== 'Submitted') throw conflict('Recommendations are only accepted while approval is pending.');
  const now = new Date();
  const [updated] = await db
    .update(exits)
    .set({
      mgrRecDecision: b.decision,
      mgrRecNote: b.note || '',
      mgrRecBy: c.userId,
      mgrRecAt: now,
      updatedAt: now,
    })
    .where(eq(exits.id, id))
    .returning();
  await db.insert(exitApprovalHistory).values({
    exitId: x.id,
    action: `Manager Recommendation: ${b.decision}`,
    byUserId: c.userId,
    byName: c.displayName,
    role: c.role,
    at: now,
    note: b.note || '',
    fromStatus: 'Pending',
    toStatus: 'Pending',
  });
  await audit(req, 'Exit manager recommendation', 'Exit', x.id, { decision: b.decision });
  await notifyHRUsers(
    'Manager Recommendation Recorded',
    `${c.displayName} recorded "${b.decision}" for separation ${x.code}.`,
    x.id,
  );
  const [hydrated] = await hydrateExits([updated], { includeSettlement: true });
  res.json(hydrated);
};

/** POST /api/v1/exits/:id/decide */
export const postExitsByIdDecide: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({ decision: z.enum(['approve', 'reject']), lwd: dateStr.optional(), noticeWaived: z.boolean().optional(), reason: str(500).optional() }),
    req.body,
  );
  const [x] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!x) throw notFound('Exit');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot approve or reject your own separation.');
  await assertCanDecide(c, x.employeeId);
  if (b.decision === 'reject' && !b.reason) throw badRequest('Give a reason when rejecting.');
  const lwd = b.lwd || fromDbDate(x.proposedLwd);
  if (b.decision === 'approve' && lwd < fromDbDate(x.submittedOn)) throw badRequest('Last working day cannot be before the resignation date.');
  if (b.noticeWaived && !isHR(c)) throw forbidden('Only HR can waive the notice period.');

  const out = await withTxn(async (tx) => {
    const now = new Date();
    const patch: Partial<typeof exits.$inferInsert> =
      b.decision === 'approve'
        ? {
            status: 'Approved',
            approvalStatus: 'Pending',
            processStatus: 'Notice Period',
            lwd,
            actualLwd: lwd,
            noticeWaived: !!b.noticeWaived,
            reviewerId: c.userId,
            decidedAt: now,
            decisionReason: b.reason || '',
            updatedAt: now,
          }
        : {
            status: 'Rejected',
            approvalStatus: 'Rejected',
            processStatus: 'Cancelled',
            reviewerId: c.userId,
            decidedAt: now,
            decisionReason: b.reason,
            updatedAt: now,
          };
    const [u] = await tx.update(exits).set(patch).where(and(eq(exits.id, x.id), eq(exits.status, 'Submitted'))).returning();
    if (!u) throw conflict('This resignation has already been decided.');
    await tx.insert(exitApprovalHistory).values({
      exitId: x.id,
      action: b.decision === 'approve' ? 'Separation Approved' : 'Separation Rejected',
      byUserId: c.userId,
      byName: c.displayName,
      role: c.role,
      at: now,
      note: b.reason || '',
      fromStatus: 'Pending',
      toStatus: b.decision === 'approve' ? 'Approved' : 'Rejected',
    });
    if (b.decision === 'approve') {
      await tx.update(employees).set({ status: 'Notice Period', lwd, updatedAt: now }).where(eq(employees.id, x.employeeId));
    }
    await audit(req, b.decision === 'approve' ? 'Resignation approved' : 'Resignation rejected', 'Exit', x.id, { lwd, reason: b.reason }, tx);
    return u;
  });

  await notifyEmployeeSafe(
    x.employeeId,
    b.decision === 'approve' ? 'Separation Approved' : 'Separation Rejected',
    b.decision === 'approve'
      ? `Your separation (${x.code}) was approved. Last working day: ${lwd}.`
      : `Your separation (${x.code}) was rejected.${b.reason ? ` Reason: ${b.reason}` : ''}`,
    x.id,
  );
  const [hydrated] = await hydrateExits([out], { includeSettlement: true });
  res.json(hydrated);
};

/** POST /api/v1/exits/:id/withdraw */
export const postExitsByIdWithdraw: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [x] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!x || !isSelf(c, x.employeeId)) throw notFound('Exit');
  const now = new Date();
  const [u] = await db
    .update(exits)
    .set({
      status: 'Withdrawn',
      processStatus: 'Cancelled',
      cancellationReason: 'Withdrawn by employee',
      cancelledAt: now,
      cancelledBy: c.userId,
      updatedAt: now,
    })
    .where(and(eq(exits.id, x.id), eq(exits.status, 'Submitted')))
    .returning();
  if (!u) throw conflict('Only a resignation awaiting a decision can be withdrawn. Contact HR otherwise.');
  await db.insert(exitApprovalHistory).values({
    exitId: x.id,
    action: 'Resignation Withdrawn',
    byUserId: c.userId,
    byName: c.displayName,
    role: c.role,
    at: now,
    note: 'Withdrawn before decision',
    fromStatus: 'Pending',
    toStatus: 'Cancelled',
  });
  await audit(req, 'Resignation withdrawn', 'Exit', x.id, {});
  const [hydrated] = await hydrateExits([u], { includeSettlement: true });
  res.json(hydrated);
};

/** POST /api/v1/exits/:id/cancel */
export const postExitsByIdCancel: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ reason: reqStr(500) }), req.body);
  const [existing] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!existing) throw notFound('Exit');
  if (isSelf(c, existing.employeeId)) throw forbidden('You cannot cancel your own separation.');
  if (existing.status === 'Settled' || existing.processStatus === 'Closed') {
    throw conflict('Closed separations cannot be cancelled.');
  }
  if (existing.processStatus === 'Cancelled' || existing.status === 'Withdrawn' || existing.status === 'Rejected') {
    throw conflict('This separation is already cancelled or rejected.');
  }
  const existingTasks = await db.select().from(exitTasks).where(eq(exitTasks.exitId, existing.id));
  const approval = deriveApprovalStatus(existing, existingTasks);
  if (approval !== 'Pending' && approval !== 'Approved') {
    throw conflict('Only separations with Pending or Approved status can be cancelled.');
  }
  const prev = deriveProcessStatus(existing, existingTasks);
  const [emp] = await db
    .select({ name: employees.name, code: employees.code, managerId: employees.managerId })
    .from(employees)
    .where(eq(employees.id, existing.employeeId))
    .limit(1);

  const updated = await withTxn(async (tx) => {
    const now = new Date();
    const [u] = await tx
      .update(exits)
      .set({
        status: 'Withdrawn',
        processStatus: 'Cancelled',
        cancellationReason: b.reason,
        cancelledAt: now,
        cancelledBy: c.userId,
        updatedAt: now,
      })
      .where(and(eq(exits.id, existing.id), inArray(exits.status, ['Submitted', 'Approved']), ne(exits.processStatus, 'Cancelled')))
      .returning();
    if (!u) throw conflict('This separation has already been cancelled or closed.');
    await tx.insert(exitApprovalHistory).values({
      exitId: existing.id,
      action: 'Separation Cancelled by HR',
      byUserId: c.userId,
      byName: c.displayName,
      role: c.role,
      at: now,
      note: b.reason,
      fromStatus: prev,
      toStatus: 'Cancelled',
    });
    await tx
      .update(employees)
      .set({ status: 'Active', lwd: null, updatedAt: now })
      .where(and(eq(employees.id, existing.employeeId), inArray(employees.status, ['Notice', 'Notice Period', 'Resigned'])));
    await audit(req, 'Separation cancelled', 'Exit', existing.id, { reason: b.reason, previousStatus: prev }, tx);
    return u;
  });

  const empLabel = emp ? `${emp.name} (${emp.code})` : 'Employee';
  await notifyEmployeeSafe(
    existing.employeeId,
    'Separation Cancelled',
    `Your separation (${existing.code}) was cancelled by HR. Reason: ${b.reason}`,
    existing.id,
    `exit-cancel:${existing.id}:${existing.employeeId}`,
  );
  if (emp?.managerId && String(emp.managerId) !== String(c.employeeId || '')) {
    await notifyEmployeeSafe(
      emp.managerId,
      'Team Separation Cancelled',
      `Separation ${existing.code} for ${empLabel} was cancelled by HR. Reason: ${b.reason}`,
      existing.id,
      `exit-cancel:${existing.id}:${emp.managerId}`,
    );
  }
  await notifyHRUsers(
    'Separation Cancelled',
    `Separation ${existing.code} for ${empLabel} was cancelled by ${c.displayName}. Reason: ${b.reason}`,
    existing.id,
    `exit-cancel:${existing.id}`,
  );

  const [hydrated] = await hydrateExits([updated], { includeSettlement: true });
  res.json(hydrated);
};

/** DELETE /api/v1/exits/:id */
export const deleteExitsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [existing] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!existing) throw notFound('Exit');
  if (isSelf(c, existing.employeeId)) throw forbidden('You cannot delete your own separation record.');
  const isDeletable = existing.processStatus === 'Cancelled' || existing.status === 'Withdrawn' || existing.status === 'Rejected';
  if (!isDeletable || existing.status === 'Settled' || existing.processStatus === 'Closed') {
    throw conflict('Only cancelled, withdrawn, or rejected separation records can be deleted. Cancel the separation first.');
  }
  await db.delete(exits).where(eq(exits.id, existing.id));
  await audit(req, 'Separation record deleted', 'Exit', existing.id, {
    code: existing.code,
    employeeId: existing.employeeId,
    processStatus: existing.processStatus || existing.status,
  });
  res.json({ ok: true, id: existing.id });
};

/** PATCH /api/v1/exits/:id */
export const patchExitsById: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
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
  const [x] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!x || x.status !== 'Approved') throw conflict('Only approved, unsettled separations can be edited.');
  if (isSelf(c, x.employeeId)) throw forbidden();

  const now = new Date();
  const patch: Partial<typeof exits.$inferInsert> = { updatedAt: now };
  const nextLwd = b.actualLwd || b.lwd;
  if (nextLwd) {
    patch.lwd = nextLwd;
    patch.actualLwd = nextLwd;
    await db.update(employees).set({ lwd: nextLwd, updatedAt: now }).where(eq(employees.id, x.employeeId));
  }
  if (b.noticeDays !== undefined) patch.noticeDays = b.noticeDays;
  if (b.noticeWaived !== undefined) patch.noticeWaived = b.noticeWaived;
  if (b.earlyReleaseApproved !== undefined) {
    patch.earlyReleaseApproved = b.earlyReleaseApproved;
    if (b.earlyReleaseApproved) {
      patch.earlyReleaseBy = c.userId;
      patch.earlyReleaseAt = now;
    }
  }
  if (b.remarks !== undefined) patch.remarks = b.remarks;
  if (b.exitInterview !== undefined) {
    if (typeof b.exitInterview === 'string') {
      patch.exitInterview = { done: true, summary: b.exitInterview, feedback: b.exitInterview, at: now, recordedBy: c.userId };
    } else {
      const summary = [b.exitInterview.reasonForLeaving, b.exitInterview.feedback, b.exitInterview.hrRemarks].filter(Boolean).join(' · ') || b.exitInterview.summary || '';
      patch.exitInterview = {
        done: true,
        reasonForLeaving: b.exitInterview.reasonForLeaving || '',
        feedback: b.exitInterview.feedback || '',
        hrRemarks: b.exitInterview.hrRemarks || '',
        summary,
        at: now,
        recordedBy: c.userId,
      };
    }
  }
  if (b.settlementAdjustments) {
    patch.settlementAdjustments = {
      ...(x.settlementAdjustments || {}),
      ...b.settlementAdjustments,
    };
  }
  const [updated] = await db.update(exits).set(patch).where(eq(exits.id, id)).returning();
  await audit(req, 'Separation updated', 'Exit', x.id, { lwd: nextLwd, noticeWaived: b.noticeWaived, earlyReleaseApproved: b.earlyReleaseApproved });
  const [hydrated] = await hydrateExits([updated], { includeSettlement: true });
  res.json(hydrated);
};

/** POST /api/v1/exits/:id/tasks */
export const postExitsByIdTasks: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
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
  const [x] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!x) throw notFound('Exit');
  if (x.status !== 'Approved') throw unprocessable('Clearance tasks can only be added to approved separations.');
  const [{ maxOrder }] = await db
    .select({ maxOrder: sql<number>`coalesce(max(${exitTasks.sortOrder}), -1)::int` })
    .from(exitTasks)
    .where(eq(exitTasks.exitId, id));
  const key = `custom_${Date.now().toString(36)}`;
  await db.insert(exitTasks).values({
    exitId: x.id,
    sortOrder: maxOrder + 1,
    key,
    title: b.title,
    department: b.department,
    owner: b.department,
    assignedTo: b.assignedTo ?? null,
    dueDate: toDbDate(b.dueDate),
    status: 'Pending',
    note: b.note || '',
  });
  const tasksNow = await db.select().from(exitTasks).where(eq(exitTasks.exitId, x.id));
  const state = computeApprovedProcessState(tasksNow);
  const [updated] = await db
    .update(exits)
    .set({ ...state, updatedAt: new Date() })
    .where(eq(exits.id, x.id))
    .returning();
  await audit(req, 'Exit clearance task added', 'Exit', x.id, { key, department: b.department });
  if (b.assignedTo) {
    await notifyEmployeeSafe(
      b.assignedTo,
      'Exit Clearance Task Assigned',
      `You were assigned clearance task "${b.title}" (${b.department}) for separation ${x.code}.`,
      x.id,
    );
  }
  const [hydrated] = await hydrateExits([updated], { includeSettlement: true });
  res.status(201).json(hydrated);
};

/** POST /api/v1/exits/:id/tasks/:key */
export const postExitsByIdTasksByKey: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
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
  const [x] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!x) throw notFound('Exit');
  if (x.status !== 'Approved') throw unprocessable('Clearance applies to approved, unsettled separations.');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot clear your own exit tasks.');
  const [t] = await db.select().from(exitTasks).where(and(eq(exitTasks.exitId, id), eq(exitTasks.key, key))).limit(1);
  if (!t) throw notFound('Clearance task');

  if (!isHR(c)) {
    const actor = c.employeeId
      ? (await db.select({ dept: employees.dept }).from(employees).where(eq(employees.id, c.employeeId)).limit(1))[0]
      : null;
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
  const now = new Date();
  const exitPatch: Partial<typeof exits.$inferInsert> = { updatedAt: now };

  if (nextDone) {
    if (key === 'assets') {
      const [assignedAsset] = await db.select({ id: assets.id }).from(assets).where(eq(assets.assignedTo, x.employeeId)).limit(1);
      if (assignedAsset) throw unprocessable('Assets are still assigned. Record their return first.');
    }
    if (key === 'interview' && !(x.exitInterview as any)?.done) throw unprocessable('Record the exit interview summary first.');
    if (key === 'access') {
      if (fromDbDate(x.actualLwd || x.lwd) > todayIST()) throw unprocessable('Access can be revoked on or after the last working day.');
      const [u] = await db.update(users).set({ status: 'disabled', updatedAt: now }).where(eq(users.employeeId, x.employeeId)).returning({ id: users.id });
      if (u) await revokeAllSessions(u.id);
      exitPatch.accessRevokedAt = now;
      exitPatch.accessRevokedBy = c.userId;
    }
  } else if (key === 'access' && t.doneAt) {
    throw unprocessable('Access revocation cannot be undone here; re-enable the account in Accounts if needed.');
  }

  if (b.supportingFileIds?.length) {
    const verified: string[] = [];
    for (const fid of b.supportingFileIds) {
      const f = await assertAttachable(fid, c.userId, 'exit');
      if (f) verified.push(f);
    }
    if (verified.length) {
      await db.insert(exitTaskSupportingFiles).values(verified.map((fileId) => ({ exitTaskId: t.id, fileId }))).onConflictDoNothing();
    }
  }

  const taskPatch: Partial<typeof exitTasks.$inferInsert> = {
    status: nextStatus,
    doneAt: nextDone ? t.doneAt || now : null,
    doneBy: nextDone ? t.doneBy || c.userId : null,
  };
  if (b.assignedTo !== undefined) taskPatch.assignedTo = b.assignedTo;
  if (b.dueDate !== undefined) taskPatch.dueDate = b.dueDate;
  if (b.note !== undefined) taskPatch.note = b.note;

  await db.update(exitTasks).set(taskPatch).where(eq(exitTasks.id, t.id));
  const tasksNow = await db.select().from(exitTasks).where(eq(exitTasks.exitId, x.id));
  const state = computeApprovedProcessState(tasksNow);
  const [updated] = await db.update(exits).set({ ...exitPatch, ...state }).where(eq(exits.id, x.id)).returning();

  await audit(req, nextDone ? 'Exit clearance completed' : 'Exit clearance updated', 'Exit', x.id, { task: key, status: nextStatus });
  const [hydrated] = await hydrateExits([updated], { includeSettlement: true });
  res.json(hydrated);
};

/** POST /api/v1/exits/:id/revoke-access */
export const postExitsByIdRevokeAccess: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [x] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!x) throw notFound('Exit');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot revoke your own access.');
  if (x.status !== 'Approved' && x.status !== 'Settled') throw conflict('Separation must be approved first.');
  const now = new Date();
  const [u] = await db.update(users).set({ status: 'disabled', updatedAt: now }).where(eq(users.employeeId, x.employeeId)).returning({ id: users.id });
  if (u) await revokeAllSessions(u.id);

  await db
    .update(exitTasks)
    .set({ status: 'Completed', doneAt: now, doneBy: c.userId })
    .where(and(eq(exitTasks.exitId, x.id), eq(exitTasks.key, 'access'), sql`${exitTasks.doneAt} IS NULL`));

  const tasksNow = await db.select().from(exitTasks).where(eq(exitTasks.exitId, x.id));
  const state = x.status === 'Approved' ? computeApprovedProcessState(tasksNow) : {};
  const [updated] = await db
    .update(exits)
    .set({
      accessRevokedAt: now,
      accessRevokedBy: c.userId,
      updatedAt: now,
      ...state,
    })
    .where(eq(exits.id, x.id))
    .returning();

  await audit(req, 'Employee system access deactivated & sessions revoked', 'Exit', x.id, { employeeId: x.employeeId });
  const [hydrated] = await hydrateExits([updated], { includeSettlement: true });
  res.json(hydrated);
};

/** GET /api/v1/exits/:id/settlement */
export const getExitsByIdSettlement: RequestHandler = async (req, res) => {
  const db = getDb();
  const [x] = await db.select().from(exits).where(eq(exits.id, parse(objectId, req.params.id))).limit(1);
  if (!x) throw notFound('Exit');
  const settlementPayment = {
    status: x.settlementPaymentStatus,
    ref: x.settlementPaymentRef,
    paidAt: x.settlementPaymentPaidAt ?? undefined,
    paidBy: x.settlementPaymentPaidBy ?? undefined,
    approvedAt: x.settlementPaymentApprovedAt ?? undefined,
    approvedBy: x.settlementPaymentApprovedBy ?? undefined,
  };
  if (x.status === 'Settled') return res.json({ final: true, ...(x.settlement as any), settlementPayment });
  res.json({ final: false, ...(await previewSettlement(x.id)), exit: undefined, settlementPayment });
};

/** POST /api/v1/exits/:id/settle */
export const postExitsByIdSettle: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const [x] = await db.select().from(exits).where(eq(exits.id, parse(objectId, req.params.id))).limit(1);
  if (!x) throw notFound('Exit');
  if (isSelf(c, x.employeeId)) throw forbidden('You cannot settle your own exit.');
  const settled = await settle(req, x.id);
  await notifyEmployeeSafe(
    x.employeeId,
    'Full & Final Settlement Completed',
    `Your Full & Final Settlement for separation ${x.code} has been finalized.`,
    x.id,
  );
  res.json(settled);
};

/** POST /api/v1/exits/:id/settlement/payment */
export const postExitsByIdSettlementPayment: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ status: z.enum(['Pending', 'Approved', 'Paid']), ref: str(120).optional() }), req.body);
  const [x] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!x) throw notFound('Exit');
  if (x.status !== 'Settled') throw conflict('Finalize settlement before recording payment.');
  if (b.status === 'Paid' && !b.ref) throw badRequest('Provide a payment reference when marking as Paid.');
  const now = new Date();
  const [updated] = await db
    .update(exits)
    .set({
      settlementPaymentStatus: b.status,
      settlementPaymentRef: b.ref ?? x.settlementPaymentRef ?? '',
      ...(b.status === 'Paid' ? { settlementPaymentPaidAt: now, settlementPaymentPaidBy: c.userId } : {}),
      updatedAt: now,
    })
    .where(eq(exits.id, id))
    .returning();
  await audit(req, 'Exit settlement payment updated', 'Exit', x.id, { status: b.status, ref: b.ref });
  const [hydrated] = await hydrateExits([updated], { includeSettlement: true });
  res.json(hydrated);
};

/** GET /api/v1/exits/:id/settlement/pdf */
export const getExitsByIdSettlementPdf: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const [x] = await db.select().from(exits).where(eq(exits.id, parse(objectId, req.params.id))).limit(1);
  if (!x) throw notFound('Exit');
  if (!isHR(c) && !(isSelf(c, x.employeeId) && x.status === 'Settled')) throw forbidden();
  const [emp] = await db.select().from(employees).where(eq(employees.id, x.employeeId)).limit(1);
  const sData = x.status === 'Settled' ? x.settlement : await previewSettlement(x.id);
  const pdf = await generateExitDocumentPdf(
    'F&F Settlement Statement',
    serializeExitBase(x, []),
    emp ? { ...withId(emp), doj: fromDbDate(emp.doj) } : null,
    sData,
  );
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${x.code}-settlement.pdf"`);
  res.send(pdf);
};

/** POST /api/v1/exits/:id/documents */
export const postExitsByIdDocuments: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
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
  const [x] = await db.select().from(exits).where(eq(exits.id, id)).limit(1);
  if (!x) throw notFound('Exit');
  if (!isHR(c) && !isSelf(c, x.employeeId)) throw forbidden();
  if (!isHR(c) && b.docType !== 'Resignation Letter' && b.docType !== 'Handover Confirmation' && b.docType !== 'Other') {
    throw forbidden('Only HR can upload official relieving, experience, termination, or settlement documents.');
  }
  const verifiedFileId = await assertAttachable(b.fileId, c.userId, 'exit');
  if (!verifiedFileId) throw badRequest('Invalid uploaded file.');
  const now = new Date();
  await db.insert(exitDocuments).values({
    exitId: x.id,
    docType: b.docType,
    title: b.title || b.docType,
    fileId: verifiedFileId,
    uploadedBy: c.userId,
    uploadedAt: now,
  });
  await db.update(exits).set({ updatedAt: now }).where(eq(exits.id, x.id));
  await audit(req, 'Exit document uploaded', 'Exit', x.id, { docType: b.docType });
  const [hydrated] = await hydrateExits([x], { includeSettlement: true });
  res.status(201).json(hydrated);
};

/** GET /api/v1/exits/:id/documents/:docType/pdf */
export const getExitsByIdDocumentPdf: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const docType = decodeURIComponent(String(req.params.docType || '')) as ExitDocKind;
  if (!EXIT_DOC_TYPES.includes(docType)) throw badRequest('Unsupported exit document type.');
  const [x] = await db.select().from(exits).where(eq(exits.id, parse(objectId, req.params.id))).limit(1);
  if (!x) throw notFound('Exit');
  if (!isHR(c) && !isSelf(c, x.employeeId)) throw forbidden();
  if (!isHR(c) && ['Relieving Letter', 'Experience Certificate', 'F&F Settlement Statement'].includes(docType) && x.status !== 'Settled') {
    throw forbidden('Official exit documents are available after settlement.');
  }
  const [emp] = await db.select().from(employees).where(eq(employees.id, x.employeeId)).limit(1);
  const sData = docType === 'F&F Settlement Statement' ? (x.status === 'Settled' ? x.settlement : await previewSettlement(x.id)) : undefined;
  const pdf = await generateExitDocumentPdf(
    docType,
    serializeExitBase(x, []),
    emp ? { ...withId(emp), doj: fromDbDate(emp.doj) } : null,
    sData,
  );
  const slug = docType.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${x.code}-${slug}.pdf"`);
  res.send(pdf);
};
