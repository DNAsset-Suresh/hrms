import type { RequestHandler } from 'express';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import {
  candidateCoolingHistory,
  candidates,
  employees,
  offerVersions,
  offers,
  onboardingTaskHistory,
  onboardingTasks,
  onboardings,
  requisitions,
  resumeExtractionDrafts,
  settings,
  workforcePlans,
} from '../db/schema/index.js';
import { fromDbDate, phone10Of, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { isHR, isSelf, visibleEmployeeIds } from '../services/access.js';
import { audit } from '../services/audit.js';
import { createInvite } from '../services/auth.js';
import { ctcAt, revisionsByEmployee } from '../services/compensation.js';
import { sendOfferLetter } from '../services/email.js';
import { createEmployeeRecords } from '../services/employees.js';
import { assertAttachable } from '../services/files.js';
import { polishOfferWithGemini } from '../services/gemini.js';
import { createOfferLetterPdf } from '../services/importExport.js';
import { notifyOnboardingTaskAssigned } from '../services/notifications.js';
import { generateOffer, OFFER_TEMPLATES } from '../services/offers.js';
import {
  computeCoolingFieldsOnReject,
  findActiveCoolingCandidate,
  getCoolingPolicy,
  normalizeCandidateCooling,
} from '../services/recruitmentCooling.js';
import { nextCode } from '../services/sequence.js';
import { getSettings } from '../services/settings.js';
import { withTxn } from '../services/txn.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { dateStr, email, mobilePhone, objectId, parse, reqStr, rupeesToPaise, str, z } from '../validators/common.js';
import { reqSchema } from '../validators/talent.validators.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ONBOARDING_TASK_COLS = {
  id: onboardingTasks.id,
  onboardingId: onboardingTasks.onboardingId,
  sortOrder: onboardingTasks.sortOrder,
  title: onboardingTasks.title,
  description: onboardingTasks.description,
  remarks: onboardingTasks.remarks,
  owner: onboardingTasks.owner,
  dueDate: onboardingTasks.dueDate,
  doneAt: onboardingTasks.doneAt,
  doneBy: onboardingTasks.doneBy,
  doneByName: onboardingTasks.doneByName,
  requiresDocument: onboardingTasks.requiresDocument,
  submittedDocFilename: onboardingTasks.submittedDocFilename,
  submittedDocContentType: onboardingTasks.submittedDocContentType,
  submittedDocSize: onboardingTasks.submittedDocSize,
  submittedDocAt: onboardingTasks.submittedDocAt,
  submittedDocBy: onboardingTasks.submittedDocBy,
  verifiedDocAt: onboardingTasks.verifiedDocAt,
  verifiedDocBy: onboardingTasks.verifiedDocBy,
  verifiedDocByName: onboardingTasks.verifiedDocByName,
};

async function hydrateCandidates(rows: (typeof candidates.$inferSelect)[], reqMap?: Map<string, any>) {
  if (!rows.length) return [];
  const db = getDb();
  const candIds = rows.map((c) => c.id);
  const reqIds = Array.from(new Set(rows.map((c) => c.requisitionId)));
  const [histRows, reqRows] = await Promise.all([
    db
      .select()
      .from(candidateCoolingHistory)
      .where(inArray(candidateCoolingHistory.candidateId, candIds))
      .orderBy(asc(candidateCoolingHistory.rejectedAt)),
    reqMap
      ? Promise.resolve([])
      : reqIds.length
        ? db.select({ id: requisitions.id, code: requisitions.code, title: requisitions.title, dept: requisitions.dept }).from(requisitions).where(inArray(requisitions.id, reqIds))
        : Promise.resolve([]),
  ]);
  const rMap = reqMap ?? new Map(reqRows.map((r) => [r.id, r]));
  const histMap = new Map<string, any[]>();
  for (const h of histRows) {
    const list = histMap.get(h.candidateId) || [];
    list.push(withId(h));
    histMap.set(h.candidateId, list);
  }
  return rows.map((cand) => {
    const req = rMap.get(cand.requisitionId);
    return normalizeCandidateCooling({
      ...withId(cand),
      requisitionId: req ? withId(req) : cand.requisitionId,
      coolingHistory: histMap.get(cand.id) || [],
    });
  });
}

async function hydrateOffers(offerRows: (typeof offers.$inferSelect)[], includeCandidate = false) {
  if (!offerRows.length) return [];
  const db = getDb();
  const offerIds = offerRows.map((o) => o.id);
  const candIds = Array.from(new Set(offerRows.map((o) => o.candidateId)));
  const [vers, cands] = await Promise.all([
    db.select().from(offerVersions).where(inArray(offerVersions.offerId, offerIds)).orderBy(asc(offerVersions.n)),
    includeCandidate
      ? db.select({ id: candidates.id, name: candidates.name, email: candidates.email, stage: candidates.stage }).from(candidates).where(inArray(candidates.id, candIds))
      : Promise.resolve([]),
  ]);
  const verMap = new Map<string, any[]>();
  for (const v of vers) {
    const list = verMap.get(v.offerId) || [];
    list.push(withId(v));
    verMap.set(v.offerId, list);
  }
  const candMap = new Map(cands.map((c) => [c.id, withId(c)]));
  return offerRows.map((o) => ({
    ...withId(o),
    joiningDate: fromDbDate(o.joiningDate),
    candidateId: includeCandidate ? (candMap.get(o.candidateId) ?? o.candidateId) : o.candidateId,
    versions: verMap.get(o.id) || [],
  }));
}

async function hydrateOnboardings(obRows: (typeof onboardings.$inferSelect)[]) {
  if (!obRows.length) return [];
  const db = getDb();
  const obIds = obRows.map((o) => o.id);
  const empIds = Array.from(new Set(obRows.map((o) => o.employeeId)));
  const [taskRows, empRows] = await Promise.all([
    db.select(ONBOARDING_TASK_COLS).from(onboardingTasks).where(inArray(onboardingTasks.onboardingId, obIds)).orderBy(asc(onboardingTasks.sortOrder)),
    empIds.length
      ? db
          .select({
            id: employees.id,
            code: employees.code,
            name: employees.name,
            dept: employees.dept,
            designation: employees.designation,
            doj: employees.doj,
            managerId: employees.managerId,
            status: employees.status,
          })
          .from(employees)
          .where(inArray(employees.id, empIds))
      : Promise.resolve([]),
  ]);
  const mgrIds = Array.from(new Set(empRows.map((e) => e.managerId).filter((x): x is string => Boolean(x))));
  const taskIds = taskRows.map((t) => t.id);
  const [mgrRows, histRows] = await Promise.all([
    mgrIds.length ? db.select({ id: employees.id, code: employees.code, name: employees.name }).from(employees).where(inArray(employees.id, mgrIds)) : Promise.resolve([]),
    taskIds.length ? db.select().from(onboardingTaskHistory).where(inArray(onboardingTaskHistory.taskId, taskIds)).orderBy(asc(onboardingTaskHistory.at)) : Promise.resolve([]),
  ]);
  const mgrMap = new Map(mgrRows.map((m) => [m.id, withId(m)]));
  const empMap = new Map(
    empRows.map((e) => [
      e.id,
      {
        ...withId(e),
        doj: fromDbDate(e.doj),
        managerId: e.managerId ? (mgrMap.get(e.managerId) ?? e.managerId) : null,
      },
    ]),
  );
  const histMap = new Map<string, any[]>();
  for (const h of histRows) {
    const list = histMap.get(h.taskId) || [];
    list.push(withId(h));
    histMap.set(h.taskId, list);
  }
  const tasksByOb = new Map<string, any[]>();
  for (const t of taskRows) {
    const list = tasksByOb.get(t.onboardingId) || [];
    list.push({
      id: t.id,
      _id: t.id,
      title: t.title,
      description: t.description,
      remarks: t.remarks,
      owner: t.owner,
      dueDate: fromDbDate(t.dueDate),
      doneAt: t.doneAt ?? undefined,
      doneBy: t.doneBy ?? undefined,
      doneByName: t.doneByName || '',
      requiresDocument: t.requiresDocument,
      submittedDocument: t.submittedDocAt
        ? {
            filename: t.submittedDocFilename,
            contentType: t.submittedDocContentType,
            size: t.submittedDocSize,
            submittedAt: t.submittedDocAt,
            submittedBy: t.submittedDocBy,
            verifiedAt: t.verifiedDocAt ?? undefined,
            verifiedBy: t.verifiedDocBy ?? undefined,
            verifiedByName: t.verifiedDocByName || '',
          }
        : undefined,
      history: histMap.get(t.id) || [],
    });
    tasksByOb.set(t.onboardingId, list);
  }

  return obRows.map((ob) => ({
    ...withId(ob),
    startedOn: fromDbDate(ob.startedOn),
    employeeId: empMap.get(ob.employeeId) ?? ob.employeeId,
    tasks: tasksByOb.get(ob.id) || [],
  }));
}

// ---------------- Workforce planning ----------------
/** GET /api/v1/talent/workforce */
export const getWorkforce: RequestHandler = async (_req, res) => {
  const db = getDb();
  const s = await getSettings();
  const [plans, emps, reqs] = await Promise.all([
    db.select().from(workforcePlans),
    db.select({ id: employees.id, dept: employees.dept, ctcPaise: employees.ctcPaise }).from(employees).where(ne(employees.status, 'Exited')),
    db.select().from(requisitions).where(inArray(requisitions.status, ['Open', 'On hold'])),
  ]);
  const revs = await revisionsByEmployee(emps.map((e) => e.id));
  const t = todayIST();
  const rows = s.departments.map((dept) => {
    const p = plans.find((x) => x.dept === dept);
    const de = emps.filter((e) => e.dept === dept);
    const cost = de.reduce((sum, e) => sum + ctcAt(e.ctcPaise, revs.get(e.id) || [], t), 0);
    const open = reqs.filter((r) => r.dept === dept).reduce((n, r) => n + (r.openings - r.filled), 0);
    return {
      dept,
      targetHeadcount: p?.headcount ?? null,
      budgetPaise: p?.budgetPaise ?? null,
      headcount: de.length,
      costPaise: cost,
      openPositions: open,
      headcountGap: p ? p.headcount - de.length - open : null,
      budgetGapPaise: p ? p.budgetPaise - cost : null,
      version: p?.version,
    };
  });
  res.json({ rows, note: 'Current cost = sum of annual CTC effective today for active and notice-period employees.' });
};

/** PUT /api/v1/talent/workforce/:dept */
export const putWorkforceByDept: RequestHandler = async (req, res) => {
  const db = getDb();
  const dept = parse(reqStr(80), req.params.dept);
  const b = parse(z.object({ headcount: z.coerce.number().int().min(0).max(100000), budget: rupeesToPaise }), req.body);
  const s = await getSettings();
  if (!s.departments.includes(dept)) throw badRequest('Unknown department.');
  const [p] = await db
    .insert(workforcePlans)
    .values({ dept, headcount: b.headcount, budgetPaise: b.budget })
    .onConflictDoUpdate({
      target: workforcePlans.dept,
      set: { headcount: b.headcount, budgetPaise: b.budget, updatedAt: new Date() },
    })
    .returning();
  await audit(req, 'Workforce plan updated', 'WorkforcePlan', p.id, { dept, headcount: b.headcount });
  res.json(withId(p));
};

// ---------------- Requisitions ----------------
/** GET /api/v1/talent/requisitions */
export const getRequisitions: RequestHandler = async (_req, res) => {
  const db = getDb();
  const [reqs, counts] = await Promise.all([
    db.select().from(requisitions).orderBy(desc(requisitions.createdAt)),
    db
      .select({
        r: candidates.requisitionId,
        s: candidates.stage,
        n: sql<number>`count(*)::int`,
      })
      .from(candidates)
      .groupBy(candidates.requisitionId, candidates.stage),
  ]);
  res.json({
    items: reqs.map((r) => ({
      ...withId(r),
      pipeline: Object.fromEntries(counts.filter((c) => c.r === r.id).map((c) => [c.s, c.n])),
    })),
  });
};

/** POST /api/v1/talent/requisitions */
export const postRequisitions: RequestHandler = async (req, res) => {
  const db = getDb();
  const b = parse(reqSchema, req.body);
  const s = await getSettings();
  if (!s.departments.includes(b.dept)) throw badRequest('Unknown department.');
  const code = await nextCode('requisition', 'JOB-', 3);
  const [r] = await db
    .insert(requisitions)
    .values({
      code,
      title: b.title,
      dept: b.dept,
      location: b.location ?? '',
      band: b.band ?? '',
      openings: b.openings,
      hiringManagerId: b.hiringManagerId ?? null,
    })
    .returning();
  await audit(req, 'Requisition opened', 'Requisition', r.id, { code, openings: b.openings });
  res.status(201).json(withId(r));
};

/** PATCH /api/v1/talent/requisitions/:id */
export const patchRequisitionsById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      title: reqStr(120).optional(),
      location: str(120).optional(),
      band: str(60).optional(),
      openings: z.coerce.number().int().min(1).max(500).optional(),
      status: z.enum(['Open', 'On hold', 'Closed']).optional(),
    }),
    req.body,
  );
  const [r] = await db.select().from(requisitions).where(eq(requisitions.id, id)).limit(1);
  if (!r) throw notFound('Requisition');
  if (b.openings !== undefined && b.openings < r.filled) throw badRequest(`Openings cannot be below the ${r.filled} already filled.`);
  if (r.status === 'Filled' && b.status === 'Open' && (b.openings ?? r.openings) <= r.filled) {
    throw badRequest('All openings are filled. Increase openings to reopen.');
  }
  const nextOpenings = b.openings ?? r.openings;
  let nextStatus = b.status ?? r.status;
  if (r.filled >= nextOpenings && nextStatus === 'Open') nextStatus = 'Filled';

  const patch: Partial<typeof requisitions.$inferInsert> = {
    status: nextStatus,
    updatedAt: new Date(),
  };
  if (b.title !== undefined) patch.title = b.title;
  if (b.location !== undefined) patch.location = b.location;
  if (b.band !== undefined) patch.band = b.band;
  if (b.openings !== undefined) patch.openings = b.openings;

  const [updated] = await db.update(requisitions).set(patch).where(eq(requisitions.id, id)).returning();
  await audit(req, 'Requisition updated', 'Requisition', id, b);
  res.json(withId(updated));
};

// ---------------- Cooling Policy Settings ----------------
/** GET /api/v1/talent/cooling-settings */
export const getCoolingSettings: RequestHandler = async (_req, res) => {
  const { policy, company } = await getCoolingPolicy();
  res.json({ ...policy, company });
};

/** PUT /api/v1/talent/cooling-settings */
export const putCoolingSettings: RequestHandler = async (req, res) => {
  const db = getDb();
  const b = parse(
    z.object({
      enabled: z.boolean(),
      durationDays: z.coerce.number().int().min(1).max(730),
      scope: z.enum(['all_jobs', 'same_position']),
      startTrigger: z.enum(['rejection_date', 'last_interview_date']),
      notificationMessage: reqStr(1000),
    }),
    req.body,
  );
  await db
    .insert(settings)
    .values({ id: 'company', recruitmentCooling: b })
    .onConflictDoUpdate({
      target: settings.id,
      set: { recruitmentCooling: b, updatedAt: new Date() },
    });
  await audit(req, 'Candidate cooling policy updated', 'Settings', 'company', {
    enabled: b.enabled,
    durationDays: b.durationDays,
    scope: b.scope,
    startTrigger: b.startTrigger,
  });
  const { policy, company } = await getCoolingPolicy();
  res.json({ ...policy, company });
};

// ---------------- Candidates ----------------
/** GET /api/v1/talent/candidates */
export const getCandidates: RequestHandler = async (req, res) => {
  const db = getDb();
  const q = parse(z.object({ requisitionId: objectId.optional(), coolingStatus: z.enum(['active', 'eligible_again']).optional() }), req.query);
  const rows = await db
    .select()
    .from(candidates)
    .where(q.requisitionId ? eq(candidates.requisitionId, q.requisitionId) : undefined)
    .orderBy(desc(candidates.createdAt))
    .limit(1000);
  const normalized = await hydrateCandidates(rows);
  const filtered =
    q.coolingStatus === 'active'
      ? normalized.filter((c) => c.coolingStatus === 'active')
      : q.coolingStatus === 'eligible_again'
        ? normalized.filter((c) => c.coolingStatus === 'expired' || c.coolingStatus === 'removed')
        : normalized;
  res.json({ items: filtered });
};

/** POST /api/v1/talent/candidates */
export const postCandidates: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(
    z.object({
      requisitionId: objectId,
      name: reqStr(120),
      email,
      phone: mobilePhone,
      source: str(60).optional(),
      expectedCtc: rupeesToPaise.default(0),
      notes: str(2000).optional(),
      resumeFileId: objectId.optional(),
      resumeDraftId: objectId.optional(),
      overrideCooling: z.boolean().optional(),
    }),
    req.body,
  );
  const [r] = await db.select().from(requisitions).where(eq(requisitions.id, b.requisitionId)).limit(1);
  if (!r || r.status !== 'Open') throw badRequest('Candidates can only be added to open requisitions.');
  const resumeFileId = await assertAttachable(b.resumeFileId, c.userId, 'resume');
  let resumeDraftId: string | null = null;
  let resumeHash = '';
  if (b.resumeDraftId) {
    const [draft] = await db
      .select({ id: resumeExtractionDrafts.id, fileHash: resumeExtractionDrafts.fileHash })
      .from(resumeExtractionDrafts)
      .where(eq(resumeExtractionDrafts.id, b.resumeDraftId))
      .limit(1);
    if (!draft) throw notFound('Resume draft');
    resumeDraftId = draft.id;
    resumeHash = draft.fileHash || '';
  }
  const cooling = await findActiveCoolingCandidate({
    email: b.email,
    phone: b.phone,
    resumeHash: resumeHash || undefined,
    requisitionId: b.requisitionId,
    jobTitle: r.title,
    candidateName: b.name,
  });
  if (cooling && !b.overrideCooling) {
    throw unprocessable(cooling.hrMessage, {
      cooling: {
        ...cooling.previousApplication,
        candidateMessage: cooling.candidateMessage,
        hrMessage: cooling.hrMessage,
      },
    });
  }
  const [cand] = await db
    .insert(candidates)
    .values({
      requisitionId: b.requisitionId,
      name: b.name,
      email: b.email.toLowerCase(),
      phone: b.phone,
      phone10: phone10Of(b.phone),
      source: b.source ?? '',
      expectedCtcPaise: b.expectedCtc,
      notes: b.notes ?? '',
      resumeFileId: resumeFileId ?? null,
      resumeDraftId,
      resumeHash,
    })
    .returning();
  if (resumeDraftId) {
    await db
      .update(resumeExtractionDrafts)
      .set({ status: 'saved', savedCandidateId: cand.id, updatedAt: new Date() })
      .where(eq(resumeExtractionDrafts.id, resumeDraftId));
  }
  await audit(req, 'Candidate added', 'Candidate', cand.id, { requisition: r.code, ...(cooling ? { coolingOverride: true } : {}) });
  res.status(201).json(normalizeCandidateCooling({ ...withId(cand), coolingHistory: [] }));
};

const ALLOWED_MOVES: Record<string, string[]> = {
  Applied: ['Screening', 'Rejected'],
  Screening: ['Interview', 'Rejected', 'Applied'],
  Interview: ['Offer', 'Rejected', 'Screening'],
  Offer: ['Rejected', 'Interview'],
  Rejected: ['Applied'],
  Hired: [],
};

/** POST /api/v1/talent/candidates/:id/stage */
export const postCandidatesByIdStage: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      stage: z.enum(['Applied', 'Screening', 'Interview', 'Offer', 'Rejected']),
      reason: str(1500).optional(),
      overrideCooling: z.boolean().optional(),
    }),
    req.body,
  );
  const [candRow] = await db
    .select({
      cand: candidates,
      req: { id: requisitions.id, code: requisitions.code, title: requisitions.title, dept: requisitions.dept },
    })
    .from(candidates)
    .leftJoin(requisitions, eq(candidates.requisitionId, requisitions.id))
    .where(eq(candidates.id, id))
    .limit(1);
  if (!candRow?.cand) throw notFound('Candidate');
  const cand = candRow.cand;
  const reqDoc = candRow.req;
  if (!ALLOWED_MOVES[cand.stage]?.includes(b.stage)) {
    throw unprocessable(`Cannot move a candidate from ${cand.stage} to ${b.stage}. Hiring uses the Hire action.`);
  }

  let setFields: Partial<typeof candidates.$inferInsert> = { stage: b.stage, updatedAt: new Date() };
  let newHistory: typeof candidateCoolingHistory.$inferInsert | null = null;
  let markRemoved = false;

  if (b.stage === 'Rejected') {
    const rejReason = (b.reason || '').trim() || cand.rejectionReason?.trim() || '';
    if (!rejReason) {
      throw badRequest('Please enter a rejection reason before rejecting this candidate.');
    }
    const { setFields: coolSet, historyEntry } = await computeCoolingFieldsOnReject({
      candidateId: id,
      requisition: reqDoc,
      reason: rejReason,
    });
    setFields = { ...setFields, ...coolSet };
    newHistory = historyEntry;
  } else if (cand.stage === 'Rejected' && b.stage === 'Applied') {
    const cooling = await findActiveCoolingCandidate({
      email: cand.email,
      phone: cand.phone,
      resumeHash: cand.resumeHash,
      requisitionId: String(reqDoc?.id || cand.requisitionId || ''),
      jobTitle: reqDoc?.title,
      candidateName: cand.name,
    });
    if (cooling && !b.overrideCooling) {
      throw unprocessable(cooling.hrMessage, {
        cooling: {
          ...cooling.previousApplication,
          candidateMessage: cooling.candidateMessage,
          hrMessage: cooling.hrMessage,
        },
      });
    }
    if (cand.coolingPeriodUntil && new Date(cand.coolingPeriodUntil) > new Date() && b.overrideCooling) {
      const now = new Date();
      setFields.coolingRemovedAt = now;
      setFields.coolingRemovedBy = c.userId;
      setFields.coolingRemovalReason = b.reason?.trim() || 'HR reconsidered candidate during cooling period';
      setFields.coolingPeriodUntil = null;
      markRemoved = true;
    }
  }

  await withTxn(async (tx) => {
    const [u] = await tx
      .update(candidates)
      .set(setFields)
      .where(and(eq(candidates.id, id), eq(candidates.stage, cand.stage)))
      .returning();
    if (!u) throw conflict('Candidate changed. Refresh and try again.');
    if (newHistory) {
      await tx.insert(candidateCoolingHistory).values(newHistory);
    }
    if (markRemoved) {
      await tx
        .update(candidateCoolingHistory)
        .set({
          status: 'removed',
          removedAt: new Date(),
          removedByName: 'HR Admin',
          removalReason: b.reason?.trim() || 'HR override on reconsider',
        })
        .where(and(eq(candidateCoolingHistory.candidateId, id), eq(candidateCoolingHistory.status, 'active')));
    }
    await audit(req, 'Candidate stage changed', 'Candidate', id, {
      from: cand.stage,
      to: b.stage,
      ...(b.reason ? { reason: b.reason } : {}),
      ...(setFields.coolingPeriodUntil ? { coolingPeriodUntil: setFields.coolingPeriodUntil } : {}),
      ...(b.overrideCooling ? { coolingOverride: true } : {}),
    }, tx);
  });

  const [fresh] = await db.select().from(candidates).where(eq(candidates.id, id)).limit(1);
  const [hydrated] = await hydrateCandidates([fresh!]);
  res.json(hydrated);
};

/** POST /api/v1/talent/candidates/:id/cooling/remove */
export const postCandidatesByIdRemoveCooling: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ reason: reqStr(1000) }), req.body);
  const [cand] = await db.select().from(candidates).where(eq(candidates.id, id)).limit(1);
  if (!cand) throw notFound('Candidate');
  if (!cand.coolingPeriodUntil || new Date(cand.coolingPeriodUntil) <= new Date()) {
    throw badRequest('This candidate does not have an active cooling-off period.');
  }

  const now = new Date();
  const removedByName = c.role === 'hr' ? 'HR Admin' : 'Admin';
  await withTxn(async (tx) => {
    await tx
      .update(candidates)
      .set({
        coolingPeriodUntil: null,
        coolingRemovedAt: now,
        coolingRemovedBy: c.userId,
        coolingRemovalReason: b.reason,
        updatedAt: now,
      })
      .where(eq(candidates.id, id));
    await tx
      .update(candidateCoolingHistory)
      .set({
        status: 'removed',
        removedAt: now,
        removedByName,
        removalReason: b.reason,
      })
      .where(and(eq(candidateCoolingHistory.candidateId, id), eq(candidateCoolingHistory.status, 'active')));
    await audit(req, 'Candidate cooling period removed', 'Candidate', id, {
      candidate: cand.name,
      email: cand.email,
      reason: b.reason,
      previousEligibleDate: cand.coolingPeriodUntil,
    }, tx);
  });

  const [updated] = await db.select().from(candidates).where(eq(candidates.id, id)).limit(1);
  const [hydrated] = await hydrateCandidates([updated!]);
  res.json(hydrated);
};

/** PATCH /api/v1/talent/candidates/:id */
export const patchCandidatesById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      rating: z.coerce.number().int().min(0).max(5).optional(),
      notes: str(2000).optional(),
      expectedCtc: rupeesToPaise.optional(),
      source: str(60).optional(),
    }),
    req.body,
  );
  const patch: Partial<typeof candidates.$inferInsert> = { updatedAt: new Date() };
  if (b.rating !== undefined) patch.rating = b.rating;
  if (b.notes !== undefined) patch.notes = b.notes;
  if (b.expectedCtc !== undefined) patch.expectedCtcPaise = b.expectedCtc;
  if (b.source !== undefined) patch.source = b.source;
  const [u] = await db.update(candidates).set(patch).where(eq(candidates.id, id)).returning();
  if (!u) throw notFound('Candidate');
  res.json(withId(u));
};

/**
 * Hire: one transaction creates the employee, login invitation, onboarding,
 * automatic benefits and mandatory training, and increments the requisition's
 * filled count. Conditional updates make repeats and races fail safely.
 *
 * POST /api/v1/talent/candidates/:id/hire
 */
export const postCandidatesByIdHire: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      managerId: objectId.optional(),
      role: z.enum(['hr', 'manager', 'employee']).default('employee'),
      state: reqStr(60),
      gender: z.enum(['', 'Female', 'Male', 'Non-binary', 'Prefer not to say']).optional(),
      dob: z.union([z.literal(''), dateStr]).optional(),
    }),
    req.body,
  );
  const [cand] = await db.select().from(candidates).where(eq(candidates.id, id)).limit(1);
  if (!cand) throw notFound('Candidate');
  if (cand.hiredEmployeeId || cand.stage === 'Hired') throw conflict('This candidate has already been hired.');
  const [offer] = await db
    .select()
    .from(offers)
    .where(and(eq(offers.candidateId, id), eq(offers.status, 'Accepted')))
    .orderBy(desc(offers.createdAt))
    .limit(1);
  if (!offer) throw unprocessable('Record an accepted offer before hiring.');
  const [existing] = await db.select({ code: employees.code }).from(employees).where(eq(employees.email, cand.email)).limit(1);
  if (existing) throw conflict(`An employee with ${cand.email} already exists (${existing.code}).`);

  const out = await withTxn(async (tx) => {
    const [r] = await tx
      .update(requisitions)
      .set({
        filled: sql`${requisitions.filled} + 1`,
        status: sql`CASE WHEN ${requisitions.filled} + 1 >= ${requisitions.openings} THEN 'Filled' ELSE ${requisitions.status} END`,
        updatedAt: new Date(),
      })
      .where(and(eq(requisitions.id, cand.requisitionId), eq(requisitions.status, 'Open'), sql`${requisitions.filled} < ${requisitions.openings}`))
      .returning();
    if (!r) throw conflict('This requisition is not open or all openings are already filled.');

    const { emp, user } = await createEmployeeRecords(
      req,
      {
        name: cand.name,
        email: cand.email,
        phone: cand.phone,
        doj: fromDbDate(offer.joiningDate),
        dept: offer.dept || r.dept,
        designation: offer.designation,
        managerId: b.managerId || (r.hiringManagerId ? String(r.hiringManagerId) : null),
        role: b.role,
        state: b.state,
        ctcPaise: offer.ctcPaise,
        gender: b.gender,
        dob: b.dob,
      },
      tx,
    );
    const [upd] = await tx
      .update(candidates)
      .set({ stage: 'Hired', hiredEmployeeId: emp.id, updatedAt: new Date() })
      .where(and(eq(candidates.id, id), eq(candidates.stage, 'Offer'), sql`${candidates.hiredEmployeeId} IS NULL`))
      .returning();
    if (!upd) throw conflict('This candidate is not at the Offer stage or was already hired.');
    await audit(req, 'Candidate hired', 'Candidate', id, { employee: emp.code, requisition: r.code }, tx);
    return { emp, user };
  });

  const inv = await createInvite(out.user.id);
  res.status(201).json({
    employeeId: out.emp.id,
    code: out.emp.code,
    setupUrl: inv.url,
    delivery: 'Not emailed. Share the one-time setup link with the new joiner through a trusted channel.',
  });
};

// ---------------- Offers ----------------
/** GET /api/v1/talent/offers/templates */
export const getOffersTemplates: RequestHandler = (_req, res) => {
  res.json({ templates: Object.entries(OFFER_TEMPLATES).map(([k, v]) => ({ key: k, label: v.label })) });
};

/** GET /api/v1/talent/offers */
export const getOffers: RequestHandler = async (req, res) => {
  const db = getDb();
  const q = parse(z.object({ candidateId: objectId.optional() }), req.query);
  const rows = await db
    .select()
    .from(offers)
    .where(q.candidateId ? eq(offers.candidateId, q.candidateId) : undefined)
    .orderBy(desc(offers.createdAt))
    .limit(300);
  res.json({ items: await hydrateOffers(rows, true) });
};

async function factsFor(offer: typeof offers.$inferSelect) {
  const db = getDb();
  const [cand] = await db.select({ name: candidates.name }).from(candidates).where(eq(candidates.id, offer.candidateId)).limit(1);
  return {
    candidateName: cand!.name,
    designation: offer.designation,
    dept: offer.dept || '',
    location: offer.location || '',
    joiningDate: fromDbDate(offer.joiningDate),
    ctcPaise: offer.ctcPaise,
    template: offer.template,
  };
}

/** POST /api/v1/talent/offers */
export const postOffers: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const b = parse(
    z.object({
      candidateId: objectId,
      template: z.enum(Object.keys(OFFER_TEMPLATES) as [string, ...string[]]),
      designation: reqStr(120),
      location: str(120).optional(),
      joiningDate: dateStr,
      ctc: rupeesToPaise,
    }),
    req.body,
  );
  const [candRow] = await db
    .select({
      cand: candidates,
      dept: requisitions.dept,
    })
    .from(candidates)
    .leftJoin(requisitions, eq(candidates.requisitionId, requisitions.id))
    .where(eq(candidates.id, b.candidateId))
    .limit(1);
  if (!candRow?.cand) throw notFound('Candidate');
  const cand = candRow.cand;
  if (cand.stage !== 'Offer') throw unprocessable('Move the candidate to the Offer stage before drafting a letter.');
  if (b.joiningDate < todayIST()) throw badRequest('Joining date cannot be in the past.');
  const [activeOffer] = await db
    .select({ id: offers.id })
    .from(offers)
    .where(and(eq(offers.candidateId, b.candidateId), inArray(offers.status, ['Draft', 'Sent', 'Accepted'])))
    .limit(1);
  if (activeOffer) throw conflict('This candidate already has an active offer. Withdraw it first.');
  const dept = candRow.dept || '';
  const draft = { candidateId: b.candidateId, template: b.template, designation: b.designation, dept, location: b.location || '', joiningDate: b.joiningDate, ctcPaise: b.ctc };
  const body = await generateOffer({ ...draft, candidateName: cand.name });

  const o = await withTxn(async (tx) => {
    const [created] = await tx.insert(offers).values({ ...draft, status: 'Draft' }).returning();
    await tx.insert(offerVersions).values({ offerId: created.id, n: 1, body, source: 'template', byUserId: c.userId });
    await audit(req, 'Offer drafted', 'Offer', created.id, { template: b.template }, tx);
    return created;
  });
  const [hydrated] = await hydrateOffers([o]);
  res.status(201).json(hydrated);
};

/** PATCH /api/v1/talent/offers/:id/joining-date */
export const patchOffersByIdJoiningDate: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ joiningDate: dateStr }), req.body);
  if (b.joiningDate < todayIST()) throw badRequest('Joining date cannot be in the past.');
  const [o] = await db.select().from(offers).where(eq(offers.id, id)).limit(1);
  if (!o) throw notFound('Offer');
  if (o.status !== 'Draft' && o.status !== 'Sent') {
    throw unprocessable('Only Draft or Sent offers can update the joining date.');
  }
  const prevDate = fromDbDate(o.joiningDate);
  const facts = await factsFor(o);
  const newBody = o.status === 'Draft' ? await generateOffer({ ...facts, joiningDate: b.joiningDate }) : null;

  const updated = await withTxn(async (tx) => {
    const [u] = await tx
      .update(offers)
      .set({ joiningDate: b.joiningDate, updatedAt: new Date() })
      .where(eq(offers.id, id))
      .returning();
    if (newBody !== null) {
      const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(offerVersions).where(eq(offerVersions.offerId, id));
      await tx.insert(offerVersions).values({ offerId: id, n: count + 1, body: newBody, source: 'template', byUserId: c.userId });
    }
    await audit(req, 'Offer joining date updated', 'Offer', id, { from: prevDate, to: b.joiningDate }, tx);
    return u;
  });
  const [hydrated] = await hydrateOffers([updated]);
  res.json(hydrated);
};

/** POST /api/v1/talent/offers/:id/versions */
export const postOffersByIdVersions: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ body: z.string().min(50).max(20000), expectedVersion: z.number().int() }), req.body);
  const updated = await withTxn(async (tx) => {
    await tx.execute(sql`SELECT id FROM offers WHERE id = ${id} FOR UPDATE`);
    const [o] = await tx.select().from(offers).where(eq(offers.id, id)).limit(1);
    if (!o) throw notFound('Offer');
    if (o.status !== 'Draft') throw unprocessable('Only draft offers can be edited.');
    const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(offerVersions).where(eq(offerVersions.offerId, id));
    if (count !== b.expectedVersion) throw conflict('A newer version exists. Reload before saving.');
    await tx.insert(offerVersions).values({ offerId: id, n: count + 1, body: b.body, source: 'edit', byUserId: c.userId });
    const [saved] = await tx.update(offers).set({ updatedAt: new Date() }).where(eq(offers.id, id)).returning();
    return saved;
  });
  const [hydrated] = await hydrateOffers([updated]);
  res.json(hydrated);
};

/** POST /api/v1/talent/offers/:id/polish */
export const postOffersByIdPolish: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [o] = await db.select().from(offers).where(eq(offers.id, id)).limit(1);
  if (!o) throw notFound('Offer');
  if (o.status !== 'Draft') throw unprocessable('Only draft offers can be polished.');
  const vers = await db.select().from(offerVersions).where(eq(offerVersions.offerId, id)).orderBy(asc(offerVersions.n));
  const latest = vers[vers.length - 1];
  if (!latest?.body) throw badRequest('Offer has no draft body to polish.');
  const facts = await factsFor(o);
  const result = await polishOfferWithGemini(latest.body, facts);
  res.json({
    proposal: result.polishedText,
    original: latest.body,
    protectedFacts: result.protectedFacts,
    model: result.modelUsed,
    expectedVersion: vers.length,
  });
};

/** POST /api/v1/talent/offers/:id/send-email */
export const postOffersByIdSendEmail: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      email: email.optional(),
      updateCandidateEmail: z.boolean().optional(),
    }),
    req.body || {},
  );
  const [o] = await db.select().from(offers).where(eq(offers.id, id)).limit(1);
  if (!o) throw notFound('Offer');
  if (o.status !== 'Draft' && o.status !== 'Sent') {
    throw unprocessable('Only Draft or Sent offers can be emailed.');
  }
  const [cand] = await db.select().from(candidates).where(eq(candidates.id, o.candidateId)).limit(1);
  const targetEmail = (b.email || cand?.email || '').trim().toLowerCase();
  if (!targetEmail) throw badRequest('Candidate has no email address on file.');

  if (b.updateCandidateEmail && b.email && cand && targetEmail !== cand.email) {
    const [dup] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .where(and(eq(candidates.requisitionId, cand.requisitionId), eq(candidates.email, targetEmail), ne(candidates.id, cand.id)))
      .limit(1);
    if (dup) throw conflict('Another candidate in this requisition already uses that email address.');
    await db.update(candidates).set({ email: targetEmail, updatedAt: new Date() }).where(eq(candidates.id, cand.id));
  }

  const [latest] = await db.select().from(offerVersions).where(eq(offerVersions.offerId, id)).orderBy(desc(offerVersions.n)).limit(1);
  if (!latest?.body) throw badRequest('Offer letter has no content.');

  const pdfBuffer = await createOfferLetterPdf(latest.body, cand!.name, o.designation);
  const mailResult = await sendOfferLetter({
    to: targetEmail,
    candidateName: cand!.name,
    designation: o.designation,
    letterText: latest.body,
    pdfBuffer,
  });

  if (!mailResult.ok) {
    throw badRequest(`Email delivery failed: ${mailResult.error || mailResult.note || 'SMTP not configured'}`);
  }

  let status = o.status;
  if (o.status === 'Draft') {
    const [u] = await db.update(offers).set({ status: 'Sent', sentAt: new Date(), updatedAt: new Date() }).where(eq(offers.id, id)).returning();
    status = u.status;
  }
  await audit(req, 'Offer emailed to candidate', 'Offer', id, { to: targetEmail, messageId: mailResult.messageId });
  res.json({ ok: true, status, message: `Offer letter with PDF attachment sent to ${targetEmail}.` });
};

/** GET /api/v1/talent/offers/:id/pdf */
export const getOffersByIdPdf: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [o] = await db.select().from(offers).where(eq(offers.id, id)).limit(1);
  if (!o) throw notFound('Offer');
  const [[cand], [latest]] = await Promise.all([
    db.select({ name: candidates.name }).from(candidates).where(eq(candidates.id, o.candidateId)).limit(1),
    db.select().from(offerVersions).where(eq(offerVersions.offerId, id)).orderBy(desc(offerVersions.n)).limit(1),
  ]);
  const candName = cand?.name || 'Candidate';
  if (!latest?.body) throw badRequest('Offer letter has no content.');

  const pdfBuffer = await createOfferLetterPdf(latest.body, candName, o.designation);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="Offer-Letter-${candName.replace(/\W+/g, '-')}.pdf"`);
  res.send(pdfBuffer);
};

const OFFER_MOVES: Record<string, string[]> = { Draft: ['Sent', 'Withdrawn'], Sent: ['Accepted', 'Declined', 'Withdrawn'] };

/** POST /api/v1/talent/offers/:id/status */
export const postOffersByIdStatus: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ status: z.enum(['Sent', 'Accepted', 'Declined', 'Withdrawn']) }), req.body);
  const [o] = await db.select().from(offers).where(eq(offers.id, id)).limit(1);
  if (!o) throw notFound('Offer');
  if (!OFFER_MOVES[o.status]?.includes(b.status)) throw unprocessable(`Cannot change an offer from ${o.status} to ${b.status}.`);
  const now = new Date();
  const [u] = await db
    .update(offers)
    .set({
      status: b.status,
      ...(b.status === 'Sent' ? { sentAt: now } : { respondedAt: now }),
      updatedAt: now,
    })
    .where(and(eq(offers.id, id), eq(offers.status, o.status)))
    .returning();
  if (!u) throw conflict('Offer changed. Refresh and try again.');
  if (b.status === 'Declined') {
    await db
      .update(candidates)
      .set({ stage: 'Rejected', updatedAt: now })
      .where(and(eq(candidates.id, o.candidateId), eq(candidates.stage, 'Offer')));
  }
  await audit(req, `Offer marked ${b.status}`, 'Offer', id, {});
  const [hydrated] = await hydrateOffers([u]);
  res.json({
    ...hydrated,
    note: b.status === 'Sent' ? 'Marked as sent. DNAsset HRMS did not email the letter; send the downloaded copy yourself.' : undefined,
  });
};

async function isItStaff(c: any) {
  if (c.permissions?.includes('it')) return true;
  if (!c.employeeId) return false;
  const db = getDb();
  const [row] = await db
    .select({ id: employees.id })
    .from(employees)
    .where(and(eq(employees.id, c.employeeId), eq(employees.dept, 'IT'), ne(employees.status, 'Exited')))
    .limit(1);
  return Boolean(row);
}

// ---------------- Onboarding ----------------
function buildOnboardingProgress(taskRows: { doneAt?: Date | null; dueDate?: string | null }[], today: string) {
  const total = taskRows.length;
  const done = taskRows.filter((t) => Boolean(t.doneAt)).length;
  const pending = total - done;
  const overdue = taskRows.filter((t) => !t.doneAt && t.dueDate && t.dueDate < today).length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const onboardingStatus = total > 0 && done === total ? 'Completed' : done > 0 ? 'In Progress' : 'Not Started';
  return { done, total, pending, overdue, pct, onboardingStatus };
}

/** GET /api/v1/talent/onboarding */
export const getOnboarding: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const unrestricted = isHR(c) || (await isItStaff(c));
  let scopeIds: string[] | null = null;
  if (!unrestricted) {
    scopeIds = await visibleEmployeeIds(c);
    if (scopeIds !== null && !scopeIds.length) return res.json({ items: [] });
  }
  const obRows = await db
    .select()
    .from(onboardings)
    .where(scopeIds !== null ? inArray(onboardings.employeeId, scopeIds) : undefined)
    .orderBy(desc(onboardings.createdAt))
    .limit(500);
  const hydrated = await hydrateOnboardings(obRows);
  const today = todayIST();
  res.json({
    items: hydrated.map((o) => {
      const progress = buildOnboardingProgress(o.tasks, today);
      return { ...o, progress, onboardingStatus: progress.onboardingStatus };
    }),
  });
};

/** GET /api/v1/talent/onboarding/employee/:employeeId */
export const getOnboardingByEmployee: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const rawId = String(req.params.employeeId || '').trim();
  const [empDoc] = UUID_RE.test(rawId)
    ? await db.select({ id: employees.id, managerId: employees.managerId }).from(employees).where(eq(employees.id, rawId)).limit(1)
    : await db.select({ id: employees.id, managerId: employees.managerId }).from(employees).where(eq(employees.code, rawId.toUpperCase())).limit(1);
  if (!empDoc) throw notFound('Employee');

  const allowed =
    isHR(c) ||
    (await isItStaff(c)) ||
    isSelf(c, empDoc.id) ||
    (c.role === 'manager' && String(empDoc.managerId) === String(c.employeeId));
  if (!allowed) throw forbidden('You do not have permission to view this employee onboarding.');

  const [ob] = await db.select().from(onboardings).where(eq(onboardings.employeeId, empDoc.id)).limit(1);
  if (!ob) throw notFound('Onboarding');
  const [hydrated] = await hydrateOnboardings([ob]);
  const progress = buildOnboardingProgress(hydrated.tasks, todayIST());
  res.json({ ...hydrated, progress, onboardingStatus: progress.onboardingStatus });
};

async function canUpdateTask(c: any, ob: { employeeId: string }, owner: string) {
  if (isHR(c)) return true;
  if (owner === 'Employee') return isSelf(c, ob.employeeId);
  if (owner === 'IT') return isItStaff(c);
  if (owner === 'Manager') {
    const db = getDb();
    const [e] = await db.select({ managerId: employees.managerId }).from(employees).where(eq(employees.id, ob.employeeId)).limit(1);
    return c.role === 'manager' && !!e && String(e.managerId) === String(c.employeeId);
  }
  return false;
}

/** POST /api/v1/talent/onboarding/:id/tasks/:taskId */
export const postOnboardingByIdTasksByTaskId: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const taskId = parse(objectId, req.params.taskId);
  const b = parse(z.object({ done: z.boolean().optional(), reason: str(400).optional(), remarks: str(500).optional() }), req.body);
  const [ob] = await db.select().from(onboardings).where(eq(onboardings.id, id)).limit(1);
  if (!ob) throw notFound('Onboarding');
  const [t] = await db.select(ONBOARDING_TASK_COLS).from(onboardingTasks).where(and(eq(onboardingTasks.id, taskId), eq(onboardingTasks.onboardingId, id))).limit(1);
  if (!t) throw notFound('Task');
  if (!(await canUpdateTask(c, ob, t.owner))) {
    throw forbidden(`Only ${t.owner === 'Employee' ? 'the employee' : t.owner === 'Manager' ? 'the reporting manager' : 'HR'} or HR can update this task.`);
  }

  const nextDone = b.done !== undefined ? b.done : Boolean(t.doneAt);
  const alreadySame = Boolean(t.doneAt) === nextDone;
  const now = new Date();
  const taskPatch: Partial<typeof onboardingTasks.$inferInsert> = {};
  if (b.remarks !== undefined) taskPatch.remarks = b.remarks;

  if (!alreadySame) {
    if (nextDone) {
      if (t.requiresDocument && !t.verifiedDocAt) {
        throw unprocessable(
          t.submittedDocAt
            ? 'HR must verify the submitted document before marking this task completed.'
            : 'The required document must be submitted and verified by HR before marking this task completed.',
        );
      }
      taskPatch.doneAt = now;
      taskPatch.doneBy = c.userId;
      taskPatch.doneByName = c.displayName;
      await db.insert(onboardingTaskHistory).values({
        taskId: t.id,
        action: 'completed',
        at: now,
        byUserId: c.userId,
        byName: c.displayName,
      });
    } else {
      await db.insert(onboardingTaskHistory).values({
        taskId: t.id,
        action: 'reopened',
        at: now,
        byUserId: c.userId,
        byName: c.displayName,
        reason: b.reason?.trim() || '',
        originalDoneAt: t.doneAt ?? null,
        originalDoneByName: t.doneByName || '',
      });
      taskPatch.doneAt = null;
      taskPatch.doneBy = null;
      taskPatch.doneByName = '';
    }
    await db.update(onboardingTasks).set(taskPatch).where(eq(onboardingTasks.id, t.id));
    await db.update(onboardings).set({ updatedAt: now }).where(eq(onboardings.id, ob.id));
    await audit(req, nextDone ? 'Onboarding task completed' : 'Onboarding task reopened', 'Onboarding', id, {
      task: t.title,
      ...(b.reason ? { reason: b.reason.trim() } : {}),
    });
  } else if (b.remarks !== undefined) {
    await db.update(onboardingTasks).set({ remarks: b.remarks }).where(eq(onboardingTasks.id, t.id));
    await db.update(onboardings).set({ updatedAt: now }).where(eq(onboardings.id, ob.id));
  }

  const [freshOb] = await db.select().from(onboardings).where(eq(onboardings.id, id)).limit(1);
  const [hydrated] = await hydrateOnboardings([freshOb!]);
  res.json({
    ...hydrated,
    progress: { done: hydrated.tasks.filter((x: any) => x.doneAt).length, total: hydrated.tasks.length },
  });
};

/** POST /api/v1/talent/onboarding/:id/tasks */
export const postOnboardingByIdTasks: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      title: reqStr(200),
      description: str(500).optional(),
      remarks: str(500).optional(),
      owner: z.enum(['HR', 'Employee', 'Manager', 'IT', 'Finance']),
      dueDate: dateStr.optional(),
      requiresDocument: z.boolean().optional().default(false),
    }),
    req.body,
  );
  const [ob] = await db.select().from(onboardings).where(eq(onboardings.id, id)).limit(1);
  if (!ob) throw notFound('Onboarding');
  const [{ maxOrder }] = await db
    .select({ maxOrder: sql<number>`coalesce(max(${onboardingTasks.sortOrder}), -1)::int` })
    .from(onboardingTasks)
    .where(eq(onboardingTasks.onboardingId, id));

  const [added] = await db
    .insert(onboardingTasks)
    .values({
      onboardingId: ob.id,
      sortOrder: maxOrder + 1,
      title: b.title,
      description: b.description ?? '',
      remarks: b.remarks ?? '',
      owner: b.owner,
      dueDate: b.dueDate ?? null,
      requiresDocument: b.requiresDocument,
    })
    .returning(ONBOARDING_TASK_COLS);
  await db.update(onboardings).set({ updatedAt: new Date() }).where(eq(onboardings.id, id));

  if (b.owner === 'Employee' && added) {
    await notifyOnboardingTaskAssigned({
      onboardingId: ob.id,
      taskId: added.id,
      employeeId: ob.employeeId,
      taskTitle: b.title,
      dueDate: b.dueDate,
      assignerName: ctx(req).displayName,
    });
  }
  await audit(req, 'Onboarding task added', 'Onboarding', id, { task: b.title });
  const [hydrated] = await hydrateOnboardings([ob]);
  res.json(hydrated);
};

/** POST /api/v1/talent/onboarding/:id/tasks/:taskId/document */
export const postOnboardingTaskDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const taskId = parse(objectId, req.params.taskId);
  const b = parse(
    z.object({
      filename: reqStr(200),
      contentType: z.enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
      size: z.number().int().min(1).max(5 * 1024 * 1024, 'Document must be 5 MB or smaller.'),
      dataBase64: z.string().min(4).max(7_500_000, 'Document exceeds 5 MB limit.'),
    }),
    req.body,
  );
  const [ob] = await db.select().from(onboardings).where(eq(onboardings.id, id)).limit(1);
  if (!ob) throw notFound('Onboarding');
  if (!isHR(c) && !isSelf(c, ob.employeeId)) throw forbidden('Only the employee or HR can upload a document for this task.');
  const [t] = await db.select(ONBOARDING_TASK_COLS).from(onboardingTasks).where(and(eq(onboardingTasks.id, taskId), eq(onboardingTasks.onboardingId, id))).limit(1);
  if (!t) throw notFound('Task');

  const now = new Date();
  await db
    .update(onboardingTasks)
    .set({
      submittedDocFilename: b.filename,
      submittedDocContentType: b.contentType,
      submittedDocSize: b.size,
      submittedDocData: Buffer.from(b.dataBase64, 'base64'),
      submittedDocAt: now,
      submittedDocBy: c.userId,
      verifiedDocAt: null,
      verifiedDocBy: null,
      verifiedDocByName: '',
    })
    .where(eq(onboardingTasks.id, t.id));
  await db.insert(onboardingTaskHistory).values({
    taskId: t.id,
    action: 'document_submitted',
    at: now,
    byUserId: c.userId,
    byName: c.displayName,
    reason: b.filename,
  });
  await db.update(onboardings).set({ updatedAt: now }).where(eq(onboardings.id, id));
  await audit(req, 'Onboarding document submitted', 'Onboarding', id, { task: t.title, filename: b.filename });
  res.json({ ok: true, filename: b.filename });
};

/** GET /api/v1/talent/onboarding/:id/tasks/:taskId/document */
export const getOnboardingTaskDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const taskId = parse(objectId, req.params.taskId);
  const [ob] = await db.select().from(onboardings).where(eq(onboardings.id, id)).limit(1);
  if (!ob) throw notFound('Onboarding');
  if (!isHR(c) && !isSelf(c, ob.employeeId)) throw forbidden('Only the employee or HR can view this document.');
  const [t] = await db
    .select({
      submittedDocFilename: onboardingTasks.submittedDocFilename,
      submittedDocContentType: onboardingTasks.submittedDocContentType,
      submittedDocData: onboardingTasks.submittedDocData,
    })
    .from(onboardingTasks)
    .where(and(eq(onboardingTasks.id, taskId), eq(onboardingTasks.onboardingId, id)))
    .limit(1);
  if (!t || !t.submittedDocData) throw notFound('Document');
  res.json({
    filename: t.submittedDocFilename,
    contentType: t.submittedDocContentType,
    dataBase64: t.submittedDocData.toString('base64'),
  });
};

/** POST /api/v1/talent/onboarding/:id/tasks/:taskId/verify-document */
export const postOnboardingTaskVerifyDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const taskId = parse(objectId, req.params.taskId);
  const [ob] = await db.select().from(onboardings).where(eq(onboardings.id, id)).limit(1);
  if (!ob) throw notFound('Onboarding');
  const [t] = await db.select(ONBOARDING_TASK_COLS).from(onboardingTasks).where(and(eq(onboardingTasks.id, taskId), eq(onboardingTasks.onboardingId, id))).limit(1);
  if (!t) throw notFound('Task');
  if (!t.submittedDocAt) throw unprocessable('No document has been submitted for this task yet.');
  const now = new Date();
  await db
    .update(onboardingTasks)
    .set({
      verifiedDocAt: now,
      verifiedDocBy: c.userId,
      verifiedDocByName: c.displayName,
    })
    .where(eq(onboardingTasks.id, t.id));
  await db.insert(onboardingTaskHistory).values({
    taskId: t.id,
    action: 'document_verified',
    at: now,
    byUserId: c.userId,
    byName: c.displayName,
    reason: t.submittedDocFilename,
  });
  await db.update(onboardings).set({ updatedAt: now }).where(eq(onboardings.id, id));
  await audit(req, 'Onboarding document verified', 'Onboarding', id, { task: t.title, filename: t.submittedDocFilename });
  res.json({ ok: true });
};

/** PATCH /api/v1/talent/onboarding/:id/tasks/:taskId */
export const patchOnboardingByIdTasksByTaskId: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const taskId = parse(objectId, req.params.taskId);
  const [ob] = await db.select().from(onboardings).where(eq(onboardings.id, id)).limit(1);
  if (!ob) throw notFound('Onboarding');
  const [t] = await db.select(ONBOARDING_TASK_COLS).from(onboardingTasks).where(and(eq(onboardingTasks.id, taskId), eq(onboardingTasks.onboardingId, id))).limit(1);
  if (!t) throw notFound('Task');
  const b = parse(
    z.object({
      title: reqStr(200).optional(),
      description: str(500).optional(),
      remarks: str(500).optional(),
      dueDate: dateStr.optional(),
      owner: z.enum(['HR', 'Employee', 'Manager', 'IT', 'Finance']).optional(),
      requiresDocument: z.boolean().optional(),
      remove: z.boolean().optional(),
    }),
    req.body,
  );
  if (b.remove) {
    await db.delete(onboardingTasks).where(eq(onboardingTasks.id, t.id));
  } else {
    const patch: Partial<typeof onboardingTasks.$inferInsert> = {};
    if (b.title !== undefined) patch.title = b.title;
    if (b.description !== undefined) patch.description = b.description;
    if (b.remarks !== undefined) patch.remarks = b.remarks;
    if (b.dueDate !== undefined) patch.dueDate = b.dueDate;
    if (b.owner !== undefined) patch.owner = b.owner;
    if (b.requiresDocument !== undefined) patch.requiresDocument = b.requiresDocument;
    if (Object.keys(patch).length) await db.update(onboardingTasks).set(patch).where(eq(onboardingTasks.id, t.id));
  }
  await db.update(onboardings).set({ updatedAt: new Date() }).where(eq(onboardings.id, id));
  const [hydrated] = await hydrateOnboardings([ob]);
  res.json(hydrated);
};
