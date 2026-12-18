import type { RequestHandler } from 'express';
import multer from 'multer';
import { ctx } from '../middleware/context.js';
import { Candidate, Requisition, ResumeExtractionDraft } from '../models/index.js';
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

async function findDuplicates(opts: { email?: string; phone?: string; fileHash?: string }) {
  const or = buildIdentityOrQuery({ email: opts.email, phone: opts.phone, resumeHash: opts.fileHash });
  if (!or.length) return [];
  const rows = await Candidate.find({ $or: or })
    .select('name email phone stage requisitionId currentDesignation currentCompany experienceLabel rejectedAt rejectionReason coolingStartedAt coolingPeriodUntil coolingDurationDays coolingScope coolingReason coolingRemovedAt coolingRemovalReason coolingHistory createdAt')
    .populate('requisitionId', 'code title dept')
    .limit(5)
    .lean();
  return rows.map((d: any) => normalizeCandidateCooling(d));
}

/** POST /api/v1/talent/resumes/upload */
export const postUploadResumes: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const files = (req.files as Express.Multer.File[]) || [];
  if (!files.length) throw badRequest('Please select at least one PDF or DOCX resume to upload.');

  const requisitionIdRaw = req.body?.requisitionId;
  let requisitionId: string | undefined;
  if (requisitionIdRaw) {
    requisitionId = parse(objectId, requisitionIdRaw);
    const exists = await Requisition.exists({ _id: requisitionId });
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

    const baseDraft: any = {
      requisitionId,
      uploadedBy: c.userId,
      filename: file.originalname.replace(/[^\w.\- ()]/g, '_'),
      contentType,
      size: file.size,
      fileHash,
      dataBase64: file.buffer.toString('base64'),
      status: 'processing',
    };

    let draft: any;
    try {
      const rawText = await extractResumeText(file.buffer, ext);
      const parsed = parseResumeText(rawText);
      const { fieldStatus, ...extracted } = parsed;
      const dupes = await findDuplicates({ email: extracted.email, phone: extracted.phone, fileHash });

      draft = await ResumeExtractionDraft.create({
        ...baseDraft,
        status: 'ready',
        extracted,
        fieldStatus,
        duplicateCandidateIds: dupes.map((d) => d._id),
      });
      await audit(req, 'Resume uploaded and parsed', 'ResumeExtractionDraft', draft._id, {
        filename: draft.filename,
        duplicatesFound: dupes.length,
      });
    } catch (err: any) {
      draft = await ResumeExtractionDraft.create({
        ...baseDraft,
        status: 'failed',
        errorMessage: err?.message || 'Unable to extract text from resume.',
      });
    }

    const obj = draft.toObject();
    delete obj.dataBase64;
    results.push(obj);
  }

  res.status(201).json({ items: results });
};

/** GET /api/v1/talent/resumes/drafts */
export const getResumeDrafts: RequestHandler = async (_req, res) => {
  const items = await ResumeExtractionDraft.find()
    .sort({ createdAt: -1 })
    .limit(200)
    .populate('requisitionId', 'code title dept status')
    .populate('duplicateCandidateIds', 'name email phone stage')
    .populate('savedCandidateId', 'name email stage')
    .lean();
  res.json({ items });
};

/** GET /api/v1/talent/resumes/drafts/:id */
export const getResumeDraftById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const draft = await ResumeExtractionDraft.findById(id)
    .populate('requisitionId', 'code title dept status')
    .populate('savedCandidateId', 'name email stage')
    .lean();
  if (!draft) throw notFound('Resume draft');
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
    ...draft,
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
  const id = parse(objectId, req.params.id);
  const draft = await ResumeExtractionDraft.findById(id).select('+dataBase64 filename contentType size').lean();
  if (!draft || !draft.dataBase64) throw notFound('Resume file');
  res.json({
    filename: draft.filename,
    contentType: draft.contentType,
    size: draft.size,
    dataBase64: draft.dataBase64,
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
  const id = parse(objectId, req.params.id);
  const b = parse(patchDraftSchema, req.body);
  const draft = await ResumeExtractionDraft.findById(id);
  if (!draft) throw notFound('Resume draft');

  if (b.requisitionId !== undefined) draft.requisitionId = (b.requisitionId || undefined) as any;
  if (b.notes !== undefined) draft.notes = b.notes;
  if (b.source !== undefined) draft.source = b.source;

  if (b.extracted) {
    const statusMap: Record<string, string> = { ...(draft.fieldStatus || {}) };
    for (const [k, v] of Object.entries(b.extracted)) {
      if (v === undefined) continue;
      (draft.extracted as any)[k] = v;
      statusMap[k] = 'verified';
    }
    draft.fieldStatus = statusMap;
    draft.markModified('fieldStatus');
  }

  const dupes = await findDuplicates({
    email: draft.extracted?.email,
    phone: draft.extracted?.phone,
    fileHash: draft.fileHash,
  });
  draft.duplicateCandidateIds = dupes.map((d) => d._id) as any;
  await draft.save();
  res.json({ ...draft.toObject(), duplicates: dupes });
};

/** POST /api/v1/talent/resumes/drafts/:id/reextract */
export const postReextractResumeDraft: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const draft = await ResumeExtractionDraft.findById(id).select('+dataBase64');
  if (!draft) throw notFound('Resume draft');
  if (!draft.dataBase64) throw badRequest('Stored resume data is missing.');

  const buffer = Buffer.from(draft.dataBase64, 'base64');
  const ext = draft.contentType === 'application/pdf' ? 'pdf' : 'docx';
  try {
    const rawText = await extractResumeText(buffer, ext);
    const parsed = parseResumeText(rawText);
    const { fieldStatus, ...extracted } = parsed;
    draft.extracted = extracted as any;
    draft.fieldStatus = fieldStatus;
    draft.errorMessage = '';
    draft.status = 'ready';
    const dupes = await findDuplicates({ email: extracted.email, phone: extracted.phone, fileHash: draft.fileHash });
    draft.duplicateCandidateIds = dupes.map((d) => d._id) as any;
    draft.markModified('fieldStatus');
    await draft.save();
    const obj = draft.toObject();
    delete (obj as any).dataBase64;
    res.json({ ...obj, duplicates: dupes });
  } catch (err: any) {
    draft.status = 'failed';
    draft.errorMessage = err?.message || 'Unable to extract text from resume.';
    await draft.save();
    const obj = draft.toObject();
    delete (obj as any).dataBase64;
    res.status(422).json(obj);
  }
};

/** POST /api/v1/talent/resumes/drafts/:id/replace */
export const postReplaceResumeDraftFile: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const files = (req.files as Express.Multer.File[]) || [];
  const file = files[0];
  if (!file) throw badRequest('Please choose a replacement PDF or DOCX resume.');

  const draft = await ResumeExtractionDraft.findById(id).select('+dataBase64');
  if (!draft) throw notFound('Resume draft');

  const { ext, contentType } = validateResumeBuffer(file);
  const fileHash = computeFileHash(file.buffer);
  draft.filename = file.originalname.replace(/[^\w.\- ()]/g, '_');
  draft.contentType = contentType;
  draft.size = file.size;
  draft.fileHash = fileHash;
  draft.dataBase64 = file.buffer.toString('base64');

  try {
    const rawText = await extractResumeText(file.buffer, ext);
    const parsed = parseResumeText(rawText);
    const { fieldStatus, ...extracted } = parsed;
    draft.extracted = extracted as any;
    draft.fieldStatus = fieldStatus;
    draft.status = 'ready';
    draft.errorMessage = '';
    const dupes = await findDuplicates({ email: extracted.email, phone: extracted.phone, fileHash });
    draft.duplicateCandidateIds = dupes.map((d) => d._id) as any;
    draft.markModified('fieldStatus');
  } catch (err: any) {
    draft.status = 'failed';
    draft.errorMessage = err?.message || 'Unable to extract text from replacement resume.';
  }

  await draft.save();
  const obj = draft.toObject();
  delete (obj as any).dataBase64;
  res.json(obj);
};

/** POST /api/v1/talent/resumes/drafts/:id/save-candidate */
export const postSaveDraftAsCandidate: RequestHandler = async (req, res) => {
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

  const draft = await ResumeExtractionDraft.findById(id);
  if (!draft) throw notFound('Resume draft');

  const reqDoc = await Requisition.findById(b.requisitionId).lean();
  if (!reqDoc || reqDoc.status !== 'Open') {
    throw badRequest('Candidates can only be added to open requisitions.');
  }

  let skipCoolingForActiveApp = false;
  if (b.updateCandidateId) {
    const existingTarget = await Candidate.findById(b.updateCandidateId).select('stage').lean();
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
  const updateFields = {
    name: b.name,
    email: b.email.toLowerCase(),
    phone: b.phone ?? ext.phone ?? '',
    source: b.source || draft.source || 'Resume upload',
    notes: b.notes ?? draft.notes ?? '',
    resumeDraftId: draft._id,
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
  };

  let cand: any;
  if (b.updateCandidateId) {
    cand = await Candidate.findByIdAndUpdate(b.updateCandidateId, { $set: updateFields }, { returnDocument: 'after' });
    if (!cand) throw notFound('Candidate');
    await audit(req, 'Candidate updated from resume', 'Candidate', cand._id, {
      requisition: reqDoc.code,
      draftId: draft._id,
    });
  } else {
    const existingSameReq = await Candidate.findOne({ requisitionId: b.requisitionId, email: b.email.toLowerCase() });
    if (existingSameReq) {
      cand = await Candidate.findByIdAndUpdate(existingSameReq._id, { $set: updateFields }, { returnDocument: 'after' });
      await audit(req, 'Candidate updated from resume', 'Candidate', cand!._id, {
        requisition: reqDoc.code,
        draftId: draft._id,
      });
    } else {
      cand = await Candidate.create({
        requisitionId: b.requisitionId,
        ...updateFields,
      });
      await audit(req, 'Candidate created from resume', 'Candidate', cand._id, {
        requisition: reqDoc.code,
        draftId: draft._id,
      });
    }
  }

  draft.requisitionId = b.requisitionId as any;
  draft.savedCandidateId = cand._id;
  draft.status = 'saved';
  await draft.save();

  res.status(201).json({ candidate: cand.toObject(), draftId: draft._id });
};

/** DELETE /api/v1/talent/resumes/drafts/:id */
export const deleteResumeDraftById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const draft = await ResumeExtractionDraft.findByIdAndDelete(id);
  if (!draft) throw notFound('Resume draft');
  await audit(req, 'Resume draft deleted', 'ResumeExtractionDraft', id, { filename: draft.filename });
  res.json({ ok: true });
};
