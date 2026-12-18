import type { RequestHandler } from 'express';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { candidateCoolingHistory, candidates, employees, interviews, requisitions, users } from '../db/schema/index.js';
import { INTERVIEW_MODES, INTERVIEW_RECOMMENDATIONS, INTERVIEW_ROUNDS } from '../db/schema/common.js';
import { fromDbDate, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { isHR } from '../services/access.js';
import { audit } from '../services/audit.js';
import { sendRecruitmentEmail } from '../services/email.js';
import { createNotification } from '../services/notifications.js';
import { computeCoolingFieldsOnReject } from '../services/recruitmentCooling.js';
import { getSettings } from '../services/settings.js';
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

function serializeInterview(
  iv: typeof interviews.$inferSelect,
  cand?: Record<string, any> | null,
  reqDoc?: Record<string, any> | null,
  mgr?: Record<string, any> | null,
) {
  return {
    ...withId(iv),
    date: fromDbDate(iv.date),
    emailStatus: {
      candidate: iv.emailStatusCandidate,
      manager: iv.emailStatusManager,
      lastSentAt: iv.emailLastSentAt,
    },
    hrDecision: iv.hrDecisionStatus
      ? {
          status: iv.hrDecisionStatus,
          decidedAt: iv.hrDecisionAt,
          decidedByName: iv.hrDecisionByName,
          remarks: iv.hrDecisionRemarks,
          notificationSentAt: iv.hrDecisionNotificationSentAt,
        }
      : undefined,
    candidateId: cand ? withId(cand as any) : iv.candidateId,
    requisitionId: reqDoc ? withId(reqDoc as any) : iv.requisitionId,
    assignedManagerId: mgr ? withId(mgr as any) : iv.assignedManagerId,
  };
}

async function notifyAllHR(title: string, message: string, interviewId: string) {
  const db = getDb();
  const hrUsers = await db
    .select({ employeeId: users.employeeId })
    .from(users)
    .where(and(eq(users.role, 'hr'), eq(users.status, 'active')));
  const empIds = Array.from(new Set(hrUsers.map((u) => u.employeeId).filter((x): x is string => Boolean(x))));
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
  const db = getDb();
  const b = parse(scheduleSchema, req.body);

  const [candRow, mgr, settings] = await Promise.all([
    db
      .select({
        cand: candidates,
        req: { id: requisitions.id, code: requisitions.code, title: requisitions.title, dept: requisitions.dept },
      })
      .from(candidates)
      .leftJoin(requisitions, eq(candidates.requisitionId, requisitions.id))
      .where(eq(candidates.id, b.candidateId))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select({ id: employees.id, name: employees.name, email: employees.email, code: employees.code, dept: employees.dept, designation: employees.designation })
      .from(employees)
      .where(eq(employees.id, b.assignedManagerId))
      .limit(1)
      .then((r) => r[0] ?? null),
    getSettings(),
  ]);
  if (!candRow?.cand) throw notFound('Candidate');
  if (!mgr) throw notFound('Assigned manager');

  const cand = candRow.cand;
  const reqDoc = candRow.req!;
  const company = settings.company || 'DNAsset';

  const [conflictRow] = await db
    .select({ id: interviews.id })
    .from(interviews)
    .where(
      and(
        eq(interviews.assignedManagerId, b.assignedManagerId),
        eq(interviews.date, b.date),
        eq(interviews.startTime, b.startTime),
        inArray(interviews.status, ['Scheduled', 'Rescheduled']),
      ),
    )
    .limit(1);

  const [iv] = await db
    .insert(interviews)
    .values({
      candidateId: cand.id,
      requisitionId: reqDoc.id,
      assignedManagerId: mgr.id,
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
    })
    .returning();

  if (cand.stage === 'Applied' || cand.stage === 'Screening') {
    await db.update(candidates).set({ stage: 'Interview', updatedAt: new Date() }).where(eq(candidates.id, cand.id));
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

  const [updatedIv] = await db
    .update(interviews)
    .set({
      emailStatusCandidate: candMail.status,
      emailStatusManager: mgrMail.status,
      emailLastSentAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(interviews.id, iv.id))
    .returning();

  await createNotification({
    recipientEmployeeId: mgr.id,
    type: 'hr_update',
    title: 'Interview Assigned',
    message: `${b.round} interview with ${cand.name} (${reqDoc.title}) on ${b.date} at ${b.startTime}.`,
    relatedEntity: 'Interview',
    relatedId: iv.id,
    actionUrl: '/',
    dedupeKey: `interview_assigned:${iv.id}`,
  });

  await audit(req, 'Interview scheduled', 'Interview', iv.id, {
    candidate: cand.name,
    manager: mgr.name,
    date: b.date,
    startTime: b.startTime,
    conflictDetected: !!conflictRow,
  });

  res.status(201).json({
    ...serializeInterview(updatedIv ?? iv),
    conflictWarning: conflictRow ? `Manager already has an interview scheduled on ${b.date} at ${b.startTime}.` : undefined,
  });
};

/** GET /api/v1/talent/interviews (HR-only) */
export const getInterviews: RequestHandler = async (_req, res) => {
  const db = getDb();
  const rows = await db
    .select({
      iv: interviews,
      cand: {
        id: candidates.id,
        name: candidates.name,
        email: candidates.email,
        phone: candidates.phone,
        stage: candidates.stage,
        currentDesignation: candidates.currentDesignation,
        currentCompany: candidates.currentCompany,
        experienceLabel: candidates.experienceLabel,
        skills: candidates.skills,
        education: candidates.education,
        notes: candidates.notes,
      },
      req: { id: requisitions.id, code: requisitions.code, title: requisitions.title, dept: requisitions.dept },
      mgr: { id: employees.id, name: employees.name, code: employees.code, dept: employees.dept, designation: employees.designation, email: employees.email },
    })
    .from(interviews)
    .leftJoin(candidates, eq(interviews.candidateId, candidates.id))
    .leftJoin(requisitions, eq(interviews.requisitionId, requisitions.id))
    .leftJoin(employees, eq(interviews.assignedManagerId, employees.id))
    .orderBy(desc(interviews.date), desc(interviews.startTime))
    .limit(500);
  res.json({ items: rows.map(({ iv, cand, req, mgr }) => serializeInterview(iv, cand, req, mgr)) });
};

/** GET /api/v1/talent/interviews/assigned (Manager sees own assigned; HR sees all) */
export const getAssignedInterviews: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!isHR(c) && !c.employeeId) return res.json({ items: [] });
  const rows = await db
    .select({
      iv: interviews,
      cand: {
        id: candidates.id,
        name: candidates.name,
        email: candidates.email,
        phone: candidates.phone,
        stage: candidates.stage,
        currentDesignation: candidates.currentDesignation,
        currentCompany: candidates.currentCompany,
        experienceLabel: candidates.experienceLabel,
        skills: candidates.skills,
        education: candidates.education,
        notes: candidates.notes,
      },
      req: { id: requisitions.id, code: requisitions.code, title: requisitions.title, dept: requisitions.dept },
      mgr: { id: employees.id, name: employees.name, code: employees.code, dept: employees.dept, designation: employees.designation, email: employees.email },
    })
    .from(interviews)
    .leftJoin(candidates, eq(interviews.candidateId, candidates.id))
    .leftJoin(requisitions, eq(interviews.requisitionId, requisitions.id))
    .leftJoin(employees, eq(interviews.assignedManagerId, employees.id))
    .where(isHR(c) ? undefined : eq(interviews.assignedManagerId, c.employeeId!))
    .orderBy(asc(interviews.date), asc(interviews.startTime))
    .limit(200);
  res.json({ items: rows.map(({ iv, cand, req, mgr }) => serializeInterview(iv, cand, req, mgr)) });
};

/** PATCH /api/v1/talent/interviews/:id (HR-only reschedule / cancel) */
export const patchInterview: RequestHandler = async (req, res) => {
  const db = getDb();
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
  const [existing] = await db.select().from(interviews).where(eq(interviews.id, id)).limit(1);
  if (!existing) throw notFound('Interview');

  const patch: Partial<typeof interviews.$inferInsert> = { updatedAt: new Date() };
  if (b.round !== undefined) patch.round = b.round;
  if (b.assignedManagerId !== undefined) patch.assignedManagerId = b.assignedManagerId;
  if (b.date !== undefined) patch.date = b.date;
  if (b.startTime !== undefined) patch.startTime = b.startTime;
  if (b.durationMins !== undefined) patch.durationMins = b.durationMins;
  if (b.mode !== undefined) patch.mode = b.mode;
  if (b.meetingLink !== undefined) patch.meetingLink = b.meetingLink;
  if (b.location !== undefined) patch.location = b.location;
  if (b.instructions !== undefined) patch.instructions = b.instructions;
  if (b.remarks !== undefined) patch.remarks = b.remarks;
  if (b.status !== undefined) patch.status = b.status;
  if (b.cancelReason !== undefined) patch.cancelReason = b.cancelReason;

  const [iv] = await db.update(interviews).set(patch).where(eq(interviews.id, id)).returning();
  const [cand, mgr] = await Promise.all([
    db.select({ id: candidates.id, name: candidates.name, email: candidates.email }).from(candidates).where(eq(candidates.id, iv.candidateId)).limit(1).then((r) => r[0] ?? null),
    db.select({ id: employees.id, name: employees.name, email: employees.email }).from(employees).where(eq(employees.id, iv.assignedManagerId)).limit(1).then((r) => r[0] ?? null),
  ]);

  const ivDate = fromDbDate(iv.date);
  if ((b.status === 'Cancelled' || b.status === 'Rescheduled') && cand?.email) {
    const subj = b.status === 'Cancelled' ? 'Interview Cancelled' : `Interview Rescheduled (${ivDate} ${iv.startTime})`;
    const body =
      b.status === 'Cancelled'
        ? `The interview for ${cand.name} on ${ivDate} at ${iv.startTime} has been cancelled.${iv.cancelReason ? ` Reason: ${iv.cancelReason}` : ''}`
        : `The interview for ${cand.name} has been rescheduled to ${ivDate} at ${iv.startTime} (Asia/Kolkata).`;
    await Promise.all([
      sendRecruitmentEmail({ to: cand.email, subject: subj, bodyText: body }),
      mgr?.email ? sendRecruitmentEmail({ to: mgr.email, subject: subj, bodyText: body }) : Promise.resolve(),
    ]);
  }

  await audit(req, `Interview updated (${iv.status})`, 'Interview', iv.id, b);
  res.json(serializeInterview(iv, cand, null, mgr));
};

/** POST /api/v1/talent/interviews/:id/feedback (Assigned manager or HR) */
export const postInterviewFeedback: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [iv] = await db.select().from(interviews).where(eq(interviews.id, id)).limit(1);
  if (!iv) throw notFound('Interview');

  if (!isHR(c) && String(iv.assignedManagerId) !== String(c.employeeId)) {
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

  const [mgr, cand] = await Promise.all([
    db.select({ id: employees.id, name: employees.name }).from(employees).where(eq(employees.id, iv.assignedManagerId)).limit(1).then((r) => r[0] ?? null),
    db.select({ id: candidates.id, name: candidates.name, rating: candidates.rating }).from(candidates).where(eq(candidates.id, iv.candidateId)).limit(1).then((r) => r[0] ?? null),
  ]);

  const vals = Object.values(b.ratings);
  const overallRating = Math.round((vals.reduce((s, n) => s + n, 0) / vals.length) * 10) / 10;

  const feedback = {
    submittedAt: new Date(),
    submittedByUserId: c.userId,
    submittedByName: mgr?.name || c.role,
    ratings: b.ratings,
    overallRating,
    strengths: b.strengths,
    improvements: b.improvements || '',
    observations: b.observations || '',
    recommendedDesignation: b.recommendedDesignation || '',
    recommendedSalary: b.recommendedSalary || 0,
    recommendation: b.recommendation,
    comments: b.comments,
  };
  const nextStatus = b.recommendation === 'Candidate Did Not Attend' ? 'No Show' : 'Completed';
  const [updated] = await db
    .update(interviews)
    .set({ feedback, status: nextStatus, updatedAt: new Date() })
    .where(eq(interviews.id, id))
    .returning();

  if (cand) {
    await db
      .update(candidates)
      .set({ rating: Math.min(5, Math.max(0, Math.round(overallRating))), updatedAt: new Date() })
      .where(eq(candidates.id, cand.id));
  }

  await notifyAllHR(
    'Interview Feedback Submitted',
    `${feedback.submittedByName || 'Manager'} submitted feedback for ${cand?.name || 'candidate'}: ${b.recommendation} (${overallRating}/5).`,
    updated.id,
  );
  await audit(req, 'Interview feedback submitted', 'Interview', updated.id, {
    recommendation: b.recommendation,
    overallRating,
  });

  res.json(serializeInterview(updated, cand, null, mgr));
};

/** POST /api/v1/talent/interviews/:id/decision (HR-only final decision & optional email) */
export const postInterviewDecision: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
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

  const [iv] = await db.select().from(interviews).where(eq(interviews.id, id)).limit(1);
  if (!iv) throw notFound('Interview');

  if (b.status === 'Rejected' && !b.remarks?.trim() && !(iv.feedback as any)?.comments?.trim()) {
    throw badRequest('Please enter rejection remarks before marking a candidate Rejected.');
  }

  const [[cand], [reqDoc], settings] = await Promise.all([
    db.select().from(candidates).where(eq(candidates.id, iv.candidateId)).limit(1),
    db.select({ id: requisitions.id, code: requisitions.code, title: requisitions.title }).from(requisitions).where(eq(requisitions.id, iv.requisitionId)).limit(1),
    getSettings(),
  ]);
  const company = settings.company || 'DNAsset';
  const now = new Date();

  const [updatedIv] = await db
    .update(interviews)
    .set({
      hrDecisionStatus: b.status,
      hrDecisionAt: now,
      hrDecisionByName: c.role === 'hr' ? 'HR Admin' : 'Admin',
      hrDecisionRemarks: b.remarks || '',
      hrDecisionNotificationSentAt: b.sendEmail ? now : iv.hrDecisionNotificationSentAt,
      updatedAt: now,
    })
    .where(eq(interviews.id, id))
    .returning();

  let updatedCand = cand;
  if (cand) {
    if (b.status === 'Selected') {
      [updatedCand] = await db.update(candidates).set({ stage: 'Offer', updatedAt: new Date() }).where(eq(candidates.id, cand.id)).returning();
    } else if (b.status === 'Rejected') {
      const rejReason = (b.remarks || '').trim() || (iv.feedback as any)?.comments?.trim() || 'Rejected after interview';
      const { setFields, historyEntry } = await computeCoolingFieldsOnReject({
        candidateId: cand.id,
        requisition: reqDoc,
        reason: rejReason,
      });
      [updatedCand] = await db
        .update(candidates)
        .set({ stage: 'Rejected', ...setFields, updatedAt: new Date() })
        .where(eq(candidates.id, cand.id))
        .returning();
      if (historyEntry) {
        await db.insert(candidateCoolingHistory).values(historyEntry);
      }
    } else if (b.status === 'Next Round') {
      [updatedCand] = await db.update(candidates).set({ stage: 'Interview', updatedAt: new Date() }).where(eq(candidates.id, cand.id)).returning();
    }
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

  await audit(req, `HR decision: ${b.status}`, 'Interview', updatedIv.id, {
    candidate: cand?.name,
    sendEmail: !!b.sendEmail,
  });

  res.json({ interview: serializeInterview(updatedIv, updatedCand, reqDoc, null), emailResult });
};

/** DELETE /api/v1/talent/interviews/:id (HR-only) */
export const deleteInterview: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [iv] = await db.delete(interviews).where(eq(interviews.id, id)).returning();
  if (!iv) throw notFound('Interview');
  await audit(req, 'Interview deleted', 'Interview', id, { date: fromDbDate(iv.date), round: iv.round });
  res.json({ ok: true });
};
