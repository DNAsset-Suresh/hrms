import { Schema, model } from 'mongoose';
import { ObjectId, dateOnly, opts } from './common.js';

const reqSchema = new Schema(
  {
    code: { type: String, required: true, unique: true },
    title: { type: String, required: true },
    dept: { type: String, required: true },
    location: { type: String, default: '' },
    band: { type: String, default: '' },
    openings: { type: Number, required: true, min: 1 },
    filled: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['Open', 'On hold', 'Filled', 'Closed'], default: 'Open' },
    hiringManagerId: { type: ObjectId, ref: 'Employee' },
  },
  opts,
);
export const Requisition = model('Requisition', reqSchema);

export const STAGES = ['Applied', 'Screening', 'Interview', 'Offer', 'Hired', 'Rejected'] as const;
const candSchema = new Schema(
  {
    requisitionId: { type: ObjectId, ref: 'Requisition', required: true },
    name: { type: String, required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, default: '' },
    source: { type: String, default: '' },
    expectedCtcPaise: { type: Number, default: 0, min: 0 },
    rating: { type: Number, min: 0, max: 5, default: 0 },
    notes: { type: String, default: '' },
    stage: { type: String, enum: STAGES, default: 'Applied' },
    resumeFileId: { type: ObjectId, ref: 'StoredFile' },
    resumeDraftId: { type: ObjectId, ref: 'ResumeExtractionDraft' },
    resumeHash: { type: String, default: '' },
    currentDesignation: { type: String, default: '' },
    currentCompany: { type: String, default: '' },
    location: { type: String, default: '' },
    experienceMonths: { type: Number, default: 0, min: 0 },
    experienceLabel: { type: String, default: '' },
    skills: { type: [String], default: [] },
    education: { type: [String], default: [] },
    linkedin: { type: String, default: '' },
    portfolio: { type: String, default: '' },
    rejectedAt: Date,
    rejectionReason: { type: String, default: '' },
    coolingStartedAt: Date,
    coolingPeriodUntil: Date,
    coolingDurationDays: { type: Number, default: 0, min: 0 },
    coolingScope: { type: String, enum: ['all_jobs', 'same_position'], default: 'all_jobs' },
    coolingReason: { type: String, default: '' },
    coolingRemovedAt: Date,
    coolingRemovedBy: { type: ObjectId, ref: 'User' },
    coolingRemovalReason: { type: String, default: '' },
    coolingHistory: [
      {
        rejectedAt: Date,
        coolingStartedAt: Date,
        coolingUntil: Date,
        durationDays: { type: Number, default: 0 },
        scope: { type: String, default: 'all_jobs' },
        requisitionId: { type: ObjectId, ref: 'Requisition' },
        requisitionCode: { type: String, default: '' },
        requisitionTitle: { type: String, default: '' },
        reason: { type: String, default: '' },
        status: { type: String, enum: ['active', 'expired', 'removed'], default: 'active' },
        removedAt: Date,
        removedByName: { type: String, default: '' },
        removalReason: { type: String, default: '' },
      },
    ],
    hiredEmployeeId: { type: ObjectId, ref: 'Employee' },
  },
  opts,
);
candSchema.index({ requisitionId: 1, email: 1 }, { unique: true });
candSchema.index({ coolingPeriodUntil: 1 });
candSchema.index({ resumeHash: 1 });
candSchema.index({ hiredEmployeeId: 1 }, { unique: true, partialFilterExpression: { hiredEmployeeId: { $type: 'objectId' } } });
export const Candidate = model('Candidate', candSchema);

export const RESUME_DRAFT_STATUSES = ['processing', 'ready', 'failed', 'saved', 'archived'] as const;
const resumeDraftSchema = new Schema(
  {
    requisitionId: { type: ObjectId, ref: 'Requisition' },
    uploadedBy: { type: ObjectId, ref: 'User', required: true },
    filename: { type: String, required: true },
    contentType: { type: String, required: true },
    size: { type: Number, required: true, min: 1 },
    fileHash: { type: String, required: true, index: true },
    dataBase64: { type: String, required: true, select: false },
    status: { type: String, enum: RESUME_DRAFT_STATUSES, default: 'processing' },
    errorMessage: { type: String, default: '' },
    extracted: {
      name: { type: String, default: '' },
      email: { type: String, default: '' },
      phone: { type: String, default: '' },
      altPhone: { type: String, default: '' },
      location: { type: String, default: '' },
      linkedin: { type: String, default: '' },
      portfolio: { type: String, default: '' },
      currentDesignation: { type: String, default: '' },
      currentCompany: { type: String, default: '' },
      summary: { type: String, default: '' },
      department: { type: String, default: '' },
      totalExperienceMonths: { type: Number, default: 0 },
      internshipMonths: { type: Number, default: 0 },
      experienceLabel: { type: String, default: '' },
      experienceUncertain: { type: Boolean, default: false },
      isFresher: { type: Boolean, default: false },
      skills: { type: [String], default: [] },
      education: { type: [String], default: [] },
      certifications: { type: [String], default: [] },
      employmentHistory: [
        {
          company: { type: String, default: '' },
          designation: { type: String, default: '' },
          startDate: { type: String, default: '' },
          endDate: { type: String, default: '' },
          isCurrent: { type: Boolean, default: false },
          isInternship: { type: Boolean, default: false },
          durationLabel: { type: String, default: '' },
        },
      ],
    },
    fieldStatus: { type: Schema.Types.Mixed, default: {} },
    duplicateCandidateIds: [{ type: ObjectId, ref: 'Candidate' }],
    savedCandidateId: { type: ObjectId, ref: 'Candidate' },
    notes: { type: String, default: '' },
    source: { type: String, default: 'Resume upload' },
  },
  opts,
);
resumeDraftSchema.index({ createdAt: -1 });
resumeDraftSchema.index({ status: 1, createdAt: -1 });
export const ResumeExtractionDraft = model('ResumeExtractionDraft', resumeDraftSchema);

export const INTERVIEW_MODES = ['Online', 'Offline', 'Telephone'] as const;
export const INTERVIEW_ROUNDS = ['HR', 'Technical', 'Manager', 'Final'] as const;
export const INTERVIEW_STATUSES = ['Scheduled', 'Rescheduled', 'Completed', 'Cancelled', 'No Show'] as const;
export const INTERVIEW_RECOMMENDATIONS = [
  'Recommended for Selection',
  'Recommended for Rejection',
  'On Hold',
  'Next Interview Round',
  'Reschedule',
  'Candidate Did Not Attend',
] as const;

const interviewSchema = new Schema(
  {
    candidateId: { type: ObjectId, ref: 'Candidate', required: true },
    requisitionId: { type: ObjectId, ref: 'Requisition', required: true },
    assignedManagerId: { type: ObjectId, ref: 'Employee', required: true },
    scheduledBy: { type: ObjectId, ref: 'User', required: true },
    round: { type: String, enum: INTERVIEW_ROUNDS, default: 'Manager' },
    date: { ...dateOnly, required: true },
    startTime: { type: String, required: true },
    durationMins: { type: Number, default: 45, min: 15, max: 240 },
    timezone: { type: String, default: 'Asia/Kolkata' },
    mode: { type: String, enum: INTERVIEW_MODES, default: 'Online' },
    meetingLink: { type: String, default: '' },
    location: { type: String, default: '' },
    instructions: { type: String, default: '' },
    hrContact: { type: String, default: '' },
    remarks: { type: String, default: '' },
    status: { type: String, enum: INTERVIEW_STATUSES, default: 'Scheduled' },
    cancelReason: { type: String, default: '' },
    feedback: {
      submittedAt: Date,
      submittedByUserId: { type: ObjectId, ref: 'User' },
      submittedByName: { type: String, default: '' },
      ratings: {
        relevantExperience: { type: Number, min: 1, max: 5 },
        functionalKnowledge: { type: Number, min: 1, max: 5 },
        technicalKnowledge: { type: Number, min: 1, max: 5 },
        communication: { type: Number, min: 1, max: 5 },
        problemSolving: { type: Number, min: 1, max: 5 },
        roleCompetencies: { type: Number, min: 1, max: 5 },
        overallSuitability: { type: Number, min: 1, max: 5 },
      },
      overallRating: { type: Number, min: 0, max: 5, default: 0 },
      strengths: { type: String, default: '' },
      improvements: { type: String, default: '' },
      observations: { type: String, default: '' },
      recommendedDesignation: { type: String, default: '' },
      recommendedSalary: { type: Number, default: 0, min: 0 },
      recommendation: { type: String, enum: INTERVIEW_RECOMMENDATIONS },
      comments: { type: String, default: '' },
    },
    emailStatus: {
      candidate: { type: String, default: 'pending' },
      manager: { type: String, default: 'pending' },
      lastSentAt: Date,
    },
    hrDecision: {
      status: { type: String, enum: ['Selected', 'Rejected', 'On Hold', 'Next Round'] },
      decidedAt: Date,
      decidedByName: { type: String, default: '' },
      remarks: { type: String, default: '' },
      notificationSentAt: Date,
    },
  },
  opts,
);
interviewSchema.index({ assignedManagerId: 1, date: 1 });
interviewSchema.index({ candidateId: 1, createdAt: -1 });
interviewSchema.index({ date: 1, status: 1 });
export const Interview = model('Interview', interviewSchema);

const offerSchema = new Schema(
  {
    candidateId: { type: ObjectId, ref: 'Candidate', required: true },
    template: { type: String, required: true },
    designation: { type: String, required: true },
    dept: String,
    location: String,
    joiningDate: { ...dateOnly, required: true },
    ctcPaise: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ['Draft', 'Sent', 'Accepted', 'Declined', 'Withdrawn'], default: 'Draft' },
    versions: [
      {
        n: Number,
        body: String,
        source: { type: String, enum: ['template', 'edit', 'ai'] },
        createdAt: { type: Date, default: Date.now },
        byUserId: { type: ObjectId, ref: 'User' },
      },
    ],
    sentAt: Date,
    respondedAt: Date,
  },
  opts,
);
offerSchema.index({ candidateId: 1, createdAt: -1 });
export const Offer = model('Offer', offerSchema);

const obSchema = new Schema(
  {
    employeeId: { type: ObjectId, ref: 'Employee', required: true, unique: true },
    startedOn: dateOnly,
    tasks: [
      {
        title: { type: String, required: true },
        description: { type: String, default: '' },
        remarks: { type: String, default: '' },
        owner: { type: String, enum: ['HR', 'Employee', 'Manager', 'IT', 'Finance'], required: true },
        dueDate: dateOnly,
        doneAt: Date,
        doneBy: { type: ObjectId, ref: 'User' },
        doneByName: { type: String, default: '' },
        requiresDocument: { type: Boolean, default: false },
        submittedDocument: {
          filename: { type: String, default: '' },
          contentType: { type: String, default: '' },
          size: { type: Number, default: 0 },
          dataBase64: { type: String, default: '' },
          submittedAt: Date,
          submittedBy: { type: ObjectId, ref: 'User' },
          verifiedAt: Date,
          verifiedBy: { type: ObjectId, ref: 'User' },
          verifiedByName: { type: String, default: '' },
        },
        history: [
          {
            action: { type: String, enum: ['completed', 'reopened', 'document_submitted', 'document_verified'], required: true },
            at: { type: Date, default: Date.now },
            byUserId: { type: ObjectId, ref: 'User' },
            byName: { type: String, default: '' },
            reason: { type: String, default: '' },
            originalDoneAt: Date,
            originalDoneByName: { type: String, default: '' },
          },
        ],
      },
    ],
  },
  opts,
);
export const Onboarding = model('Onboarding', obSchema);

const goalSchema = new Schema(
  {
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    cycle: { type: String, required: true },
    title: { type: String, required: true },
    measure: { type: String, default: '' },
    weight: { type: Number, required: true, min: 1, max: 100 },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    evidence: { type: String, default: '' },
    selfRating: { type: Number, min: 0, max: 5, default: 0 },
    selfNote: { type: String, default: '' },
    mgrRating: { type: Number, min: 0, max: 5, default: 0 },
    mgrNote: { type: String, default: '' },
  },
  opts,
);
goalSchema.index({ employeeId: 1, cycle: 1 });
export const Goal = model('Goal', goalSchema);
const appraisalSchema = new Schema(
  {
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    cycle: { type: String, required: true },
    status: { type: String, enum: ['Draft', 'Goals submitted', 'Self-assessed', 'Reviewed'], default: 'Draft' },
    overallRating: Number,
    managerComment: String,
    reviewedBy: { type: ObjectId, ref: 'User' },
  },
  opts,
);
appraisalSchema.index({ employeeId: 1, cycle: 1 }, { unique: true });
export const Appraisal = model('Appraisal', appraisalSchema);

const courseSchema = new Schema(
  { title: { type: String, required: true, unique: true }, category: String, mode: { type: String, enum: ['E-learning', 'Instructor-led', 'Workshop', 'Blended'], default: 'E-learning' }, hours: { type: Number, min: 0, default: 1 }, mandatory: { type: Boolean, default: false }, active: { type: Boolean, default: true } },
  opts,
);
export const Course = model('Course', courseSchema);
const enrollSchema = new Schema(
  { employeeId: { type: ObjectId, ref: 'Employee', required: true }, courseId: { type: ObjectId, ref: 'Course', required: true }, status: { type: String, enum: ['Enrolled', 'Completed'], default: 'Enrolled' }, assignedBy: { type: ObjectId, ref: 'User' }, completedOn: dateOnly },
  opts,
);
enrollSchema.index({ employeeId: 1, courseId: 1 }, { unique: true });
export const Enrollment = model('Enrollment', enrollSchema);
