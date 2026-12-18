CREATE TABLE "counters" (
	"key" text PRIMARY KEY NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"user_id" uuid NOT NULL,
	"response" jsonb,
	"status" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "login_throttles" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"csrf_token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text,
	"role" text NOT NULL,
	"employee_id" uuid,
	"display_name" text NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"permissions" text[] DEFAULT '{}'::text[] NOT NULL,
	"module_permissions" jsonb,
	"invite_token_hash" text,
	"invite_expires_at" timestamp with time zone,
	"password_changed_at" timestamp with time zone,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "benefit_enrollments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"since" date,
	"status" text DEFAULT 'Enrolled' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "benefit_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'Insurance' NOT NULL,
	"description" text,
	"employer_cost_paise" bigint DEFAULT 0 NOT NULL,
	"auto" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employee_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"category" text NOT NULL,
	"title" text NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"data" "bytea" NOT NULL,
	"expiry_date" date,
	"uploaded_by" uuid NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employee_profile_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"field" text NOT NULL,
	"label" text NOT NULL,
	"current_value" text DEFAULT '' NOT NULL,
	"requested_value" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" text DEFAULT '' NOT NULL,
	"decision_note" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"personal_email" text DEFAULT '' NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"gender" text DEFAULT '' NOT NULL,
	"dob" date,
	"doj" date NOT NULL,
	"dept" text NOT NULL,
	"designation" text NOT NULL,
	"employment_type" text DEFAULT 'Full-Time' NOT NULL,
	"manager_id" uuid,
	"role" text DEFAULT 'employee' NOT NULL,
	"state" text DEFAULT 'Karnataka' NOT NULL,
	"work_location_id" uuid,
	"profile_photo" text DEFAULT '' NOT NULL,
	"emergency_contact_name" text DEFAULT '' NOT NULL,
	"emergency_contact_relation" text DEFAULT '' NOT NULL,
	"emergency_contact_phone" text DEFAULT '' NOT NULL,
	"tax_regime" text DEFAULT 'New' NOT NULL,
	"tax_declared_deductions_paise" bigint DEFAULT 0 NOT NULL,
	"tax_notes" text DEFAULT '' NOT NULL,
	"ctc_paise" bigint NOT NULL,
	"pan" text,
	"uan" text,
	"esic" text,
	"bank_account" text,
	"ifsc" text,
	"address" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'Active' NOT NULL,
	"probation_months" integer DEFAULT 6 NOT NULL,
	"probation_end_date" date,
	"confirmation_date" date,
	"lwd" date,
	"exited_at" timestamp with time zone,
	"deactivated_at" timestamp with time zone,
	"deactivation_reason" text DEFAULT '' NOT NULL,
	"leave_lock" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "salary_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"previous_ctc_paise" bigint NOT NULL,
	"ctc_paise" bigint NOT NULL,
	"effective_from" date NOT NULL,
	"reason" text NOT NULL,
	"by_user_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workforce_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dept" text NOT NULL,
	"headcount" integer NOT NULL,
	"budget_paise" bigint NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attendance_correction_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"correction_id" uuid NOT NULL,
	"action" text,
	"by_user_id" uuid,
	"by_name" text,
	"role" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"from_status" text,
	"to_status" text
);
--> statement-breakpoint
CREATE TABLE "attendance_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"date" date NOT NULL,
	"in_time" text NOT NULL,
	"out_time" text NOT NULL,
	"mode" text DEFAULT 'Office' NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"reviewer_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attendances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"date" date NOT NULL,
	"in_at" timestamp with time zone,
	"out_at" timestamp with time zone,
	"in_time" text,
	"out_time" text,
	"mode" text DEFAULT 'Office' NOT NULL,
	"status" text DEFAULT 'Present' NOT NULL,
	"source" text DEFAULT 'punch' NOT NULL,
	"minutes" integer DEFAULT 0 NOT NULL,
	"assigned_work_location_id" uuid,
	"work_location_snapshot" jsonb,
	"in_location" jsonb,
	"out_location" jsonb,
	"gps_status" text DEFAULT 'Not Required' NOT NULL,
	"distance_meters" double precision,
	"gps_accuracy_meters" double precision,
	"exception_reason" text DEFAULT '' NOT NULL,
	"gps_review_status" text DEFAULT 'None' NOT NULL,
	"gps_review_by" uuid,
	"gps_review_at" timestamp with time zone,
	"gps_review_note" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "holidays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"date" date NOT NULL,
	"name" text NOT NULL,
	"optional" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leave_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"leave_id" uuid NOT NULL,
	"action" text,
	"by_user_id" uuid,
	"by_name" text,
	"role" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"from_status" text,
	"to_status" text
);
--> statement-breakpoint
CREATE TABLE "leave_year_splits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"leave_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"days" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leaves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"type" text NOT NULL,
	"from" date NOT NULL,
	"to" date NOT NULL,
	"days" double precision NOT NULL,
	"half_day" boolean DEFAULT false NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"reviewer_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"radius_meters" integer DEFAULT 150 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compliance_filings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period" text NOT NULL,
	"kind" text NOT NULL,
	"label" text,
	"due_date" date,
	"status" text DEFAULT 'Pending' NOT NULL,
	"reference" text,
	"filed_on" date,
	"by_user_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"category" text NOT NULL,
	"date" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"description" text NOT NULL,
	"receipt_file_id" uuid,
	"warnings" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'Submitted' NOT NULL,
	"reviewer_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	"payment_via" text,
	"payment_ref" text,
	"payment_at" timestamp with time zone,
	"payment_by_user_id" uuid,
	"reserved_by_run_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"source_period" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"applied_run_id" uuid,
	"created_by" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_line_expenses" (
	"payroll_line_id" uuid NOT NULL,
	"expense_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"period" text NOT NULL,
	"kind" text DEFAULT 'Regular' NOT NULL,
	"run_code" text,
	"title" text,
	"payment_type" text,
	"payment_date" text,
	"payment_ref" text,
	"paid_at" timestamp with time zone,
	"amount_mode" text,
	"outstanding_balance_paise" bigint,
	"status" text DEFAULT 'Draft' NOT NULL,
	"employee_id" uuid NOT NULL,
	"snapshot" jsonb,
	"days_in_period" integer,
	"eligible_days" integer,
	"lop_days" double precision,
	"paid_days" double precision,
	"earnings" jsonb,
	"gross_paise" bigint,
	"reimbursement_paise" bigint,
	"deductions" jsonb,
	"employer" jsonb,
	"total_deductions_paise" bigint,
	"net_paise" bigint,
	"warnings" text[] DEFAULT '{}'::text[] NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_run_approval_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"action" text,
	"by_user_id" uuid,
	"by_name" text,
	"at" timestamp with time zone,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "payroll_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period" text NOT NULL,
	"kind" text DEFAULT 'Regular' NOT NULL,
	"status" text DEFAULT 'Draft' NOT NULL,
	"run_code" text,
	"title" text,
	"payment_type" text,
	"payment_date" date,
	"amount_mode" text,
	"reason" text,
	"hr_notes" text,
	"attachment_file_id" uuid,
	"payment_ref" text,
	"paid_at" timestamp with time zone,
	"failure_reason" text,
	"rejection_reason" text,
	"rule_set_id" uuid,
	"rule_snapshot" jsonb,
	"totals" jsonb,
	"calculated_at" timestamp with time zone,
	"calculated_by" uuid,
	"locked_at" timestamp with time zone,
	"locked_by" uuid,
	"note" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "statutory_rule_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"rules" jsonb NOT NULL,
	"rule_meta" jsonb,
	"source" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "appraisals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"cycle" text NOT NULL,
	"status" text DEFAULT 'Draft' NOT NULL,
	"overall_rating" double precision,
	"manager_comment" text,
	"reviewed_by" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "candidate_cooling_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"rejected_at" timestamp with time zone,
	"cooling_started_at" timestamp with time zone,
	"cooling_until" timestamp with time zone,
	"duration_days" integer DEFAULT 0 NOT NULL,
	"scope" text DEFAULT 'all_jobs' NOT NULL,
	"requisition_id" uuid,
	"requisition_code" text DEFAULT '' NOT NULL,
	"requisition_title" text DEFAULT '' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by_name" text DEFAULT '' NOT NULL,
	"removal_reason" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requisition_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"phone10" text DEFAULT '' NOT NULL,
	"source" text DEFAULT '' NOT NULL,
	"expected_ctc_paise" bigint DEFAULT 0 NOT NULL,
	"rating" integer DEFAULT 0 NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"stage" text DEFAULT 'Applied' NOT NULL,
	"resume_file_id" uuid,
	"resume_draft_id" uuid,
	"resume_hash" text DEFAULT '' NOT NULL,
	"current_designation" text DEFAULT '' NOT NULL,
	"current_company" text DEFAULT '' NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"experience_months" integer DEFAULT 0 NOT NULL,
	"experience_label" text DEFAULT '' NOT NULL,
	"skills" text[] DEFAULT '{}'::text[] NOT NULL,
	"education" text[] DEFAULT '{}'::text[] NOT NULL,
	"linkedin" text DEFAULT '' NOT NULL,
	"portfolio" text DEFAULT '' NOT NULL,
	"rejected_at" timestamp with time zone,
	"rejection_reason" text DEFAULT '' NOT NULL,
	"cooling_started_at" timestamp with time zone,
	"cooling_period_until" timestamp with time zone,
	"cooling_duration_days" integer DEFAULT 0 NOT NULL,
	"cooling_scope" text DEFAULT 'all_jobs' NOT NULL,
	"cooling_reason" text DEFAULT '' NOT NULL,
	"cooling_removed_at" timestamp with time zone,
	"cooling_removed_by" uuid,
	"cooling_removal_reason" text DEFAULT '' NOT NULL,
	"hired_employee_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "courses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"category" text,
	"mode" text DEFAULT 'E-learning' NOT NULL,
	"hours" double precision DEFAULT 1 NOT NULL,
	"mandatory" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "enrollments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"status" text DEFAULT 'Enrolled' NOT NULL,
	"assigned_by" uuid,
	"completed_on" date,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"cycle" text NOT NULL,
	"title" text NOT NULL,
	"measure" text DEFAULT '' NOT NULL,
	"weight" integer NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"evidence" text DEFAULT '' NOT NULL,
	"self_rating" integer DEFAULT 0 NOT NULL,
	"self_note" text DEFAULT '' NOT NULL,
	"mgr_rating" integer DEFAULT 0 NOT NULL,
	"mgr_note" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"requisition_id" uuid NOT NULL,
	"assigned_manager_id" uuid NOT NULL,
	"scheduled_by" uuid NOT NULL,
	"round" text DEFAULT 'Manager' NOT NULL,
	"date" date NOT NULL,
	"start_time" text NOT NULL,
	"duration_mins" integer DEFAULT 45 NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"mode" text DEFAULT 'Online' NOT NULL,
	"meeting_link" text DEFAULT '' NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"hr_contact" text DEFAULT '' NOT NULL,
	"remarks" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'Scheduled' NOT NULL,
	"cancel_reason" text DEFAULT '' NOT NULL,
	"feedback" jsonb,
	"email_status_candidate" text DEFAULT 'pending' NOT NULL,
	"email_status_manager" text DEFAULT 'pending' NOT NULL,
	"email_last_sent_at" timestamp with time zone,
	"hr_decision_status" text,
	"hr_decision_at" timestamp with time zone,
	"hr_decision_by_name" text DEFAULT '' NOT NULL,
	"hr_decision_remarks" text DEFAULT '' NOT NULL,
	"hr_decision_notification_sent_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offer_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offer_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"body" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"by_user_id" uuid
);
--> statement-breakpoint
CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"template" text NOT NULL,
	"designation" text NOT NULL,
	"dept" text,
	"location" text,
	"joining_date" date NOT NULL,
	"ctc_paise" bigint NOT NULL,
	"status" text DEFAULT 'Draft' NOT NULL,
	"sent_at" timestamp with time zone,
	"responded_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding_task_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"action" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"by_user_id" uuid,
	"by_name" text DEFAULT '' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"original_done_at" timestamp with time zone,
	"original_done_by_name" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"onboarding_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"remarks" text DEFAULT '' NOT NULL,
	"owner" text NOT NULL,
	"due_date" date,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"done_by_name" text DEFAULT '' NOT NULL,
	"requires_document" boolean DEFAULT false NOT NULL,
	"submitted_doc_filename" text DEFAULT '' NOT NULL,
	"submitted_doc_content_type" text DEFAULT '' NOT NULL,
	"submitted_doc_size" integer DEFAULT 0 NOT NULL,
	"submitted_doc_data" "bytea",
	"submitted_doc_at" timestamp with time zone,
	"submitted_doc_by" uuid,
	"verified_doc_at" timestamp with time zone,
	"verified_doc_by" uuid,
	"verified_doc_by_name" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboardings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"started_on" date,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "requisitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"title" text NOT NULL,
	"dept" text NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"band" text DEFAULT '' NOT NULL,
	"openings" integer NOT NULL,
	"filled" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'Open' NOT NULL,
	"hiring_manager_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "resume_draft_duplicate_candidates" (
	"draft_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "resume_extraction_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requisition_id" uuid,
	"uploaded_by" uuid NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"file_hash" text NOT NULL,
	"data" "bytea" NOT NULL,
	"status" text DEFAULT 'processing' NOT NULL,
	"error_message" text DEFAULT '' NOT NULL,
	"extracted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"field_status" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"saved_candidate_id" uuid,
	"notes" text DEFAULT '' NOT NULL,
	"source" text DEFAULT 'Resume upload' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"action" text,
	"employee_id" uuid,
	"condition" text,
	"note" text,
	"on_date" date,
	"by_user_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"type" text NOT NULL,
	"model" text NOT NULL,
	"serial" text NOT NULL,
	"purchase_date" date,
	"value_paise" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'In stock' NOT NULL,
	"assigned_to" uuid,
	"assigned_on" date,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "case_attachments" (
	"case_id" uuid NOT NULL,
	"file_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "case_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_id" uuid NOT NULL,
	"by_user_id" uuid,
	"by_name" text,
	"text" text,
	"private" boolean DEFAULT false NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"requester_id" uuid NOT NULL,
	"type" text NOT NULL,
	"subject" text NOT NULL,
	"details" text NOT NULL,
	"confidential" boolean DEFAULT false NOT NULL,
	"priority" text DEFAULT 'Medium' NOT NULL,
	"assigned_to_user_id" uuid,
	"status" text DEFAULT 'Open' NOT NULL,
	"resolved_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exit_approval_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exit_id" uuid NOT NULL,
	"action" text,
	"by_user_id" uuid,
	"by_name" text,
	"role" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"from_status" text,
	"to_status" text
);
--> statement-breakpoint
CREATE TABLE "exit_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exit_id" uuid NOT NULL,
	"doc_type" text NOT NULL,
	"title" text,
	"file_id" uuid,
	"uploaded_by" uuid,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exit_supporting_files" (
	"exit_id" uuid NOT NULL,
	"file_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exit_task_supporting_files" (
	"exit_task_id" uuid NOT NULL,
	"file_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exit_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exit_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"department" text DEFAULT 'HR' NOT NULL,
	"owner" text,
	"assigned_to" uuid,
	"due_date" date,
	"status" text DEFAULT 'Pending' NOT NULL,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "exits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"type" text NOT NULL,
	"reason" text NOT NULL,
	"remarks" text DEFAULT '' NOT NULL,
	"initiated_by" text NOT NULL,
	"submitted_on" date NOT NULL,
	"proposed_lwd" date,
	"expected_lwd" date,
	"lwd" date,
	"actual_lwd" date,
	"notice_days" integer,
	"notice_waived" boolean DEFAULT false NOT NULL,
	"early_release_approved" boolean DEFAULT false NOT NULL,
	"early_release_by" uuid,
	"early_release_at" timestamp with time zone,
	"status" text DEFAULT 'Submitted' NOT NULL,
	"approval_status" text DEFAULT 'Pending' NOT NULL,
	"process_status" text DEFAULT 'Initiated' NOT NULL,
	"reviewer_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	"cancellation_reason" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"mgr_rec_decision" text DEFAULT 'None' NOT NULL,
	"mgr_rec_note" text DEFAULT '' NOT NULL,
	"mgr_rec_by" uuid,
	"mgr_rec_at" timestamp with time zone,
	"exit_interview" jsonb,
	"settlement_adjustments" jsonb,
	"settlement_payment_status" text DEFAULT 'Pending' NOT NULL,
	"settlement_payment_ref" text DEFAULT '' NOT NULL,
	"settlement_payment_paid_at" timestamp with time zone,
	"settlement_payment_paid_by" uuid,
	"settlement_payment_approved_at" timestamp with time zone,
	"settlement_payment_approved_by" uuid,
	"access_revoked_at" timestamp with time zone,
	"access_revoked_by" uuid,
	"settlement" jsonb,
	"settled_at" timestamp with time zone,
	"settled_by" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_user_id" uuid,
	"actor_label" text,
	"action" text NOT NULL,
	"entity" text,
	"entity_id" text,
	"detail" jsonb,
	"request_id" text
);
--> statement-breakpoint
CREATE TABLE "hr_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"category" text DEFAULT 'HR Policy' NOT NULL,
	"version" text DEFAULT '1.0' NOT NULL,
	"effective_from" date NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"content" text NOT NULL,
	"requires_acknowledgement" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hr_policy_acknowledgements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"policy_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"acknowledged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipient_employee_id" uuid NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"related_entity" text DEFAULT '' NOT NULL,
	"related_id" text DEFAULT '' NOT NULL,
	"action_url" text DEFAULT '' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read" boolean DEFAULT false NOT NULL,
	"read_at" timestamp with time zone,
	"dedupe_key" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" text PRIMARY KEY DEFAULT 'company' NOT NULL,
	"company" text DEFAULT 'DNAsset' NOT NULL,
	"tagline" text DEFAULT 'The Signature in Real Estate' NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"logo_file_id" uuid,
	"departments" text[] DEFAULT ARRAY['Engineering', 'Sales', 'Human Resources', 'Finance', 'Administration']::text[] NOT NULL,
	"work_states" text[] DEFAULT ARRAY['Karnataka', 'Maharashtra', 'Tamil Nadu', 'West Bengal', 'Telangana', 'Gujarat', 'Delhi', 'Haryana', 'Uttar Pradesh']::text[] NOT NULL,
	"weekend_days" integer[] DEFAULT ARRAY[0, 6]::integer[] NOT NULL,
	"notice_days" integer DEFAULT 60 NOT NULL,
	"min_joining_age" integer DEFAULT 18 NOT NULL,
	"leave" jsonb DEFAULT '{"CL":12,"SL":12,"EL":18}'::jsonb NOT NULL,
	"payroll" jsonb DEFAULT '{"basicPct":40,"hraPctOfBasic":50}'::jsonb NOT NULL,
	"expense_policy" jsonb DEFAULT '{"maxAgeDays":90,"limitsPaise":{"Travel":1000000,"Meals":300000,"Internet":150000,"Accommodation":800000,"Client entertainment":500000,"Other":500000}}'::jsonb NOT NULL,
	"appraisal_cycle" text DEFAULT 'FY 2026-27' NOT NULL,
	"appraisal_cycles" text[] DEFAULT ARRAY['FY 2026-27']::text[] NOT NULL,
	"recruitment_cooling" jsonb DEFAULT '{"enabled":true,"durationDays":90,"scope":"all_jobs","startTrigger":"rejection_date","notificationMessage":"Thank you for your interest in {company}. A candidate cooling-off period applies until {eligibleDate}. You are welcome to apply again after that date."}'::jsonb NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stored_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"owner_employee_id" uuid,
	"uploaded_by" uuid NOT NULL,
	"purpose" text NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"assigned_to" uuid NOT NULL,
	"assigned_by_user_id" uuid NOT NULL,
	"assigned_by_employee_id" uuid,
	"assigned_by_name" text NOT NULL,
	"assigned_by_role" text NOT NULL,
	"assigned_date" date NOT NULL,
	"due_date" date NOT NULL,
	"priority" text DEFAULT 'Medium' NOT NULL,
	"status" text DEFAULT 'Open' NOT NULL,
	"completed_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_report_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid NOT NULL,
	"by_user_id" uuid NOT NULL,
	"by_name" text NOT NULL,
	"by_role" text NOT NULL,
	"text" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"task_id" uuid,
	"task_title" text DEFAULT '' NOT NULL,
	"report_date" date NOT NULL,
	"completion_pct" integer,
	"remarks" text DEFAULT '' NOT NULL,
	"issue_category" text DEFAULT '' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"description" text NOT NULL,
	"attachment_file_id" uuid,
	"status" text DEFAULT 'Pending' NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrollments" ADD CONSTRAINT "benefit_enrollments_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrollments" ADD CONSTRAINT "benefit_enrollments_plan_id_benefit_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."benefit_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_documents" ADD CONSTRAINT "employee_documents_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_documents" ADD CONSTRAINT "employee_documents_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_profile_change_requests" ADD CONSTRAINT "employee_profile_change_requests_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_manager_id_employees_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_work_location_id_work_locations_id_fk" FOREIGN KEY ("work_location_id") REFERENCES "public"."work_locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_revisions" ADD CONSTRAINT "salary_revisions_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_revisions" ADD CONSTRAINT "salary_revisions_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_correction_history" ADD CONSTRAINT "attendance_correction_history_correction_id_attendance_corrections_id_fk" FOREIGN KEY ("correction_id") REFERENCES "public"."attendance_corrections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_correction_history" ADD CONSTRAINT "attendance_correction_history_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendances" ADD CONSTRAINT "attendances_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendances" ADD CONSTRAINT "attendances_assigned_work_location_id_work_locations_id_fk" FOREIGN KEY ("assigned_work_location_id") REFERENCES "public"."work_locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendances" ADD CONSTRAINT "attendances_gps_review_by_users_id_fk" FOREIGN KEY ("gps_review_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_history" ADD CONSTRAINT "leave_history_leave_id_leaves_id_fk" FOREIGN KEY ("leave_id") REFERENCES "public"."leaves"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_history" ADD CONSTRAINT "leave_history_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_splits" ADD CONSTRAINT "leave_year_splits_leave_id_leaves_id_fk" FOREIGN KEY ("leave_id") REFERENCES "public"."leaves"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_locations" ADD CONSTRAINT "work_locations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_locations" ADD CONSTRAINT "work_locations_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compliance_filings" ADD CONSTRAINT "compliance_filings_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_receipt_file_id_stored_files_id_fk" FOREIGN KEY ("receipt_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_payment_by_user_id_users_id_fk" FOREIGN KEY ("payment_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_reserved_by_run_id_payroll_runs_id_fk" FOREIGN KEY ("reserved_by_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_applied_run_id_payroll_runs_id_fk" FOREIGN KEY ("applied_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_line_expenses" ADD CONSTRAINT "payroll_line_expenses_payroll_line_id_payroll_lines_id_fk" FOREIGN KEY ("payroll_line_id") REFERENCES "public"."payroll_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_line_expenses" ADD CONSTRAINT "payroll_line_expenses_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_approval_history" ADD CONSTRAINT "payroll_run_approval_history_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_approval_history" ADD CONSTRAINT "payroll_run_approval_history_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_attachment_file_id_stored_files_id_fk" FOREIGN KEY ("attachment_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_rule_set_id_statutory_rule_sets_id_fk" FOREIGN KEY ("rule_set_id") REFERENCES "public"."statutory_rule_sets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_calculated_by_users_id_fk" FOREIGN KEY ("calculated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_locked_by_users_id_fk" FOREIGN KEY ("locked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_rule_sets" ADD CONSTRAINT "statutory_rule_sets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appraisals" ADD CONSTRAINT "appraisals_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appraisals" ADD CONSTRAINT "appraisals_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_cooling_history" ADD CONSTRAINT "candidate_cooling_history_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_cooling_history" ADD CONSTRAINT "candidate_cooling_history_requisition_id_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."requisitions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_requisition_id_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."requisitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_resume_file_id_stored_files_id_fk" FOREIGN KEY ("resume_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_resume_draft_id_resume_extraction_drafts_id_fk" FOREIGN KEY ("resume_draft_id") REFERENCES "public"."resume_extraction_drafts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_cooling_removed_by_users_id_fk" FOREIGN KEY ("cooling_removed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_hired_employee_id_employees_id_fk" FOREIGN KEY ("hired_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_requisition_id_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."requisitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_assigned_manager_id_employees_id_fk" FOREIGN KEY ("assigned_manager_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_scheduled_by_users_id_fk" FOREIGN KEY ("scheduled_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_task_history" ADD CONSTRAINT "onboarding_task_history_task_id_onboarding_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."onboarding_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_task_history" ADD CONSTRAINT "onboarding_task_history_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_tasks" ADD CONSTRAINT "onboarding_tasks_onboarding_id_onboardings_id_fk" FOREIGN KEY ("onboarding_id") REFERENCES "public"."onboardings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_tasks" ADD CONSTRAINT "onboarding_tasks_done_by_users_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_tasks" ADD CONSTRAINT "onboarding_tasks_submitted_doc_by_users_id_fk" FOREIGN KEY ("submitted_doc_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_tasks" ADD CONSTRAINT "onboarding_tasks_verified_doc_by_users_id_fk" FOREIGN KEY ("verified_doc_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_hiring_manager_id_employees_id_fk" FOREIGN KEY ("hiring_manager_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_draft_duplicate_candidates" ADD CONSTRAINT "resume_draft_duplicate_candidates_draft_id_resume_extraction_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."resume_extraction_drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_draft_duplicate_candidates" ADD CONSTRAINT "resume_draft_duplicate_candidates_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_extraction_drafts" ADD CONSTRAINT "resume_extraction_drafts_requisition_id_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."requisitions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_extraction_drafts" ADD CONSTRAINT "resume_extraction_drafts_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_extraction_drafts" ADD CONSTRAINT "resume_extraction_drafts_saved_candidate_id_candidates_id_fk" FOREIGN KEY ("saved_candidate_id") REFERENCES "public"."candidates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_history" ADD CONSTRAINT "asset_history_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_history" ADD CONSTRAINT "asset_history_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_history" ADD CONSTRAINT "asset_history_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_assigned_to_employees_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_attachments" ADD CONSTRAINT "case_attachments_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_attachments" ADD CONSTRAINT "case_attachments_file_id_stored_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."stored_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_notes" ADD CONSTRAINT "case_notes_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_notes" ADD CONSTRAINT "case_notes_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_requester_id_employees_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_assigned_to_user_id_users_id_fk" FOREIGN KEY ("assigned_to_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_approval_history" ADD CONSTRAINT "exit_approval_history_exit_id_exits_id_fk" FOREIGN KEY ("exit_id") REFERENCES "public"."exits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_approval_history" ADD CONSTRAINT "exit_approval_history_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_documents" ADD CONSTRAINT "exit_documents_exit_id_exits_id_fk" FOREIGN KEY ("exit_id") REFERENCES "public"."exits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_documents" ADD CONSTRAINT "exit_documents_file_id_stored_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_documents" ADD CONSTRAINT "exit_documents_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_supporting_files" ADD CONSTRAINT "exit_supporting_files_exit_id_exits_id_fk" FOREIGN KEY ("exit_id") REFERENCES "public"."exits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_supporting_files" ADD CONSTRAINT "exit_supporting_files_file_id_stored_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."stored_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_task_supporting_files" ADD CONSTRAINT "exit_task_supporting_files_exit_task_id_exit_tasks_id_fk" FOREIGN KEY ("exit_task_id") REFERENCES "public"."exit_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_task_supporting_files" ADD CONSTRAINT "exit_task_supporting_files_file_id_stored_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."stored_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_tasks" ADD CONSTRAINT "exit_tasks_exit_id_exits_id_fk" FOREIGN KEY ("exit_id") REFERENCES "public"."exits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_tasks" ADD CONSTRAINT "exit_tasks_assigned_to_employees_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_tasks" ADD CONSTRAINT "exit_tasks_done_by_users_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_early_release_by_users_id_fk" FOREIGN KEY ("early_release_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_mgr_rec_by_users_id_fk" FOREIGN KEY ("mgr_rec_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_settlement_payment_paid_by_users_id_fk" FOREIGN KEY ("settlement_payment_paid_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_settlement_payment_approved_by_users_id_fk" FOREIGN KEY ("settlement_payment_approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_access_revoked_by_users_id_fk" FOREIGN KEY ("access_revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_settled_by_users_id_fk" FOREIGN KEY ("settled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_policies" ADD CONSTRAINT "hr_policies_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_policy_acknowledgements" ADD CONSTRAINT "hr_policy_acknowledgements_policy_id_hr_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."hr_policies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_policy_acknowledgements" ADD CONSTRAINT "hr_policy_acknowledgements_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_employee_id_employees_id_fk" FOREIGN KEY ("recipient_employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_logo_file_id_stored_files_id_fk" FOREIGN KEY ("logo_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_owner_employee_id_employees_id_fk" FOREIGN KEY ("owner_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assigned_to_employees_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assigned_by_user_id_users_id_fk" FOREIGN KEY ("assigned_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assigned_by_employee_id_employees_id_fk" FOREIGN KEY ("assigned_by_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_report_responses" ADD CONSTRAINT "work_report_responses_report_id_work_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."work_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_report_responses" ADD CONSTRAINT "work_report_responses_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_attachment_file_id_stored_files_id_fk" FOREIGN KEY ("attachment_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_idempotency_keys_key" ON "idempotency_keys" USING btree ("key");--> statement-breakpoint
CREATE INDEX "idx_idempotency_keys_created_at" ON "idempotency_keys" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_login_throttles_expires_at" ON "login_throttles" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_sessions_token_hash" ON "sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "idx_sessions_user_id" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_sessions_expires_at" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_users_email" ON "users" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_users_employee_id" ON "users" USING btree ("employee_id") WHERE "users"."employee_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_users_invite_token_hash" ON "users" USING btree ("invite_token_hash") WHERE "users"."invite_token_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_benefit_enrollments_emp_plan" ON "benefit_enrollments" USING btree ("employee_id","plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_benefit_plans_name" ON "benefit_plans" USING btree ("name");--> statement-breakpoint
CREATE INDEX "idx_employee_documents_emp_created" ON "employee_documents" USING btree ("employee_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_emp_change_req_emp_status" ON "employee_profile_change_requests" USING btree ("employee_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_employees_code" ON "employees" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_employees_email" ON "employees" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_employees_pan" ON "employees" USING btree ("pan") WHERE "employees"."pan" IS NOT NULL AND "employees"."pan" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_employees_uan" ON "employees" USING btree ("uan") WHERE "employees"."uan" IS NOT NULL AND "employees"."uan" <> '';--> statement-breakpoint
CREATE INDEX "idx_employees_manager_status" ON "employees" USING btree ("manager_id","status");--> statement-breakpoint
CREATE INDEX "idx_employees_dept_status" ON "employees" USING btree ("dept","status");--> statement-breakpoint
CREATE INDEX "idx_employees_work_location_id" ON "employees" USING btree ("work_location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_salary_revisions_emp_date" ON "salary_revisions" USING btree ("employee_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_workforce_plans_dept" ON "workforce_plans" USING btree ("dept");--> statement-breakpoint
CREATE INDEX "idx_att_corr_hist_corr_id" ON "attendance_correction_history" USING btree ("correction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_att_corr_emp_date_pending" ON "attendance_corrections" USING btree ("employee_id","date") WHERE "attendance_corrections"."status" = 'Pending';--> statement-breakpoint
CREATE INDEX "idx_att_corr_status_created" ON "attendance_corrections" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attendances_emp_date" ON "attendances" USING btree ("employee_id","date");--> statement-breakpoint
CREATE INDEX "idx_attendances_date" ON "attendances" USING btree ("date");--> statement-breakpoint
CREATE INDEX "idx_attendances_gps_status_date" ON "attendances" USING btree ("gps_status","date");--> statement-breakpoint
CREATE INDEX "idx_attendances_gps_review_status" ON "attendances" USING btree ("gps_review_status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_holidays_date" ON "holidays" USING btree ("date");--> statement-breakpoint
CREATE INDEX "idx_leave_history_leave_id" ON "leave_history" USING btree ("leave_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_leave_year_splits_leave_year" ON "leave_year_splits" USING btree ("leave_id","year");--> statement-breakpoint
CREATE INDEX "idx_leave_year_splits_year" ON "leave_year_splits" USING btree ("year");--> statement-breakpoint
CREATE INDEX "idx_leaves_emp_from_to" ON "leaves" USING btree ("employee_id","from","to");--> statement-breakpoint
CREATE INDEX "idx_leaves_status_from" ON "leaves" USING btree ("status","from");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_work_locations_name" ON "work_locations" USING btree ("name");--> statement-breakpoint
CREATE INDEX "idx_work_locations_active_name" ON "work_locations" USING btree ("active","name");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_compliance_filings_period_kind" ON "compliance_filings" USING btree ("period","kind");--> statement-breakpoint
CREATE INDEX "idx_expenses_emp_status" ON "expenses" USING btree ("employee_id","status");--> statement-breakpoint
CREATE INDEX "idx_expenses_status_created" ON "expenses" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "idx_expenses_reserved_run" ON "expenses" USING btree ("reserved_by_run_id");--> statement-breakpoint
CREATE INDEX "idx_payroll_adjustments_status_emp" ON "payroll_adjustments" USING btree ("status","employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payroll_line_expenses_pair" ON "payroll_line_expenses" USING btree ("payroll_line_id","expense_id");--> statement-breakpoint
CREATE INDEX "idx_payroll_line_expenses_expense_id" ON "payroll_line_expenses" USING btree ("expense_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payroll_lines_run_emp" ON "payroll_lines" USING btree ("run_id","employee_id");--> statement-breakpoint
CREATE INDEX "idx_payroll_lines_emp_period" ON "payroll_lines" USING btree ("employee_id","period");--> statement-breakpoint
CREATE INDEX "idx_payroll_run_approval_hist_run_id" ON "payroll_run_approval_history" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payroll_runs_regular_period" ON "payroll_runs" USING btree ("period") WHERE "payroll_runs"."kind" = 'Regular';--> statement-breakpoint
CREATE INDEX "idx_payroll_runs_kind_created" ON "payroll_runs" USING btree ("kind","created_at");--> statement-breakpoint
CREATE INDEX "idx_payroll_runs_status_period" ON "payroll_runs" USING btree ("status","period");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_statutory_rule_sets_eff_from" ON "statutory_rule_sets" USING btree ("effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_appraisals_emp_cycle" ON "appraisals" USING btree ("employee_id","cycle");--> statement-breakpoint
CREATE INDEX "idx_cand_cooling_hist_cand_status" ON "candidate_cooling_history" USING btree ("candidate_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_candidates_req_email" ON "candidates" USING btree ("requisition_id","email");--> statement-breakpoint
CREATE INDEX "idx_candidates_cooling_until" ON "candidates" USING btree ("cooling_period_until");--> statement-breakpoint
CREATE INDEX "idx_candidates_resume_hash" ON "candidates" USING btree ("resume_hash");--> statement-breakpoint
CREATE INDEX "idx_candidates_phone10" ON "candidates" USING btree ("phone10");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_candidates_hired_emp" ON "candidates" USING btree ("hired_employee_id") WHERE "candidates"."hired_employee_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_courses_title" ON "courses" USING btree ("title");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_enrollments_emp_course" ON "enrollments" USING btree ("employee_id","course_id");--> statement-breakpoint
CREATE INDEX "idx_goals_emp_cycle" ON "goals" USING btree ("employee_id","cycle");--> statement-breakpoint
CREATE INDEX "idx_interviews_mgr_date" ON "interviews" USING btree ("assigned_manager_id","date");--> statement-breakpoint
CREATE INDEX "idx_interviews_cand_created" ON "interviews" USING btree ("candidate_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_interviews_date_status" ON "interviews" USING btree ("date","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_offer_versions_offer_n" ON "offer_versions" USING btree ("offer_id","n");--> statement-breakpoint
CREATE INDEX "idx_offers_cand_created" ON "offers" USING btree ("candidate_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_onboarding_task_hist_task_id" ON "onboarding_task_history" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_tasks_ob_order" ON "onboarding_tasks" USING btree ("onboarding_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_onboardings_employee_id" ON "onboardings" USING btree ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_requisitions_code" ON "requisitions" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_resume_draft_dup_pair" ON "resume_draft_duplicate_candidates" USING btree ("draft_id","candidate_id");--> statement-breakpoint
CREATE INDEX "idx_resume_drafts_file_hash" ON "resume_extraction_drafts" USING btree ("file_hash");--> statement-breakpoint
CREATE INDEX "idx_resume_drafts_created" ON "resume_extraction_drafts" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_resume_drafts_status_created" ON "resume_extraction_drafts" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "idx_asset_history_asset_id" ON "asset_history" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_assets_code" ON "assets" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_assets_serial_lower" ON "assets" USING btree (LOWER("serial"));--> statement-breakpoint
CREATE INDEX "idx_assets_assigned_to" ON "assets" USING btree ("assigned_to");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_case_attachments_pair" ON "case_attachments" USING btree ("case_id","file_id");--> statement-breakpoint
CREATE INDEX "idx_case_attachments_file_id" ON "case_attachments" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "idx_case_notes_case_id" ON "case_notes" USING btree ("case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_cases_code" ON "cases" USING btree ("code");--> statement-breakpoint
CREATE INDEX "idx_cases_requester_created" ON "cases" USING btree ("requester_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_exit_approval_hist_exit_id" ON "exit_approval_history" USING btree ("exit_id");--> statement-breakpoint
CREATE INDEX "idx_exit_documents_exit_id" ON "exit_documents" USING btree ("exit_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_exit_supporting_files_pair" ON "exit_supporting_files" USING btree ("exit_id","file_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_exit_task_supporting_files_pair" ON "exit_task_supporting_files" USING btree ("exit_task_id","file_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_exit_tasks_exit_key" ON "exit_tasks" USING btree ("exit_id","key");--> statement-breakpoint
CREATE INDEX "idx_exit_tasks_exit_order" ON "exit_tasks" USING btree ("exit_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_exits_code" ON "exits" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_exits_active_emp" ON "exits" USING btree ("employee_id") WHERE "exits"."status" IN ('Submitted', 'Approved');--> statement-breakpoint
CREATE INDEX "idx_exits_status_lwd" ON "exits" USING btree ("status","lwd");--> statement-breakpoint
CREATE INDEX "idx_audit_events_at" ON "audit_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "idx_audit_events_entity_id_at" ON "audit_events" USING btree ("entity","entity_id","at");--> statement-breakpoint
CREATE INDEX "idx_audit_events_action_at" ON "audit_events" USING btree ("action","at");--> statement-breakpoint
CREATE INDEX "idx_hr_policies_active_eff" ON "hr_policies" USING btree ("active","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_hr_policy_acks_policy_emp_ver" ON "hr_policy_acknowledgements" USING btree ("policy_id","employee_id","version");--> statement-breakpoint
CREATE INDEX "idx_notifications_rec_created" ON "notifications" USING btree ("recipient_employee_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_notifications_rec_read_created" ON "notifications" USING btree ("recipient_employee_id","read","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_notifications_rec_dedupe" ON "notifications" USING btree ("recipient_employee_id","dedupe_key") WHERE "notifications"."dedupe_key" IS NOT NULL AND "notifications"."dedupe_key" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_stored_files_key" ON "stored_files" USING btree ("key");--> statement-breakpoint
CREATE INDEX "idx_tasks_assigned_status_due" ON "tasks" USING btree ("assigned_to","status","due_date");--> statement-breakpoint
CREATE INDEX "idx_tasks_assigned_by_created" ON "tasks" USING btree ("assigned_by_employee_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_tasks_created" ON "tasks" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_work_report_responses_report_id" ON "work_report_responses" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "idx_work_reports_emp_created" ON "work_reports" USING btree ("employee_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_work_reports_kind_status_created" ON "work_reports" USING btree ("kind","status","created_at");--> statement-breakpoint
CREATE INDEX "idx_work_reports_status_created" ON "work_reports" USING btree ("status","created_at");