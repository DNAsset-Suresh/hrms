import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { Candidate, Employee, Interview, INTERVIEW_MODES, INTERVIEW_RECOMMENDATIONS, INTERVIEW_ROUNDS, User } from '../models/index.js';
import { isHR } from '../services/access.js';
import { audit } from '../services/audit.js';
import { sendRecruitmentEmail } from '../services/email.js';
import { createNotification } from '../services/notifications.js';
import { getSettings } from '../services/settings.js';
import { computeCoolingFieldsOnReject } from '../services/recruitmentCooling.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { dateStr, objectId, parse, reqStr, str, z } from '../validators/common.js';

const scheduleSchema = z.object({
  candidateId: objectId,
  assignedManagerId: objectId,
  round: z.enum(INTERVIEW_ROUNDS).default('Manager'),
  date: dateStr,
  startTime: reqStr(10),
  durationMins: z.coerce.number().int().min(15).max(240).default(45),
  mode: z.enum(INTERVIEW_MODES).default('Online'),
  meetingLink: str(400).optional(),
  location: str(240).optional(),
  instructions: str(1000).optional(),
  hrContact: str(160).optional(),
  remarks: str(1000).optional(),
});

async function notifyAllHR(title: string, message: string, interviewId: string) {
  const hrUsers = await User.find({ role: 'hr', status: 'active' }).select('employeeId').lean();
  const empIds = Array.from(new Set(hrUsers.map((u: any) => u.employeeId).filter(Boolean).map(String)));
  for (const employeeId of empIds) {
    await createNotification({
      recipientEmployeeId: employeeId,
      type: 'hr_update',
      title,
      message,
      relatedEntity: 'Interview',
      relatedId: interviewId,
      actionUrl: '/recruitment',
      dedupeKey: `interview_feedback:${interviewId}:${employeeId}`,
    });
  }
}

/** POST /api/v1/talent/interviews (HR-only) */
export const postInterview: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const b = parse(scheduleSchema, req.body);

  const [cand, mgr, settings] = await Promise.all([
    Candidate.findById(b.candidateId).populate('requisitionId', 'code title dept'),
    Employee.findById(b.assignedManagerId).select('name email code dept designation').lean(),
    getSettings(),
  ]);
  if (!cand) throw notFound('Candidate');
  if (!mgr) throw notFound('Assigned manager');

  const reqDoc: any = cand.requisitionId;
  const company = settings.company || 'DNAsset';

  // Soft scheduling conflict check
  const conflict = await Interview.findOne({
    assignedManagerId: b.assignedManagerId,
    date: b.date,
    startTime: b.startTime,
    status: { $in: ['Scheduled', 'Rescheduled'] },
  }).lean();

  const iv = await Interview.create({
    candidateId: cand._id,
    requisitionId: reqDoc._id,
    assignedManagerId: mgr._id,
    scheduledBy: c.userId,
    round: b.round,
    date: b.date,
    startTime: b.startTime,
    durationMins: b.durationMins,
    timezone: 'Asia/Kolkata',
    mode: b.mode,
    meetingLink: b.meetingLink || '',
    location: b.location || '',
    instructions: b.instructions || '',
    hrContact: b.hrContact || '',
    remarks: b.remarks || '',
    status: 'Scheduled',
  });

  if (cand.stage === 'Applied' || cand.stage === 'Screening') {
    cand.stage = 'Interview';
    await cand.save();
  }

  const venue = b.mode === 'Online' ? b.meetingLink || 'Link to be shared' : b.mode === 'Offline' ? b.location || 'Office' : 'Telephone';
  const [candMail, mgrMail] = await Promise.all([
    sendRecruitmentEmail({
      to: cand.email,
      subject: `Interview Scheduled – ${reqDoc.title}`,
      bodyText: `Dear ${cand.name},\n\nYour ${b.round} interview has been scheduled for the position of ${reqDoc.title}.\n\nInterview Date: ${b.date}\nInterview Time: ${b.startTime} (Asia/Kolkata)\nInterview Mode: ${b.mode}\nMeeting Link / Location: ${venue}\n${b.instructions ? `\nInstructions: ${b.instructions}\n` : ''}\nPlease confirm your availability.\n\nRegards,\nHR Department\n${company}`,
    }),
    mgr.email
      ? sendRecruitmentEmail({
          to: mgr.email,
          subject: `Candidate Interview Assignment – ${cand.name}`,
          bodyText: `Dear ${mgr.name},\n\nYou have been assigned to conduct a ${b.round} interview for:\nCandidate: ${cand.name}\nApplied Position: ${reqDoc.title}\nExperience: ${cand.experienceLabel || 'See profile'}\nInterview Date: ${b.date}\nInterview Time: ${b.startTime} (Asia/Kolkata)\nMode: ${b.mode}\n\nPlease log in to DNAsset HRMS to review the candidate details and submit your feedback after the interview.\n\nRegards,\nHR Department`,
        })
      : Promise.resolve({ ok: false, status: 'not_configured' }),
  ]);

  iv.emailStatus = {
    candidate: candMail.status,
    manager: mgrMail.status,
    lastSentAt: new Date(),
  };
  await iv.save();

  await createNotification({
    recipientEmployeeId: mgr._id,
    type: 'hr_update',
    title: 'Interview Assigned',
    message: `${b.round} interview with ${cand.name} (${reqDoc.title}) on ${b.date} at ${b.startTime}.`,
    relatedEntity: 'Interview',
    relatedId: String(iv._id),
    actionUrl: '/',
    dedupeKey: `interview_assigned:${iv._id}`,
  });

  await audit(req, 'Interview scheduled', 'Interview', iv._id, {
    candidate: cand.name,
    manager: mgr.name,
    date: b.date,
    startTime: b.startTime,
    conflictDetected: !!conflict,
  });

  res.status(201).json({
    ...iv.toObject(),
    conflictWarning: conflict ? `Manager already has an interview scheduled on ${b.date} at ${b.startTime}.` : undefined,
  });
};

/** GET /api/v1/talent/interviews (HR-only) */
export const getInterviews: RequestHandler = async (_req, res) => {
  const items = await Interview.find()
    .sort({ date: -1, startTime: -1 })
    .limit(500)
    .populate('candidateId', 'name email phone stage currentDesignation currentCompany experienceLabel skills education notes')
    .populate('requisitionId', 'code title dept')
    .populate('assignedManagerId', 'name code dept designation email')
    .lean();
  res.json({ items });
};

/** GET /api/v1/talent/interviews/assigned (Manager sees own assigned; HR sees all) */
export const getAssignedInterviews: RequestHandler = async (req, res) => {
  const c = ctx(req);
  if (!isHR(c) && !c.employeeId) return res.json({ items: [] });
  const filter = isHR(c) ? {} : { assignedManagerId: c.employeeId };
  const items = await Interview.find(filter)
    .sort({ date: 1, startTime: 1 })
    .limit(200)
    .populate('candidateId', 'name email phone stage currentDesignation currentCompany experienceLabel skills education notes')
    .populate('requisitionId', 'code title dept')
    .populate('assignedManagerId', 'name code dept designation email')
    .lean();
  res.json({ items });
};

/** PATCH /api/v1/talent/interviews/:id (HR-only reschedule / cancel) */
export const patchInterview: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      round: z.enum(INTERVIEW_ROUNDS).optional(),
      assignedManagerId: objectId.optional(),
      date: dateStr.optional(),
      startTime: str(10).optional(),
      durationMins: z.coerce.number().int().min(15).max(240).optional(),
      mode: z.enum(INTERVIEW_MODES).optional(),
      meetingLink: str(400).optional(),
      location: str(240).optional(),
      instructions: str(1000).optional(),
      remarks: str(1000).optional(),
      status: z.enum(['Scheduled', 'Rescheduled', 'Completed', 'Cancelled', 'No Show']).optional(),
      cancelReason: str(500).optional(),
    }),
    req.body,
  );
  const iv = await Interview.findById(id).populate('candidateId', 'name email').populate('assignedManagerId', 'name email');
  if (!iv) throw notFound('Interview');

  if (b.round !== undefined) iv.round = b.round;
  if (b.assignedManagerId !== undefined) iv.assignedManagerId = b.assignedManagerId as any;
  if (b.date !== undefined) iv.date = b.date;
  if (b.startTime !== undefined) iv.startTime = b.startTime;
  if (b.durationMins !== undefined) iv.durationMins = b.durationMins;
  if (b.mode !== undefined) iv.mode = b.mode;
  if (b.meetingLink !== undefined) iv.meetingLink = b.meetingLink;
  if (b.location !== undefined) iv.location = b.location;
  if (b.instructions !== undefined) iv.instructions = b.instructions;
  if (b.remarks !== undefined) iv.remarks = b.remarks;
  if (b.status !== undefined) iv.status = b.status;
  if (b.cancelReason !== undefined) iv.cancelReason = b.cancelReason;
  await iv.save();

  const cand: any = iv.candidateId;
  const mgr: any = iv.assignedManagerId;
  if (b.status === 'Cancelled' || b.status === 'Rescheduled') {
    const subj = b.status === 'Cancelled' ? `Interview Cancelled` : `Interview Rescheduled (${iv.date} ${iv.startTime})`;
    const body = b.status === 'Cancelled'
      ? `The interview for ${cand.name} on ${iv.date} at ${iv.startTime} has been cancelled.${iv.cancelReason ? ` Reason: ${iv.cancelReason}` : ''}`
      : `The interview for ${cand.name} has been rescheduled to ${iv.date} at ${iv.startTime} (Asia/Kolkata).`;
    await Promise.all([
      sendRecruitmentEmail({ to: cand.email, subject: subj, bodyText: body }),
      mgr?.email ? sendRecruitmentEmail({ to: mgr.email, subject: subj, bodyText: body }) : Promise.resolve(),
    ]);
  }

  await audit(req, `Interview updated (${iv.status})`, 'Interview', iv._id, b);
  res.json(iv.toObject());
};

/** POST /api/v1/talent/interviews/:id/feedback (Assigned manager or HR) */
export const postInterviewFeedback: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const iv = await Interview.findById(id).populate('candidateId', 'name rating').populate('assignedManagerId', 'name');
  if (!iv) throw notFound('Interview');

  if (!isHR(c) && String((iv.assignedManagerId as any)?._id || iv.assignedManagerId) !== String(c.employeeId)) {
    throw forbidden('Only the assigned interviewer or HR can submit feedback for this interview.');
  }
  if (iv.status === 'Cancelled') throw badRequest('Cannot submit feedback for a cancelled interview.');

  const rField = z.coerce.number().int().min(1).max(5);
  const b = parse(
    z.object({
      ratings: z.object({
        relevantExperience: rField,
        functionalKnowledge: rField,
        technicalKnowledge: rField,
        communication: rField,
        problemSolving: rField,
        roleCompetencies: rField,
        overallSuitability: rField,
      }),
      strengths: reqStr(1500),
      improvements: str(1500).optional(),
      observations: str(1500).optional(),
      recommendedDesignation: str(120).optional(),
      recommendedSalary: z.coerce.number().min(0).optional(),
      recommendation: z.enum(INTERVIEW_RECOMMENDATIONS),
      comments: reqStr(2000),
    }),
    req.body,
  );

  const vals = Object.values(b.ratings);
  const overallRating = Math.round((vals.reduce((s, n) => s + n, 0) / vals.length) * 10) / 10;

  iv.feedback = {
    submittedAt: new Date(),
    submittedByUserId: c.userId,
    submittedByName: (iv.assignedManagerId as any)?.name || c.role,
    ratings: b.ratings,
    overallRating,
    strengths: b.strengths,
    improvements: b.improvements || '',
    observations: b.observations || '',
    recommendedDesignation: b.recommendedDesignation || '',
    recommendedSalary: b.recommendedSalary || 0,
    recommendation: b.recommendation,
    comments: b.comments,
  } as any;
  iv.status = b.recommendation === 'Candidate Did Not Attend' ? 'No Show' : 'Completed';
  await iv.save();

  const cand: any = await Candidate.findById((iv.candidateId as any)?._id || iv.candidateId);
  if (cand) {
    cand.rating = Math.min(5, Math.max(0, Math.round(overallRating)));
    await cand.save();
  }

  await notifyAllHR(
    'Interview Feedback Submitted',
    `${iv.feedback?.submittedByName || 'Manager'} submitted feedback for ${cand?.name || 'candidate'}: ${b.recommendation} (${overallRating}/5).`,
    String(iv._id),
  );
  await audit(req, 'Interview feedback submitted', 'Interview', iv._id, {
    recommendation: b.recommendation,
    overallRating,
  });

  res.json(iv.toObject());
};

/** POST /api/v1/talent/interviews/:id/decision (HR-only final decision & optional email) */
export const postInterviewDecision: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const b = parse(
    z.object({
      status: z.enum(['Selected', 'Rejected', 'On Hold', 'Next Round']),
      remarks: str(1500).optional(),
      sendEmail: z.boolean().optional(),
      emailSubject: str(200).optional(),
      emailBody: str(4000).optional(),
    }),
    req.body,
  );

  const iv = await Interview.findById(id).populate('candidateId').populate('requisitionId', 'code title');
  if (!iv) throw notFound('Interview');

  if (b.status === 'Rejected' && !b.remarks?.trim() && !iv.feedback?.comments?.trim()) {
    throw badRequest('Please enter rejection remarks before marking a candidate Rejected.');
  }

  const cand: any = iv.candidateId;
  const reqDoc: any = iv.requisitionId;
  const settings = await getSettings();
  const company = settings.company || 'DNAsset';

  iv.hrDecision = {
    status: b.status,
    decidedAt: new Date(),
    decidedByName: c.role === 'hr' ? 'HR Admin' : 'Admin',
    remarks: b.remarks || '',
    ...(b.sendEmail ? { notificationSentAt: new Date() } : {}),
  } as any;
  await iv.save();

  if (cand) {
    if (b.status === 'Selected') cand.stage = 'Offer';
    else if (b.status === 'Rejected') {
      cand.stage = 'Rejected';
      const rejReason = (b.remarks || '').trim() || iv.feedback?.comments?.trim() || 'Rejected after interview';
      const { setFields, unsetFields, historyEntry } = await computeCoolingFieldsOnReject({
        candidateId: String(cand._id),
        requisition: reqDoc,
        reason: rejReason,
      });
      Object.assign(cand, setFields);
      for (const k of Object.keys(unsetFields || {})) {
        (cand as any)[k] = undefined;
      }
      if (historyEntry) {
        cand.coolingHistory = [...(cand.coolingHistory || []), historyEntry];
      }
    } else if (b.status === 'Next Round') cand.stage = 'Interview';
    await cand.save();
  }

  let emailResult: any = null;
  if (b.sendEmail && cand?.email) {
    const defaultSubject =
      b.status === 'Selected'
        ? `Selection Confirmation – ${reqDoc?.title || 'Position'}`
        : `Update on Your Application – ${reqDoc?.title || 'Position'}`;
    const defaultBody =
      b.status === 'Selected'
        ? `Dear ${cand.name},\n\nWe are pleased to inform you that you have been selected for the position of ${reqDoc?.title || ''} at ${company}.\n\nOur HR team will contact you shortly regarding the offer letter and joining formalities.\n\nRegards,\nHR Department\n${company}`
        : `Dear ${cand.name},\n\nThank you for interviewing for the ${reqDoc?.title || ''} position at ${company}. Your application status is now: ${b.status}.\n\nRegards,\nHR Department\n${company}`;
    emailResult = await sendRecruitmentEmail({
      to: cand.email,
      subject: b.emailSubject || defaultSubject,
      bodyText: b.emailBody || defaultBody,
    });
  }

  await audit(req, `HR decision: ${b.status}`, 'Interview', iv._id, {
    candidate: cand?.name,
    sendEmail: !!b.sendEmail,
  });

  res.json({ interview: iv.toObject(), emailResult });
};

/** DELETE /api/v1/talent/interviews/:id (HR-only) */
export const deleteInterview: RequestHandler = async (req, res) => {
  const id = parse(objectId, req.params.id);
  const iv = await Interview.findByIdAndDelete(id);
  if (!iv) throw notFound('Interview');
  await audit(req, 'Interview deleted', 'Interview', id, { date: iv.date, round: iv.round });
  res.json({ ok: true });
};
