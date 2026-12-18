import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { bytea, employees } from './people.js';
import { storedFiles } from './system.js';

export const requisitions = pgTable(
  'requisitions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    title: text('title').notNull(),
    dept: text('dept').notNull(),
    location: text('location').notNull().default(''),
    band: text('band').notNull().default(''),
    openings: integer('openings').notNull(),
    filled: integer('filled').notNull().default(0),
    status: text('status').notNull().default('Open'),
    hiringManagerId: uuid('hiring_manager_id').references(() => employees.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_requisitions_code').on(t.code)],
);

export const candidates = pgTable(
  'candidates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    requisitionId: uuid('requisition_id')
      .notNull()
      .references(() => requisitions.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email').notNull(),
    phone: text('phone').notNull().default(''),
    phone10: text('phone10').notNull().default(''),
    source: text('source').notNull().default(''),
    expectedCtcPaise: bigint('expected_ctc_paise', { mode: 'number' }).notNull().default(0),
    rating: integer('rating').notNull().default(0),
    notes: text('notes').notNull().default(''),
    stage: text('stage').notNull().default('Applied'),
    resumeFileId: uuid('resume_file_id').references((): AnyPgColumn => storedFiles.id, { onDelete: 'set null' }),
    resumeDraftId: uuid('resume_draft_id').references((): AnyPgColumn => resumeExtractionDrafts.id, { onDelete: 'set null' }),
    resumeHash: text('resume_hash').notNull().default(''),
    currentDesignation: text('current_designation').notNull().default(''),
    currentCompany: text('current_company').notNull().default(''),
    location: text('location').notNull().default(''),
    experienceMonths: integer('experience_months').notNull().default(0),
    experienceLabel: text('experience_label').notNull().default(''),
    skills: text('skills').array().notNull().default(sql`'{}'::text[]`),
    education: text('education').array().notNull().default(sql`'{}'::text[]`),
    linkedin: text('linkedin').notNull().default(''),
    portfolio: text('portfolio').notNull().default(''),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason').notNull().default(''),
    coolingStartedAt: timestamp('cooling_started_at', { withTimezone: true }),
    coolingPeriodUntil: timestamp('cooling_period_until', { withTimezone: true }),
    coolingDurationDays: integer('cooling_duration_days').notNull().default(0),
    coolingScope: text('cooling_scope').notNull().default('all_jobs'),
    coolingReason: text('cooling_reason').notNull().default(''),
    coolingRemovedAt: timestamp('cooling_removed_at', { withTimezone: true }),
    coolingRemovedBy: uuid('cooling_removed_by').references(() => users.id, { onDelete: 'set null' }),
    coolingRemovalReason: text('cooling_removal_reason').notNull().default(''),
    hiredEmployeeId: uuid('hired_employee_id').references(() => employees.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_candidates_req_email').on(t.requisitionId, t.email),
    index('idx_candidates_cooling_until').on(t.coolingPeriodUntil),
    index('idx_candidates_resume_hash').on(t.resumeHash),
    index('idx_candidates_phone10').on(t.phone10),
    uniqueIndex('ux_candidates_hired_emp').on(t.hiredEmployeeId).where(sql`${t.hiredEmployeeId} IS NOT NULL`),
  ],
);

export const candidateCoolingHistory = pgTable(
  'candidate_cooling_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id, { onDelete: 'cascade' }),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    coolingStartedAt: timestamp('cooling_started_at', { withTimezone: true }),
    coolingUntil: timestamp('cooling_until', { withTimezone: true }),
    durationDays: integer('duration_days').notNull().default(0),
    scope: text('scope').notNull().default('all_jobs'),
    requisitionId: uuid('requisition_id').references(() => requisitions.id, { onDelete: 'set null' }),
    requisitionCode: text('requisition_code').notNull().default(''),
    requisitionTitle: text('requisition_title').notNull().default(''),
    reason: text('reason').notNull().default(''),
    status: text('status').notNull().default('active'),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedByName: text('removed_by_name').notNull().default(''),
    removalReason: text('removal_reason').notNull().default(''),
  },
  (t) => [index('idx_cand_cooling_hist_cand_status').on(t.candidateId, t.status)],
);

export const resumeExtractionDrafts = pgTable(
  'resume_extraction_drafts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    requisitionId: uuid('requisition_id').references(() => requisitions.id, { onDelete: 'set null' }),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    fileHash: text('file_hash').notNull(),
    data: bytea('data').notNull(),
    status: text('status').notNull().default('processing'),
    errorMessage: text('error_message').notNull().default(''),
    extracted: jsonb('extracted').$type<Record<string, any>>().notNull().default({}),
    fieldStatus: jsonb('field_status').$type<Record<string, any>>().notNull().default({}),
    savedCandidateId: uuid('saved_candidate_id').references((): AnyPgColumn => candidates.id, { onDelete: 'set null' }),
    notes: text('notes').notNull().default(''),
    source: text('source').notNull().default('Resume upload'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_resume_drafts_file_hash').on(t.fileHash),
    index('idx_resume_drafts_created').on(t.createdAt),
    index('idx_resume_drafts_status_created').on(t.status, t.createdAt),
  ],
);

export const resumeDraftDuplicateCandidates = pgTable(
  'resume_draft_duplicate_candidates',
  {
    draftId: uuid('draft_id')
      .notNull()
      .references(() => resumeExtractionDrafts.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id, { onDelete: 'cascade' }),
  },
  (t) => [uniqueIndex('ux_resume_draft_dup_pair').on(t.draftId, t.candidateId)],
);

export const interviews = pgTable(
  'interviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id, { onDelete: 'cascade' }),
    requisitionId: uuid('requisition_id')
      .notNull()
      .references(() => requisitions.id, { onDelete: 'cascade' }),
    assignedManagerId: uuid('assigned_manager_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    scheduledBy: uuid('scheduled_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    round: text('round').notNull().default('Manager'),
    date: date('date', { mode: 'string' }).notNull(),
    startTime: text('start_time').notNull(),
    durationMins: integer('duration_mins').notNull().default(45),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    mode: text('mode').notNull().default('Online'),
    meetingLink: text('meeting_link').notNull().default(''),
    location: text('location').notNull().default(''),
    instructions: text('instructions').notNull().default(''),
    hrContact: text('hr_contact').notNull().default(''),
    remarks: text('remarks').notNull().default(''),
    status: text('status').notNull().default('Scheduled'),
    cancelReason: text('cancel_reason').notNull().default(''),
    feedback: jsonb('feedback').$type<Record<string, any> | null>(),
    emailStatusCandidate: text('email_status_candidate').notNull().default('pending'),
    emailStatusManager: text('email_status_manager').notNull().default('pending'),
    emailLastSentAt: timestamp('email_last_sent_at', { withTimezone: true }),
    hrDecisionStatus: text('hr_decision_status'),
    hrDecisionAt: timestamp('hr_decision_at', { withTimezone: true }),
    hrDecisionByName: text('hr_decision_by_name').notNull().default(''),
    hrDecisionRemarks: text('hr_decision_remarks').notNull().default(''),
    hrDecisionNotificationSentAt: timestamp('hr_decision_notification_sent_at', { withTimezone: true }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_interviews_mgr_date').on(t.assignedManagerId, t.date),
    index('idx_interviews_cand_created').on(t.candidateId, t.createdAt),
    index('idx_interviews_date_status').on(t.date, t.status),
  ],
);

export const offers = pgTable(
  'offers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id, { onDelete: 'cascade' }),
    template: text('template').notNull(),
    designation: text('designation').notNull(),
    dept: text('dept'),
    location: text('location'),
    joiningDate: date('joining_date', { mode: 'string' }).notNull(),
    ctcPaise: bigint('ctc_paise', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('Draft'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_offers_cand_created').on(t.candidateId, t.createdAt)],
);

export const offerVersions = pgTable(
  'offer_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    n: integer('n').notNull(),
    body: text('body').notNull(),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [uniqueIndex('ux_offer_versions_offer_n').on(t.offerId, t.n)],
);

export const onboardings = pgTable(
  'onboardings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    startedOn: date('started_on', { mode: 'string' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_onboardings_employee_id').on(t.employeeId)],
);

export const onboardingTasks = pgTable(
  'onboarding_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    onboardingId: uuid('onboarding_id')
      .notNull()
      .references(() => onboardings.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    remarks: text('remarks').notNull().default(''),
    owner: text('owner').notNull(),
    dueDate: date('due_date', { mode: 'string' }),
    doneAt: timestamp('done_at', { withTimezone: true }),
    doneBy: uuid('done_by').references(() => users.id, { onDelete: 'set null' }),
    doneByName: text('done_by_name').notNull().default(''),
    requiresDocument: boolean('requires_document').notNull().default(false),
    submittedDocFilename: text('submitted_doc_filename').notNull().default(''),
    submittedDocContentType: text('submitted_doc_content_type').notNull().default(''),
    submittedDocSize: integer('submitted_doc_size').notNull().default(0),
    submittedDocData: bytea('submitted_doc_data'),
    submittedDocAt: timestamp('submitted_doc_at', { withTimezone: true }),
    submittedDocBy: uuid('submitted_doc_by').references(() => users.id, { onDelete: 'set null' }),
    verifiedDocAt: timestamp('verified_doc_at', { withTimezone: true }),
    verifiedDocBy: uuid('verified_doc_by').references(() => users.id, { onDelete: 'set null' }),
    verifiedDocByName: text('verified_doc_by_name').notNull().default(''),
  },
  (t) => [index('idx_onboarding_tasks_ob_order').on(t.onboardingId, t.sortOrder)],
);

export const onboardingTaskHistory = pgTable(
  'onboarding_task_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => onboardingTasks.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    byUserId: uuid('by_user_id').references(() => users.id, { onDelete: 'set null' }),
    byName: text('by_name').notNull().default(''),
    reason: text('reason').notNull().default(''),
    originalDoneAt: timestamp('original_done_at', { withTimezone: true }),
    originalDoneByName: text('original_done_by_name').notNull().default(''),
  },
  (t) => [index('idx_onboarding_task_hist_task_id').on(t.taskId)],
);

export const goals = pgTable(
  'goals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    cycle: text('cycle').notNull(),
    title: text('title').notNull(),
    measure: text('measure').notNull().default(''),
    weight: integer('weight').notNull(),
    progress: integer('progress').notNull().default(0),
    evidence: text('evidence').notNull().default(''),
    selfRating: integer('self_rating').notNull().default(0),
    selfNote: text('self_note').notNull().default(''),
    mgrRating: integer('mgr_rating').notNull().default(0),
    mgrNote: text('mgr_note').notNull().default(''),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_goals_emp_cycle').on(t.employeeId, t.cycle)],
);

export const appraisals = pgTable(
  'appraisals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    cycle: text('cycle').notNull(),
    status: text('status').notNull().default('Draft'),
    overallRating: doublePrecision('overall_rating'),
    managerComment: text('manager_comment'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_appraisals_emp_cycle').on(t.employeeId, t.cycle)],
);

export const courses = pgTable(
  'courses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    title: text('title').notNull(),
    category: text('category'),
    mode: text('mode').notNull().default('E-learning'),
    hours: doublePrecision('hours').notNull().default(1),
    mandatory: boolean('mandatory').notNull().default(false),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_courses_title').on(t.title)],
);

export const enrollments = pgTable(
  'enrollments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('Enrolled'),
    assignedBy: uuid('assigned_by').references(() => users.id, { onDelete: 'set null' }),
    completedOn: date('completed_on', { mode: 'string' }),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ux_enrollments_emp_course').on(t.employeeId, t.courseId)],
);
