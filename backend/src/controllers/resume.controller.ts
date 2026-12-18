import type { RequestHandler } from 'express';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import multer from 'multer';
import { getDb } from '../config/db.js';
import {
  candidateCoolingHistory,
  candidates,
  requisitions,
  resumeDraftDuplicateCandidates,
  resumeExtractionDrafts,
} from '../db/schema/index.js';
import { phone10Of, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { audit } from '../services/audit.js';
import { buildIdentityOrQuery, findActiveCoolingCandidate, normalizeCandidateCooling } from '../services/recruitmentCooling.js';
import {
  computeFileHash,
  extractResumeText,
  MAX_RESUME_BYTES,
  parseResumeText,
  validateResumeBuffer,
} from '../services/resumeParser.js';
import { badRequest, notFound, unprocessable } from '../utils/errors.js';
import { objectId, parse, reqStr, str, z } from '../validators/common.js';

export const resumeUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_RESUME_BYTES,
    files: 10,
  },
}).array('resumes', 10);

const DRAFT_COLUMNS = {
  id: resumeExtractionDrafts.id,
  requisitionId: resumeExtractionDrafts.requisitionId,
  uploadedBy: resumeExtractionDrafts.uploadedBy,
  filename: resumeExtractionDrafts.filename,
  contentType: resumeExtractionDrafts.contentType,
  size: resumeExtractionDrafts.size,
  fileHash: resumeExtractionDrafts.fileHash,
  status: resumeExtractionDrafts.status,
  errorMessage: resumeExtractionDrafts.errorMessage,
  extracted: resumeExtractionDrafts.extracted,
  fieldStatus: resumeExtractionDrafts.fieldStatus,
  savedCandidateId: resumeExtractionDrafts.savedCandidateId,
  notes: resumeExtractionDrafts.notes,
  source: resumeExtractionDrafts.source,
  version: resumeExtractionDrafts.version,
  createdAt: resumeExtractionDrafts.createdAt,
  updatedAt: resumeExtractionDrafts.updatedAt,
};

async function findDuplicates(opts: { email?: string; phone?: string; fileHash?: string }) {
  const orConds = buildIdentityOrQuery({ email: opts.email, phone: opts.phone, resumeHash: opts.fileHash });
  if (!orConds.length) return [];
  const db = getDb();
  const rows = await db
    .select({
      cand: {
        id: candidates.id,
        name: candidates.name,
        email: candidates.email,
        phone: candidates.phone,
        stage: candidates.stage,
        requisitionId: candidates.requisitionId,
        currentDesignation: candidates.currentDesignation,
        currentCompany: candidates.currentCompany,
        experienceLabel: candidates.experienceLabel,
        rejectedAt: candidates.rejectedAt,
        rejectionReason: candidates.rejectionReason,
        coolingStartedAt: candidates.coolingStartedAt,
        coolingPeriodUntil: candidates.coolingPeriodUntil,
        coolingDurationDays: candidates.coolingDurationDays,
        coolingScope: candidates.coolingScope,
        coolingReason: candidates.coolingReason,
        coolingRemovedAt: candidates.coolingRemovedAt,
        coolingRemovalReason: candidates.coolingRemovalReason,
        createdAt: candidates.createdAt,
      },
      req: { id: requisitions.id, code: requisitions.code, title: requisitions.title, dept: requisitions.dept },
    })
    .from(candidates)
    .leftJoin(requisitions, eq(candidates.requisitionId, requisitions.id))
    .where(or(...orConds))
    .limit(5);

  const candIds = rows.map((r) => r.cand.id);
  const histRows = candIds.length
    ? await db.select().from(candidateCoolingHistory).where(inArray(candidateCoolingHistory.candidateId, candIds))
    : [];
  const histMap = new Map<string, (typeof histRows)[number][]>();
  for (const h of histRows) {
    const list = histMap.get(h.candidateId) || [];
    list.push(h);
    histMap.set(h.candidateId, list);
  }

  return rows.map(({ cand, req }) =>
    normalizeCandidateCooling({
      ...withId(cand),
      requisitionId: req?.id ? withId(req) : cand.requisitionId,
      coolingHistory: (histMap.get(cand.id) || []).map((h) => withId(h)),
    }),
  );
}

async function syncDraftDuplicates(draftId: string, dupCandidateIds: string[]) {
  const db = getDb();
  await db.delete(resumeDraftDuplicateCandidates).where(eq(resumeDraftDuplicateCandidates.draftId, draftId));
  if (dupCandidateIds.length) {
    const unique = Array.from(new Set(dupCandidateIds));
    await db
      .insert(resumeDraftDuplicateCandidates)
      .values(unique.map((candidateId) => ({ draftId, candidateId })))
      .onConflictDoNothing();
  }
}

/** POST /api/v1/talent/resumes/upload */
export const postUploadResumes: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const files = (req.files as Express.Multer.File[]) || [];
  if (!files.length) throw badRequest('Please select at least one PDF or DOCX resume to upload.');

  const requisitionIdRaw = req.body?.requisitionId;
  let requisitionId: string | undefined;
  if (requisitionIdRaw) {
    requisitionId = parse(objectId, requisitionIdRaw);
    const [exists] = await db.select({ id: requisitions.id }).from(requisitions).where(eq(requisitions.id, requisitionId)).limit(1);
    if (!exists) throw badRequest('Selected job requisition was not found.');
  }

  const results: any[] = [];

  for (const file of files) {
    const fileHash = computeFileHash(file.buffer);
    let ext: 'pdf' | 'docx';
    let contentType: string;

    try {
      const v = validateResumeBuffer(file);
      ext = v.ext;
      contentType = v.contentType;
    } catch (err: any) {
      results.push({
        filename: file.originalname,
        size: file.size,
        status: 'failed',
        errorMessage: err?.message || 'Invalid resume file.',
      });
      continue;
    }

    const baseDraft = {
      requisitionId: requisitionId ?? null,
      uploadedBy: c.userId,
      filename: file.originalname.replace(/[^\w.\- ()]/g, '_'),
      contentType,
      size: file.size,
      fileHash,
      data: file.buffer,
    };

    try {
      const rawText = await extractResumeText(file.buffer, ext);
      const parsed = parseResumeText(rawText);
      const { fieldStatus, ...extracted } = parsed;
      const dupes = await findDuplicates({ email: extracted.email, phone: extracted.phone, fileHash });

      const [draft] = await db
        .insert(resumeExtractionDrafts)
        .values({
          ...baseDraft,
          status: 'ready',
          extracted,
          fieldStatus,
        })
        .returning(DRAFT_COLUMNS);

      const dupIds = dupes.map((d) => d.id);
      await syncDraftDuplicates(draft.id, dupIds);
      await audit(req, 'Resume uploaded and parsed', 'ResumeExtractionDraft', draft.id, {
        filename: draft.filename,
        duplicatesFound: dupes.length,
      });
      results.push({ ...withId(draft), duplicateCandidateIds: dupIds });
    } catch (err: any) {
      const [draft] = await db
        .insert(resumeExtractionDrafts)
        .values({
          ...baseDraft,
          status: 'failed',
          errorMessage: err?.message || 'Unable to extract text from resume.',
        })
        .returning(DRAFT_COLUMNS);
      results.push({ ...withId(draft), duplicateCandidateIds: [] });
    }
  }

  res.status(201).json({ items: results });
};

/** GET /api/v1/talent/resumes/drafts */
export const getResumeDrafts: RequestHandler = async (_req, res) => {
  const db = getDb();
  const rows = await db
    .select({
      draft: DRAFT_COLUMNS,
      req: { id: requisitions.id, code: requisitions.code, title: requisitions.title, dept: requisitions.dept, status: requisitions.status },
      saved: { id: candidates.id, name: candidates.name, email: candidates.email, stage: candidates.stage },
    })
    .from(resumeExtractionDrafts)
    .leftJoin(requisitions, eq(resumeExtractionDrafts.requisitionId, requisitions.id))
    .leftJoin(candidates, eq(resumeExtractionDrafts.savedCandidateId, candidates.id))
    .orderBy(desc(resumeExtractionDrafts.createdAt))
    .limit(200);

  const draftIds = rows.map((r) => r.draft.id);
  const dupLinks = draftIds.length
    ? await db
        .select({
          draftId: resumeDraftDuplicateCandidates.draftId,
          cand: { id: candidates.id, name: candidates.name, email: candidates.email, phone: candidates.phone, stage: candidates.stage },
        })
        .from(resumeDraftDuplicateCandidates)
        .innerJoin(candidates, eq(resumeDraftDuplicateCandidates.candidateId, candidates.id))
        .where(inArray(resumeDraftDuplicateCandidates.draftId, draftIds))
    : [];
  const dupMap = new Map<string, any[]>();
  for (const link of dupLinks) {
    const list = dupMap.get(link.draftId) || [];
    list.push(withId(link.cand));
    dupMap.set(link.draftId, list);
  }

  res.json({
    items: rows.map(({ draft, req, saved }) => ({
      ...withId(draft),
      requisitionId: req?.id ? withId(req) : null,
      savedCandidateId: saved?.id ? withId(saved) : null,
      duplicateCandidateIds: dupMap.get(draft.id) || [],
    })),
  });
};

/** GET /api/v1/talent/resumes/drafts/:id */
export const getResumeDraftById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [row] = await db
    .select({
      draft: DRAFT_COLUMNS,
      req: { id: requisitions.id, code: requisitions.code, title: requisitions.title, dept: requisitions.dept, status: requisitions.status },
      saved: { id: candidates.id, name: candidates.name, email: candidates.email, stage: candidates.stage },
    })
    .from(resumeExtractionDrafts)
    .leftJoin(requisitions, eq(resumeExtractionDrafts.requisitionId, requisitions.id))
    .leftJoin(candidates, eq(resumeExtractionDrafts.savedCandidateId, candidates.id))
    .where(eq(resumeExtractionDrafts.id, id))
    .limit(1);
  if (!row) throw notFound('Resume draft');
  const draft = row.draft;
  const duplicates = await findDuplicates({
    email: draft.extracted?.email,
    phone: draft.extracted?.phone,
    fileHash: draft.fileHash,
  });
  const cooling = await findActiveCoolingCandidate({
    email: draft.extracted?.email,
    phone: draft.extracted?.phone,
    resumeHash: draft.fileHash,
    requisitionId: draft.requisitionId ? String(draft.requisitionId) : undefined,
    candidateName: draft.extracted?.name,
  });
  res.json({
    ...withId(draft),
    requisitionId: row.req?.id ? withId(row.req) : null,
    savedCandidateId: row.saved?.id ? withId(row.saved) : null,
    duplicateCandidateIds: duplicates.map((d) => d.id),
    duplicates,
    activeCooling: cooling
      ? {
          ...cooling.previousApplication,
          candidateMessage: cooling.candidateMessage,
          hrMessage: cooling.hrMessage,
        }
      : null,
  });
};

/** GET /api/v1/talent/resumes/drafts/:id/file */
export const getResumeDraftFile: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [draft] = await db
    .select({
      filename: resumeExtractionDrafts.filename,
      contentType: resumeExtractionDrafts.contentType,
      size: resumeExtractionDrafts.size,
      data: resumeExtractionDrafts.data,
    })
    .from(resumeExtractionDrafts)
    .where(eq(resumeExtractionDrafts.id, id))
    .limit(1);
  if (!draft || !draft.data) throw notFound('Resume file');
  res.json({
    filename: draft.filename,
    contentType: draft.contentType,
    size: draft.size,
    dataBase64: draft.data.toString('base64'),
  });
};

const patchDraftSchema = z.object({
  requisitionId: objectId.nullable().optional(),
  notes: str(2000).optional(),
  source: str(80).optional(),
  extracted: z
    .object({
      name: str(120).optional(),
      email: str(160).optional(),
      phone: str(30).optional(),
      altPhone: str(30).optional(),
      location: str(120).optional(),
      linkedin: str(240).optional(),
      portfolio: str(240).optional(),
      currentDesignation: str(120).optional(),
      currentCompany: str(120).optional(),
      summary: str(1500).optional(),
      department: str(80).optional(),
      experienceLabel: str(80).optional(),
      totalExperienceMonths: z.coerce.number().int().min(0).max(600).optional(),
      isFresher: z.boolean().optional(),
      skills: z.array(str(60)).max(50).optional(),
      education: z.array(str(200)).max(12).optional(),
      certifications: z.array(str(200)).max(12).optional(),
    })
    .optional(),
});

/** PATCH /api/v1/talent/resumes/drafts/:id */
export const patchResumeDraftById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(patchDraftSchema, req.body);
  const [draft] = await db.select(DRAFT_COLUMNS).from(resumeExtractionDrafts).where(eq(resumeExtractionDrafts.id, id)).limit(1);
  if (!draft) throw notFound('Resume draft');

  const patch: Partial<typeof resumeExtractionDrafts.$inferInsert> = { updatedAt: new Date() };
  if (b.requisitionId !== undefined) patch.requisitionId = b.requisitionId || null;
  if (b.notes !== undefined) patch.notes = b.notes;
  if (b.source !== undefined) patch.source = b.source;

  let nextExtracted = { ...(draft.extracted || {}) };
  if (b.extracted) {
    const statusMap: Record<string, string> = { ...(draft.fieldStatus || {}) };
    for (const [k, v] of Object.entries(b.extracted)) {
      if (v === undefined) continue;
      nextExtracted[k] = v;
      statusMap[k] = 'verified';
    }
    patch.extracted = nextExtracted;
    patch.fieldStatus = statusMap;
  }

  const [updated] = await db
    .update(resumeExtractionDrafts)
    .set(patch)
    .where(eq(resumeExtractionDrafts.id, id))
    .returning(DRAFT_COLUMNS);

  const dupes = await findDuplicates({
    email: updated.extracted?.email,
    phone: updated.extracted?.phone,
    fileHash: updated.fileHash,
  });
  const dupIds = dupes.map((d) => d.id);
  await syncDraftDuplicates(updated.id, dupIds);
  res.json({ ...withId(updated), duplicateCandidateIds: dupIds, duplicates: dupes });
};

/** POST /api/v1/talent/resumes/drafts/:id/reextract */
export const postReextractResumeDraft: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [draft] = await db.select().from(resumeExtractionDrafts).where(eq(resumeExtractionDrafts.id, id)).limit(1);
  if (!draft) throw notFound('Resume draft');
  if (!draft.data) throw badRequest('Stored resume data is missing.');

  const ext = draft.contentType === 'application/pdf' ? 'pdf' : 'docx';
  try {
    const rawText = await extractResumeText(draft.data, ext);
    const parsed = parseResumeText(rawText);
    const { fieldStatus, ...extracted } = parsed;
    const dupes = await findDuplicates({ email: extracted.email, phone: extracted.phone, fileHash: draft.fileHash });
    const dupIds = dupes.map((d) => d.id);

    const [updated] = await db
      .update(resumeExtractionDrafts)
      .set({
        extracted,
        fieldStatus,
        errorMessage: '',
        status: 'ready',
        updatedAt: new Date(),
      })
      .where(eq(resumeExtractionDrafts.id, id))
      .returning(DRAFT_COLUMNS);
    await syncDraftDuplicates(id, dupIds);
    res.json({ ...withId(updated), duplicateCandidateIds: dupIds, duplicates: dupes });
  } catch (err: any) {
    const [updated] = await db
      .update(resumeExtractionDrafts)
      .set({
        status: 'failed',
        errorMessage: err?.message || 'Unable to extract text from resume.',
        updatedAt: new Date(),
      })
      .where(eq(resumeExtractionDrafts.id, id))
      .returning(DRAFT_COLUMNS);
    res.status(422).json(withId(updated));
  }
};

/** POST /api/v1/talent/resumes/drafts/:id/replace */
export const postReplaceResumeDraftFile: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const files = (req.files as Express.Multer.File[]) || [];
  const file = files[0];
  if (!file) throw badRequest('Please choose a replacement PDF or DOCX resume.');

  const [draft] = await db.select(DRAFT_COLUMNS).from(resumeExtractionDrafts).where(eq(resumeExtractionDrafts.id, id)).limit(1);
  if (!draft) throw notFound('Resume draft');

  const { ext, contentType } = validateResumeBuffer(file);
  const fileHash = computeFileHash(file.buffer);
  const patch: Partial<typeof resumeExtractionDrafts.$inferInsert> = {
    filename: file.originalname.replace(/[^\w.\- ()]/g, '_'),
    contentType,
    size: file.size,
    fileHash,
    data: file.buffer,
    updatedAt: new Date(),
  };

  let dupIds: string[] = [];
  try {
    const rawText = await extractResumeText(file.buffer, ext);
    const parsed = parseResumeText(rawText);
    const { fieldStatus, ...extracted } = parsed;
    patch.extracted = extracted;
    patch.fieldStatus = fieldStatus;
    patch.status = 'ready';
    patch.errorMessage = '';
    const dupes = await findDuplicates({ email: extracted.email, phone: extracted.phone, fileHash });
    dupIds = dupes.map((d) => d.id);
  } catch (err: any) {
    patch.status = 'failed';
    patch.errorMessage = err?.message || 'Unable to extract text from replacement resume.';
  }

  const [updated] = await db
    .update(resumeExtractionDrafts)
    .set(patch)
    .where(eq(resumeExtractionDrafts.id, id))
    .returning(DRAFT_COLUMNS);
  if (patch.status === 'ready') await syncDraftDuplicates(id, dupIds);
  res.json({ ...withId(updated), duplicateCandidateIds: dupIds });
};

/** POST /api/v1/talent/resumes/drafts/:id/save-candidate */
export const postSaveDraftAsCandidate: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      requisitionId: objectId,
      name: reqStr(120),
      email: z.string().trim().email('Enter a valid email address.'),
      phone: str(30).optional(),
      source: str(80).optional(),
      notes: str(2000).optional(),
      updateCandidateId: objectId.optional(),
      overrideCooling: z.boolean().optional(),
    }),
    req.body,
  );

  const [draft] = await db.select(DRAFT_COLUMNS).from(resumeExtractionDrafts).where(eq(resumeExtractionDrafts.id, id)).limit(1);
  if (!draft) throw notFound('Resume draft');

  const [reqDoc] = await db.select().from(requisitions).where(eq(requisitions.id, b.requisitionId)).limit(1);
  if (!reqDoc || reqDoc.status !== 'Open') {
    throw badRequest('Candidates can only be added to open requisitions.');
  }

  let skipCoolingForActiveApp = false;
  if (b.updateCandidateId) {
    const [existingTarget] = await db.select({ stage: candidates.stage }).from(candidates).where(eq(candidates.id, b.updateCandidateId)).limit(1);
    if (existingTarget && existingTarget.stage !== 'Rejected') {
      skipCoolingForActiveApp = true;
    }
  }

  const cooling = skipCoolingForActiveApp
    ? null
    : await findActiveCoolingCandidate({
        email: b.email,
        phone: b.phone || draft.extracted?.phone,
        resumeHash: draft.fileHash,
        requisitionId: b.requisitionId,
        jobTitle: reqDoc.title,
        excludeCandidateId: b.updateCandidateId,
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

  const ext = draft.extracted || ({} as any);
  const finalPhone = b.phone ?? ext.phone ?? '';
  const updateFields = {
    name: b.name,
    email: b.email.toLowerCase(),
    phone: finalPhone,
    phone10: phone10Of(finalPhone),
    source: b.source || draft.source || 'Resume upload',
    notes: b.notes ?? draft.notes ?? '',
    resumeDraftId: draft.id,
    resumeHash: draft.fileHash,
    currentDesignation: ext.currentDesignation || '',
    currentCompany: ext.currentCompany || '',
    location: ext.location || '',
    experienceMonths: ext.totalExperienceMonths || 0,
    experienceLabel: ext.experienceLabel || '',
    skills: ext.skills || [],
    education: ext.education || [],
    linkedin: ext.linkedin || '',
    portfolio: ext.portfolio || '',
    updatedAt: new Date(),
  };

  let cand: typeof candidates.$inferSelect;
  if (b.updateCandidateId) {
    const [u] = await db.update(candidates).set(updateFields).where(eq(candidates.id, b.updateCandidateId)).returning();
    if (!u) throw notFound('Candidate');
    cand = u;
    await audit(req, 'Candidate updated from resume', 'Candidate', cand.id, {
      requisition: reqDoc.code,
      draftId: draft.id,
    });
  } else {
    const [existingSameReq] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .where(and(eq(candidates.requisitionId, b.requisitionId), eq(candidates.email, b.email.toLowerCase())))
      .limit(1);
    if (existingSameReq) {
      const [u] = await db.update(candidates).set(updateFields).where(eq(candidates.id, existingSameReq.id)).returning();
      cand = u!;
      await audit(req, 'Candidate updated from resume', 'Candidate', cand.id, {
        requisition: reqDoc.code,
        draftId: draft.id,
      });
    } else {
      const [created] = await db
        .insert(candidates)
        .values({
          requisitionId: b.requisitionId,
          ...updateFields,
        })
        .returning();
      cand = created;
      await audit(req, 'Candidate created from resume', 'Candidate', cand.id, {
        requisition: reqDoc.code,
        draftId: draft.id,
      });
    }
  }

  await db
    .update(resumeExtractionDrafts)
    .set({
      requisitionId: b.requisitionId,
      savedCandidateId: cand.id,
      status: 'saved',
      updatedAt: new Date(),
    })
    .where(eq(resumeExtractionDrafts.id, id));

  res.status(201).json({ candidate: withId(cand), draftId: draft.id });
};

/** DELETE /api/v1/talent/resumes/drafts/:id */
export const deleteResumeDraftById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [draft] = await db.delete(resumeExtractionDrafts).where(eq(resumeExtractionDrafts.id, id)).returning({ filename: resumeExtractionDrafts.filename });
  if (!draft) throw notFound('Resume draft');
  await audit(req, 'Resume draft deleted', 'ResumeExtractionDraft', id, { filename: draft.filename });
  res.json({ ok: true });
};
