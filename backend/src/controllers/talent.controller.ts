import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { Candidate, Employee, Offer, Onboarding, Requisition, ResumeExtractionDraft, Settings, WorkforcePlan } from '../models/index.js';
import { isHR, isSelf, scopeFilter } from '../services/access.js';
import { audit } from '../services/audit.js';
import { notifyOnboardingTaskAssigned } from '../services/notifications.js';
import { createInvite } from '../services/auth.js';
import { ctcAt, revisionsByEmployee } from '../services/compensation.js';
import { createEmployeeRecords } from '../services/employees.js';
import { assertAttachable } from '../services/files.js';
import { generateOffer, OFFER_TEMPLATES } from '../services/offers.js';
import { polishOfferWithGemini } from '../services/gemini.js';
import { sendOfferLetter } from '../services/email.js';
import { createOfferLetterPdf } from '../services/importExport.js';
import { nextCode } from '../services/sequence.js';
import {
  computeCoolingFieldsOnReject,
  findActiveCoolingCandidate,
  getCoolingPolicy,
  normalizeCandidateCooling,
} from '../services/recruitmentCooling.js';
import { getSettings } from '../services/settings.js';
import { withTxn } from '../services/txn.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { dateStr, email, mobilePhone, objectId, parse, reqStr, rupeesToPaise, str, z } from '../validators/common.js';
import { reqSchema } from '../validators/talent.validators.js';

// ---------------- Workforce planning ----------------
/** GET /api/v1/talent/workforce */
export const getWorkforce: RequestHandler = async (_req, res) => {
  const s = await getSettings();
  const [plans, emps, reqs] = await Promise.all([WorkforcePlan.find().lean(), Employee.find({ status: { $ne: 'Exited' } }, { dept: 1, ctcPaise: 1 }).lean(), Requisition.find({ status: { $in: ['Open', 'On hold'] } }).lean()]);
  const revs = await revisionsByEmployee(emps.map((e) => e._id));
  const t = todayIST();
  const rows = s.departments.map((dept) => {
    const p = plans.find((x) => x.dept === dept);
    const de = emps.filter((e) => e.dept === dept);
    const cost = de.reduce((sum, e) => sum + ctcAt(e.ctcPaise, revs.get(String(e._id)) || [], t), 0);
    const open = reqs.filter((r) => r.dept === dept).reduce((n, r) => n + (r.openings - r.filled), 0);
    return { dept, targetHeadcount: p?.headcount ?? null, budgetPaise: p?.budgetPaise ?? null, headcount: de.length, costPaise: cost, openPositions: open, headcountGap: p ? p.headcount - de.length - open : null, budgetGapPaise: p ? p.budgetPaise - cost : null, version: (p as any)?.version };
  });
  res.json({ rows, note: 'Current cost = sum of annual CTC effective today for active and notice-period employees.' });
};

/** PUT /api/v1/talent/workforce/:dept */
export const putWorkforceByDept: RequestHandler = async (req, res) => {
  const dept = parse(reqStr(80), req.params.dept);
  const b = parse(z.object({ headcount: z.coerce.number().int().min(0).max(100000), budget: rupeesToPaise }), req.body);
  const s = await getSettings();
  if (!s.departments.includes(dept)) throw badRequest('Unknown department.');
  const p = await WorkforcePlan.findOneAndUpdate({ dept }, { headcount: b.headcount, budgetPaise: b.budget }, { upsert: true, returnDocument: 'after' });
  await audit(req, 'Workforce plan updated', 'WorkforcePlan', p._id, { dept, headcount: b.headcount });
  res.json(p.toObject());
};

// ---------------- Requisitions ----------------
/** GET /api/v1/talent/requisitions */
export const getRequisitions: RequestHandler = async (_req, res) => {
  const reqs = await Requisition.find().sort({ createdAt: -1 }).lean();
  const counts = await Candidate.aggregate([{ $group: { _id: { r: '$requisitionId', s: '$stage' }, n: { $sum: 1 } } }]);
  res.json({ items: reqs.map((r) => ({ ...r, pipeline: Object.fromEntries(counts.filter((c: any) => String(c._id.r) === String(r._id)).map((c: any) => [c._id.s, c.n])) })) });
};

/** POST /api/v1/talent/requisitions */
export const postRequisitions: RequestHandler = async (req, res) => {
  const b = parse(reqSchema, req.body);
  const s = await getSettings();
  if (!s.departments.includes(b.dept)) throw badRequest('Unknown department.');
  const code = await nextCode('requisition', 'JOB-', 3);
  const r = await Requisition.create({ ...b, code });
  await audit(req, 'Requisition opened', 'Requisition', r._id, { code, openings: b.openings });
  res.status(201).json(r.toObject());
};

/** PATCH /api/v1/talent/requisitions/:id */
export const patchRequisitionsById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ title: reqStr(120).optional(), location: str(120).optional(), band: str(60).optional(), openings: z.coerce.number().int().min(1).max(500).optional(), status: z.enum(['Open', 'On hold', 'Closed']).optional() }), req.body);
  const r = await Requisition.findById(id);
  if (!r) throw notFound('Requisition');
  if (b.openings !== undefined && b.openings < r.filled) throw badRequest(`Openings cannot be below the ${r.filled} already filled.`);
  if (r.status === 'Filled' && b.status === 'Open' && (b.openings ?? r.openings) <= r.filled) throw badRequest('All openings are filled. Increase openings to reopen.');
  Object.assign(r, Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)));
  if (r.filled >= r.openings && r.status === 'Open') r.status = 'Filled';
  await r.save();
  await audit(req, 'Requisition updated', 'Requisition', id, b);
  res.json(r.toObject());
};

// ---------------- Cooling Policy Settings ----------------
/** GET /api/v1/talent/cooling-settings */
export const getCoolingSettings: RequestHandler = async (_req, res) => {
  const { policy, company } = await getCoolingPolicy();
  res.json({ ...policy, company });
};

/** PUT /api/v1/talent/cooling-settings */
export const putCoolingSettings: RequestHandler = async (req, res) => {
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
  await Settings.updateOne(
    { _id: 'company' },
    { $set: { recruitmentCooling: b } },
    { upsert: true },
  );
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
  const q = parse(z.object({ requisitionId: objectId.optional(), coolingStatus: z.enum(['active', 'eligible_again']).optional() }), req.query);
  const items = await Candidate.find(q.requisitionId ? { requisitionId: q.requisitionId } : {})
    .sort({ createdAt: -1 })
    .limit(1000)
    .populate('requisitionId', 'code title dept')
    .lean();
  const normalized = items.map((c: any) => normalizeCandidateCooling(c));
  const filtered =
    q.coolingStatus === 'active'
      ? normalized.filter((c: any) => c.coolingStatus === 'active')
      : q.coolingStatus === 'eligible_again'
        ? normalized.filter((c: any) => c.coolingStatus === 'expired' || c.coolingStatus === 'removed')
        : normalized;
  res.json({ items: filtered });
};

/** POST /api/v1/talent/candidates */
export const postCandidates: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ requisitionId: objectId, name: reqStr(120), email, phone: mobilePhone, source: str(60).optional(), expectedCtc: rupeesToPaise.default(0), notes: str(2000).optional(), resumeFileId: objectId.optional(), resumeDraftId: objectId.optional(), overrideCooling: z.boolean().optional() }), req.body);
  const r = await Requisition.findById(b.requisitionId).lean();
  if (!r || r.status !== 'Open') throw badRequest('Candidates can only be added to open requisitions.');
  const resumeFileId = await assertAttachable(b.resumeFileId, c.userId, 'resume');
  let resumeDraftId: string | undefined;
  let resumeHash: string | undefined;
  if (b.resumeDraftId) {
    const draft = await ResumeExtractionDraft.findById(b.resumeDraftId).select('_id fileHash').lean();
    if (!draft) throw notFound('Resume draft');
    resumeDraftId = String(draft._id);
    resumeHash = draft.fileHash || undefined;
  }
  const cooling = await findActiveCoolingCandidate({
    email: b.email,
    phone: b.phone,
    resumeHash,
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
  const cand = await Candidate.create({ ...b, expectedCtcPaise: b.expectedCtc, resumeFileId, resumeDraftId, resumeHash });
  if (resumeDraftId) {
    await ResumeExtractionDraft.findByIdAndUpdate(resumeDraftId, { $set: { status: 'saved', savedCandidateId: cand._id } });
  }
  await audit(req, 'Candidate added', 'Candidate', cand._id, { requisition: r.code, ...(cooling ? { coolingOverride: true } : {}) });
  res.status(201).json(normalizeCandidateCooling(cand.toObject()));
};

const ALLOWED_MOVES: Record<string, string[]> = { Applied: ['Screening', 'Rejected'], Screening: ['Interview', 'Rejected', 'Applied'], Interview: ['Offer', 'Rejected', 'Screening'], Offer: ['Rejected', 'Interview'], Rejected: ['Applied'], Hired: [] };

/** POST /api/v1/talent/candidates/:id/stage */
export const postCandidatesByIdStage: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      stage: z.enum(['Applied', 'Screening', 'Interview', 'Offer', 'Rejected']),
      reason: str(1500).optional(),
      overrideCooling: z.boolean().optional(),
    }),
    req.body,
  );
  const cand = await Candidate.findById(id).populate('requisitionId', 'code title').lean();
  if (!cand) throw notFound('Candidate');
  if (!ALLOWED_MOVES[cand.stage]?.includes(b.stage)) throw unprocessable(`Cannot move a candidate from ${cand.stage} to ${b.stage}. Hiring uses the Hire action.`);

  let setFields: Record<string, any> = { stage: b.stage };
  let unsetFields: Record<string, any> | undefined;
  let pushHistory: any = null;
  const arrayFilters: any[] = [];

  if (b.stage === 'Rejected') {
    const rejReason = (b.reason || '').trim() || cand.rejectionReason?.trim() || '';
    if (!rejReason) {
      throw badRequest('Please enter a rejection reason before rejecting this candidate.');
    }
    const reqDoc: any = cand.requisitionId;
    const { setFields: coolSet, unsetFields: coolUnset, historyEntry } = await computeCoolingFieldsOnReject({
      candidateId: id,
      requisition: reqDoc,
      reason: rejReason,
    });
    setFields = { ...setFields, ...coolSet };
    if (Object.keys(coolUnset).length) unsetFields = { ...(unsetFields || {}), ...coolUnset };
    pushHistory = historyEntry;
  } else if (cand.stage === 'Rejected' && b.stage === 'Applied') {
    const reqDoc: any = cand.requisitionId;
    const cooling = await findActiveCoolingCandidate({
      email: cand.email,
      phone: cand.phone,
      resumeHash: cand.resumeHash,
      requisitionId: String(reqDoc?._id || cand.requisitionId || ''),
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
      unsetFields = { coolingPeriodUntil: 1 };
    }
  }

  const updateDoc: any = {
    $set: setFields,
    ...(unsetFields ? { $unset: unsetFields } : {}),
    ...(pushHistory ? { $push: { coolingHistory: pushHistory } } : {}),
  };

  const u = await Candidate.findOneAndUpdate(
    { _id: id, stage: cand.stage },
    updateDoc,
    { returnDocument: 'after', ...(arrayFilters.length ? { arrayFilters } : {}) },
  );
  if (!u) throw conflict('Candidate changed. Refresh and try again.');

  if (cand.stage === 'Rejected' && b.stage === 'Applied' && b.overrideCooling) {
    await Candidate.updateOne(
      { _id: id },
      {
        $set: {
          'coolingHistory.$[elem].status': 'removed',
          'coolingHistory.$[elem].removedAt': new Date(),
          'coolingHistory.$[elem].removedByName': 'HR Admin',
          'coolingHistory.$[elem].removalReason': b.reason?.trim() || 'HR override on reconsider',
        },
      },
      { arrayFilters: [{ 'elem.status': 'active' }] },
    );
  }

  await audit(req, 'Candidate stage changed', 'Candidate', id, {
    from: cand.stage,
    to: b.stage,
    ...(b.reason ? { reason: b.reason } : {}),
    ...(setFields.coolingPeriodUntil ? { coolingPeriodUntil: setFields.coolingPeriodUntil } : {}),
    ...(b.overrideCooling ? { coolingOverride: true } : {}),
  });
  const fresh = await Candidate.findById(id).populate('requisitionId', 'code title dept').lean();
  res.json(normalizeCandidateCooling(fresh!));
};

/** POST /api/v1/talent/candidates/:id/cooling/remove */
export const postCandidatesByIdRemoveCooling: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ reason: reqStr(1000) }), req.body);
  const cand = await Candidate.findById(id).lean();
  if (!cand) throw notFound('Candidate');
  if (!cand.coolingPeriodUntil || new Date(cand.coolingPeriodUntil) <= new Date()) {
    throw badRequest('This candidate does not have an active cooling-off period.');
  }

  const now = new Date();
  const removedByName = c.role === 'hr' ? 'HR Admin' : 'Admin';
  await Candidate.updateOne(
    { _id: id },
    {
      $set: {
        coolingRemovedAt: now,
        coolingRemovedBy: c.userId,
        coolingRemovalReason: b.reason,
        'coolingHistory.$[elem].status': 'removed',
        'coolingHistory.$[elem].removedAt': now,
        'coolingHistory.$[elem].removedByName': removedByName,
        'coolingHistory.$[elem].removalReason': b.reason,
      },
      $unset: { coolingPeriodUntil: 1 },
    },
    { arrayFilters: [{ 'elem.status': 'active' }] },
  );

  await audit(req, 'Candidate cooling period removed', 'Candidate', id, {
    candidate: cand.name,
    email: cand.email,
    reason: b.reason,
    previousEligibleDate: cand.coolingPeriodUntil,
  });

  const updated = await Candidate.findById(id).populate('requisitionId', 'code title dept').lean();
  res.json(normalizeCandidateCooling(updated!));
};

/** PATCH /api/v1/talent/candidates/:id */
export const patchCandidatesById: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ rating: z.coerce.number().int().min(0).max(5).optional(), notes: str(2000).optional(), expectedCtc: rupeesToPaise.optional(), source: str(60).optional() }), req.body);
  const u = await Candidate.findByIdAndUpdate(id, { ...(b.rating !== undefined ? { rating: b.rating } : {}), ...(b.notes !== undefined ? { notes: b.notes } : {}), ...(b.expectedCtc !== undefined ? { expectedCtcPaise: b.expectedCtc } : {}), ...(b.source !== undefined ? { source: b.source } : {}) }, { returnDocument: 'after' });
  if (!u) throw notFound('Candidate');
  res.json(u.toObject());
};

/**
 * Hire: one transaction creates the employee, login invitation, onboarding,
 * automatic benefits and mandatory training, and increments the requisition's
 * filled count. Conditional updates make repeats and races fail safely.

 * POST /api/v1/talent/candidates/:id/hire
 */
export const postCandidatesByIdHire: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ managerId: objectId.optional(), role: z.enum(['hr', 'manager', 'employee']).default('employee'), state: reqStr(60), gender: z.enum(['', 'Female', 'Male', 'Non-binary', 'Prefer not to say']).optional(), dob: z.union([z.literal(''), dateStr]).optional() }), req.body);
  const cand = await Candidate.findById(id).lean();
  if (!cand) throw notFound('Candidate');
  if (cand.hiredEmployeeId || cand.stage === 'Hired') throw conflict('This candidate has already been hired.');
  const offer = await Offer.findOne({ candidateId: id, status: 'Accepted' }).sort({ createdAt: -1 }).lean();
  if (!offer) throw unprocessable('Record an accepted offer before hiring.');
  const existing = await Employee.findOne({ email: cand.email }).lean();
  if (existing) throw conflict(`An employee with ${cand.email} already exists (${existing.code}).`);
  const out = await withTxn(async (session) => {
    const r = await Requisition.findOneAndUpdate({ _id: cand.requisitionId, status: 'Open', $expr: { $lt: ['$filled', '$openings'] } }, { $inc: { filled: 1 } }, { returnDocument: 'after', session });
    if (!r) throw conflict('This requisition is not open or all openings are already filled.');
    if (r.filled >= r.openings) await Requisition.updateOne({ _id: r._id }, { status: 'Filled' }, { session });
    const { emp, user } = await createEmployeeRecords(
      req,
      { name: cand.name, email: cand.email, phone: cand.phone, doj: offer.joiningDate!, dept: offer.dept || r.dept, designation: offer.designation, managerId: b.managerId || (r.hiringManagerId ? String(r.hiringManagerId) : null), role: b.role, state: b.state, ctcPaise: offer.ctcPaise, gender: b.gender, dob: b.dob },
      session,
    );
    const upd = await Candidate.findOneAndUpdate({ _id: id, stage: 'Offer', hiredEmployeeId: { $exists: false } }, { stage: 'Hired', hiredEmployeeId: emp._id }, { session, returnDocument: 'after' });
    if (!upd) throw conflict('This candidate is not at the Offer stage or was already hired.');
    await audit(req, 'Candidate hired', 'Candidate', id, { employee: emp.code, requisition: r.code }, session);
    return { emp, user };
  });
  const inv = await createInvite(out.user._id);
  res.status(201).json({ employeeId: String(out.emp._id), code: out.emp.code, setupUrl: inv.url, delivery: 'Not emailed. Share the one-time setup link with the new joiner through a trusted channel.' });
};

// ---------------- Offers ----------------
/** GET /api/v1/talent/offers/templates */
export const getOffersTemplates: RequestHandler = (_req, res) => {
  res.json({ templates: Object.entries(OFFER_TEMPLATES).map(([k, v]) => ({ key: k, label: v.label })) });
};

/** GET /api/v1/talent/offers */
export const getOffers: RequestHandler = async (req, res) => {
  const q = parse(z.object({ candidateId: objectId.optional() }), req.query);
  res.json({ items: await Offer.find(q.candidateId ? { candidateId: q.candidateId } : {}).sort({ createdAt: -1 }).limit(300).populate('candidateId', 'name email stage').lean() });
};

async function factsFor(offer: any) {
  const cand = await Candidate.findById(offer.candidateId).lean();
  return { candidateName: cand!.name, designation: offer.designation, dept: offer.dept, location: offer.location || '', joiningDate: offer.joiningDate, ctcPaise: offer.ctcPaise, template: offer.template };
}

/** POST /api/v1/talent/offers */
export const postOffers: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(z.object({ candidateId: objectId, template: z.enum(Object.keys(OFFER_TEMPLATES) as [string, ...string[]]), designation: reqStr(120), location: str(120).optional(), joiningDate: dateStr, ctc: rupeesToPaise }), req.body);
  const cand = await Candidate.findById(b.candidateId).populate('requisitionId', 'dept').lean();
  if (!cand) throw notFound('Candidate');
  if (cand.stage !== 'Offer') throw unprocessable('Move the candidate to the Offer stage before drafting a letter.');
  if (b.joiningDate < todayIST()) throw badRequest('Joining date cannot be in the past.');
  if (await Offer.exists({ candidateId: b.candidateId, status: { $in: ['Draft', 'Sent', 'Accepted'] } })) throw conflict('This candidate already has an active offer. Withdraw it first.');
  const dept = (cand.requisitionId as any)?.dept || '';
  const draft = { candidateId: b.candidateId, template: b.template, designation: b.designation, dept, location: b.location || '', joiningDate: b.joiningDate, ctcPaise: b.ctc };
  const body = await generateOffer({ ...draft, candidateName: cand.name });
  const o = await Offer.create({ ...draft, status: 'Draft', versions: [{ n: 1, body, source: 'template', byUserId: c.userId }] });
  await audit(req, 'Offer drafted', 'Offer', o._id, { template: b.template });
  res.status(201).json(o.toObject());
};

/** PATCH /api/v1/talent/offers/:id/joining-date */
export const patchOffersByIdJoiningDate: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ joiningDate: dateStr }), req.body);
  if (b.joiningDate < todayIST()) throw badRequest('Joining date cannot be in the past.');
  const o = await Offer.findById(id);
  if (!o) throw notFound('Offer');
  if (o.status !== 'Draft' && o.status !== 'Sent') {
    throw unprocessable('Only Draft or Sent offers can update the joining date.');
  }
  const prevDate = o.joiningDate;
  o.joiningDate = b.joiningDate;
  if (o.status === 'Draft') {
    const facts = await factsFor(o);
    const body = await generateOffer({ ...facts, joiningDate: b.joiningDate });
    o.versions.push({ n: o.versions.length + 1, body, source: 'template', byUserId: c.userId } as any);
  }
  await o.save();
  await audit(req, 'Offer joining date updated', 'Offer', id, { from: prevDate, to: b.joiningDate });
  res.json(o.toObject());
};

/** POST /api/v1/talent/offers/:id/versions */
export const postOffersByIdVersions: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ body: z.string().min(50).max(20000), expectedVersion: z.number().int() }), req.body);
  const o = await Offer.findById(id);
  if (!o) throw notFound('Offer');
  if (o.status !== 'Draft') throw unprocessable('Only draft offers can be edited.');
  if (o.versions.length !== b.expectedVersion) throw conflict('A newer version exists. Reload before saving.');
  o.versions.push({ n: o.versions.length + 1, body: b.body, source: 'edit', byUserId: c.userId } as any);
  await o.save();
  res.json(o.toObject());
};

/** POST /api/v1/talent/offers/:id/polish */
export const postOffersByIdPolish: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const o = await Offer.findById(id);
  if (!o) throw notFound('Offer');
  if (o.status !== 'Draft') throw unprocessable('Only draft offers can be polished.');
  const latest = o.versions[o.versions.length - 1];
  if (!latest?.body) throw badRequest('Offer has no draft body to polish.');
  const facts = await factsFor(o);
  const result = await polishOfferWithGemini(latest.body, facts); // throws on error, leaves draft intact
  res.json({
    proposal: result.polishedText,
    original: latest.body,
    protectedFacts: result.protectedFacts,
    model: result.modelUsed,
    expectedVersion: o.versions.length,
  });
};

/** POST /api/v1/talent/offers/:id/send-email */
export const postOffersByIdSendEmail: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      email: email.optional(),
      updateCandidateEmail: z.boolean().optional(),
    }),
    req.body || {},
  );
  const o = await Offer.findById(id).populate('candidateId', 'name email requisitionId');
  if (!o) throw notFound('Offer');
  if (o.status !== 'Draft' && o.status !== 'Sent') {
    throw unprocessable('Only Draft or Sent offers can be emailed.');
  }
  const cand = o.candidateId as any;
  const targetEmail = (b.email || cand?.email || '').trim().toLowerCase();
  if (!targetEmail) throw badRequest('Candidate has no email address on file.');

  if (b.updateCandidateEmail && b.email && cand?._id && targetEmail !== cand.email) {
    const dup = await Candidate.exists({ requisitionId: cand.requisitionId, email: targetEmail, _id: { $ne: cand._id } });
    if (dup) throw conflict('Another candidate in this requisition already uses that email address.');
    await Candidate.updateOne({ _id: cand._id }, { $set: { email: targetEmail } });
  }

  const latest = o.versions[o.versions.length - 1];
  if (!latest?.body) throw badRequest('Offer letter has no content.');

  const pdfBuffer = await createOfferLetterPdf(latest.body, cand.name, o.designation);
  const mailResult = await sendOfferLetter({
    to: targetEmail,
    candidateName: cand.name,
    designation: o.designation,
    letterText: latest.body,
    pdfBuffer,
  });

  if (!mailResult.ok) {
    throw badRequest(`Email delivery failed: ${mailResult.error || mailResult.note || 'SMTP not configured'}`);
  }

  if (o.status === 'Draft') {
    o.status = 'Sent';
    o.sentAt = new Date();
    await o.save();
  }
  await audit(req, 'Offer emailed to candidate', 'Offer', id, { to: targetEmail, messageId: mailResult.messageId });
  res.json({ ok: true, status: o.status, message: `Offer letter with PDF attachment sent to ${targetEmail}.` });
};

/** GET /api/v1/talent/offers/:id/pdf */
export const getOffersByIdPdf: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const o = await Offer.findById(id).populate('candidateId', 'name');
  if (!o) throw notFound('Offer');
  const candName = (o.candidateId as any)?.name || 'Candidate';
  const latest = o.versions[o.versions.length - 1];
  if (!latest?.body) throw badRequest('Offer letter has no content.');

  const pdfBuffer = await createOfferLetterPdf(latest.body, candName, o.designation);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="Offer-Letter-${candName.replace(/\W+/g, '-')}.pdf"`);
  res.send(pdfBuffer);
};

const OFFER_MOVES: Record<string, string[]> = { Draft: ['Sent', 'Withdrawn'], Sent: ['Accepted', 'Declined', 'Withdrawn'] };

/** POST /api/v1/talent/offers/:id/status */
export const postOffersByIdStatus: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(z.object({ status: z.enum(['Sent', 'Accepted', 'Declined', 'Withdrawn']) }), req.body);
  const o = await Offer.findById(id).lean();
  if (!o) throw notFound('Offer');
  if (!OFFER_MOVES[o.status]?.includes(b.status)) throw unprocessable(`Cannot change an offer from ${o.status} to ${b.status}.`);
  const u = await Offer.findOneAndUpdate({ _id: id, status: o.status }, { status: b.status, ...(b.status === 'Sent' ? { sentAt: new Date() } : { respondedAt: new Date() }) }, { returnDocument: 'after' });
  if (!u) throw conflict('Offer changed. Refresh and try again.');
  if (b.status === 'Declined') await Candidate.updateOne({ _id: o.candidateId, stage: 'Offer' }, { stage: 'Rejected' });
  await audit(req, `Offer marked ${b.status}`, 'Offer', id, {});
  res.json({ ...u.toObject(), note: b.status === 'Sent' ? 'Marked as sent. DNAsset HRMS did not email the letter; send the downloaded copy yourself.' : undefined });
};

async function isItStaff(c: any) {
  if (c.permissions?.includes('it')) return true;
  if (!c.employeeId) return false;
  return Boolean(await Employee.exists({ _id: c.employeeId, dept: 'IT', status: { $ne: 'Exited' } }));
}

// ---------------- Onboarding ----------------
function buildOnboardingProgress(tasks: any[], today: string) {
  const total = tasks.length;
  const done = tasks.filter((t) => Boolean(t.doneAt)).length;
  const pending = total - done;
  const overdue = tasks.filter((t) => !t.doneAt && t.dueDate && t.dueDate < today).length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const onboardingStatus = total > 0 && done === total ? 'Completed' : done > 0 ? 'In Progress' : 'Not Started';
  return { done, total, pending, overdue, pct, onboardingStatus };
}

/** GET /api/v1/talent/onboarding */
export const getOnboarding: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const f = isHR(c) || (await isItStaff(c)) ? {} : await scopeFilter(c);
  const items = await Onboarding.find(f, { 'tasks.submittedDocument.dataBase64': 0 })
    .sort({ createdAt: -1 })
    .limit(500)
    .populate({
      path: 'employeeId',
      select: 'code name dept designation doj managerId status',
      populate: { path: 'managerId', select: 'code name' },
    })
    .lean();
  const today = todayIST();
  res.json({
    items: items.map((o) => {
      const progress = buildOnboardingProgress(o.tasks || [], today);
      return { ...o, progress, onboardingStatus: progress.onboardingStatus };
    }),
  });
};

/** GET /api/v1/talent/onboarding/employee/:employeeId */
export const getOnboardingByEmployee: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const rawId = String(req.params.employeeId || '').trim();
  let empDoc: any = null;
  if (/^[a-f\d]{24}$/i.test(rawId)) {
    empDoc = await Employee.findById(rawId, { _id: 1, managerId: 1 }).lean();
  } else {
    empDoc = await Employee.findOne({ code: rawId.toUpperCase() }, { _id: 1, managerId: 1 }).lean();
  }
  if (!empDoc) throw notFound('Employee');

  const allowed =
    isHR(c) ||
    (await isItStaff(c)) ||
    isSelf(c, empDoc._id) ||
    (c.role === 'manager' && String(empDoc.managerId) === String(c.employeeId));
  if (!allowed) throw forbidden('You do not have permission to view this employee onboarding.');

  const ob = await Onboarding.findOne({ employeeId: empDoc._id }, { 'tasks.submittedDocument.dataBase64': 0 })
    .populate({
      path: 'employeeId',
      select: 'code name dept designation doj managerId status',
      populate: { path: 'managerId', select: 'code name' },
    })
    .lean();
  if (!ob) throw notFound('Onboarding');
  const progress = buildOnboardingProgress(ob.tasks || [], todayIST());
  res.json({ ...ob, progress, onboardingStatus: progress.onboardingStatus });
};

async function canUpdateTask(c: any, ob: any, owner: string) {
  if (isHR(c)) return true;
  if (owner === 'Employee') return isSelf(c, ob.employeeId);
  if (owner === 'IT') return isItStaff(c);
  if (owner === 'Manager') {
    const e = await Employee.findById(ob.employeeId, { managerId: 1 }).lean();
    return c.role === 'manager' && !!e && String(e.managerId) === String(c.employeeId);
  }
  return false; // HR / Finance tasks are administered by HR
}

/** POST /api/v1/talent/onboarding/:id/tasks/:taskId */
export const postOnboardingByIdTasksByTaskId: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const taskId = parse(objectId, req.params.taskId);
  const b = parse(z.object({ done: z.boolean().optional(), reason: str(400).optional(), remarks: str(500).optional() }), req.body);
  const ob = await Onboarding.findById(id);
  if (!ob) throw notFound('Onboarding');
  const t: any = ob.tasks.id(taskId);
  if (!t) throw notFound('Task');
  if (!(await canUpdateTask(c, ob, t.owner))) {
    throw forbidden(`Only ${t.owner === 'Employee' ? 'the employee' : t.owner === 'Manager' ? 'the reporting manager' : 'HR'} or HR can update this task.`);
  }
  if (b.remarks !== undefined) {
    t.remarks = b.remarks;
    ob.markModified('tasks');
  }
  const nextDone = b.done !== undefined ? b.done : Boolean(t.doneAt);
  const alreadySame = Boolean(t.doneAt) === nextDone;
  if (!alreadySame) {
    if (nextDone) {
      if (t.requiresDocument && !t.submittedDocument?.verifiedAt) {
        throw unprocessable(
          t.submittedDocument?.submittedAt
            ? 'HR must verify the submitted document before marking this task completed.'
            : 'The required document must be submitted and verified by HR before marking this task completed.',
        );
      }
      t.doneAt = new Date();
      t.doneBy = c.userId;
      t.doneByName = c.displayName;
      t.history = t.history || [];
      t.history.push({
        action: 'completed',
        at: t.doneAt,
        byUserId: c.userId,
        byName: c.displayName,
      });
    } else {
      const prevDoneAt = t.doneAt || null;
      const prevDoneByName = t.doneByName || '';
      t.history = t.history || [];
      t.history.push({
        action: 'reopened',
        at: new Date(),
        byUserId: c.userId,
        byName: c.displayName,
        reason: b.reason?.trim() || '',
        originalDoneAt: prevDoneAt,
        originalDoneByName: prevDoneByName,
      });
      t.set('doneAt', undefined);
      t.set('doneBy', undefined);
      t.doneByName = '';
    }
    ob.markModified('tasks');
    await ob.save();
    await audit(req, nextDone ? 'Onboarding task completed' : 'Onboarding task reopened', 'Onboarding', id, {
      task: t.title,
      ...(b.reason ? { reason: b.reason.trim() } : {}),
    });
  } else if (b.remarks !== undefined) {
    await ob.save();
  }
  const obj = ob.toObject();
  res.json({
    ...obj,
    progress: { done: obj.tasks.filter((x) => x.doneAt).length, total: obj.tasks.length },
  });
};

/** POST /api/v1/talent/onboarding/:id/tasks */
export const postOnboardingByIdTasks: RequestHandler = async (req, res) => {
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
  const ob = await Onboarding.findById(id);
  if (!ob) throw notFound('Onboarding');
  ob.tasks.push(b as any);
  await ob.save();
  const added = ob.tasks[ob.tasks.length - 1];
  if (b.owner === 'Employee' && added) {
    await notifyOnboardingTaskAssigned({
      onboardingId: ob._id,
      taskId: added._id,
      employeeId: ob.employeeId,
      taskTitle: b.title,
      dueDate: b.dueDate,
      assignerName: ctx(req).displayName,
    });
  }
  await audit(req, 'Onboarding task added', 'Onboarding', id, { task: b.title });
  res.json(ob.toObject());
};

/** POST /api/v1/talent/onboarding/:id/tasks/:taskId/document */
export const postOnboardingTaskDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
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
  const ob = await Onboarding.findById(id);
  if (!ob) throw notFound('Onboarding');
  if (!isHR(c) && !isSelf(c, ob.employeeId)) throw forbidden('Only the employee or HR can upload a document for this task.');
  const t: any = ob.tasks.id(taskId);
  if (!t) throw notFound('Task');

  t.submittedDocument = {
    filename: b.filename,
    contentType: b.contentType,
    size: b.size,
    dataBase64: b.dataBase64,
    submittedAt: new Date(),
    submittedBy: c.userId,
    verifiedAt: undefined,
    verifiedBy: undefined,
    verifiedByName: '',
  };
  t.history = t.history || [];
  t.history.push({
    action: 'document_submitted',
    at: new Date(),
    byUserId: c.userId,
    byName: c.displayName,
    reason: b.filename,
  });
  ob.markModified('tasks');
  await ob.save();
  await audit(req, 'Onboarding document submitted', 'Onboarding', id, { task: t.title, filename: b.filename });
  res.json({ ok: true, filename: b.filename });
};

/** GET /api/v1/talent/onboarding/:id/tasks/:taskId/document */
export const getOnboardingTaskDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const taskId = parse(objectId, req.params.taskId);
  const ob = await Onboarding.findById(id).lean();
  if (!ob) throw notFound('Onboarding');
  if (!isHR(c) && !isSelf(c, ob.employeeId)) throw forbidden('Only the employee or HR can view this document.');
  const t: any = (ob.tasks as any[]).find((x) => String(x._id) === taskId);
  if (!t || !t.submittedDocument?.dataBase64) throw notFound('Document');
  res.json({
    filename: t.submittedDocument.filename,
    contentType: t.submittedDocument.contentType,
    dataBase64: t.submittedDocument.dataBase64,
  });
};

/** POST /api/v1/talent/onboarding/:id/tasks/:taskId/verify-document */
export const postOnboardingTaskVerifyDocument: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const taskId = parse(objectId, req.params.taskId);
  const ob = await Onboarding.findById(id);
  if (!ob) throw notFound('Onboarding');
  const t: any = ob.tasks.id(taskId);
  if (!t) throw notFound('Task');
  if (!t.submittedDocument?.submittedAt) throw unprocessable('No document has been submitted for this task yet.');
  t.submittedDocument.verifiedAt = new Date();
  t.submittedDocument.verifiedBy = c.userId;
  t.submittedDocument.verifiedByName = c.displayName;
  t.history = t.history || [];
  t.history.push({
    action: 'document_verified',
    at: new Date(),
    byUserId: c.userId,
    byName: c.displayName,
    reason: t.submittedDocument.filename,
  });
  ob.markModified('tasks');
  await ob.save();
  await audit(req, 'Onboarding document verified', 'Onboarding', id, { task: t.title, filename: t.submittedDocument.filename });
  res.json({ ok: true });
};

/** PATCH /api/v1/talent/onboarding/:id/tasks/:taskId */
export const patchOnboardingByIdTasksByTaskId: RequestHandler = async (req, res) => {
  const ob = await Onboarding.findById(parse(objectId, req.params.id));
  if (!ob) throw notFound('Onboarding');
  const t = ob.tasks.id(parse(objectId, req.params.taskId));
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
  if (b.remove) t.deleteOne();
  else Object.assign(t, Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)));
  await ob.save();
  res.json(ob.toObject());
};
