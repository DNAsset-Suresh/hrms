-- ============================================================================
-- BTP HRMS Database Schema (PostgreSQL 16 + PostGIS)
-- Source: Artifacts/BTPnDNG_Platform.html (BTP HRMS DB Specification v1.3)
-- Modules: H1..H12 (78 Domain Tables) + Transactional Outbox/Inbox (2 Tables)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'postgis') THEN
        CREATE EXTENSION IF NOT EXISTS postgis;
    ELSE
        RAISE NOTICE 'PostGIS extension not installed on this PostgreSQL server; hr_worker_locations.base_location will use native POINT fallback.';
    END IF;
END
$$;

-- Module H10 – Access governance and AI: hr_sensitivity_classes
-- Purpose: Record sensitivity classes.
CREATE TABLE IF NOT EXISTS hr_sensitivity_classes (
    class_code VARCHAR(30) NOT NULL,
    description TEXT NOT NULL,
    requires_purpose BOOLEAN NOT NULL,
    requires_mfa_step_up BOOLEAN NOT NULL,
    retention_years SMALLINT,
    CONSTRAINT pk_hr_sensitivity_classes PRIMARY KEY (class_code)
);

-- Module H10 – Access governance and AI: hr_access_scopes
-- Purpose: Scope templates used in mappings.
CREATE TABLE IF NOT EXISTS hr_access_scopes (
    scope_code VARCHAR(30) NOT NULL,
    description TEXT NOT NULL,
    attribute_rule JSONB NOT NULL,
    CONSTRAINT pk_hr_access_scopes PRIMARY KEY (scope_code)
);

-- Module H1 – Organisation structure: hr_companies
-- Purpose: Legal employing companies.
CREATE TABLE IF NOT EXISTS hr_companies (
    company_id UUID DEFAULT gen_random_uuid() NOT NULL,
    organisation_id UUID NOT NULL UNIQUE,
    company_code VARCHAR(20) NOT NULL UNIQUE,
    legal_name VARCHAR(200) NOT NULL,
    payroll_currency CHAR(3) NOT NULL,
    company_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_companies PRIMARY KEY (company_id)
);

-- Module H1 – Organisation structure: hr_grades
-- Purpose: Grades and pay bands.
CREATE TABLE IF NOT EXISTS hr_grades (
    grade_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    grade_code VARCHAR(20) NOT NULL,
    band_min NUMERIC(18,2),
    band_max NUMERIC(18,2),
    currency_code CHAR(3) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_grades PRIMARY KEY (grade_id),
    CONSTRAINT ck_hr_grades_band CHECK (band_min IS NULL OR band_max IS NULL OR band_max >= band_min)
);

-- Module H1 – Organisation structure: hr_designations
-- Purpose: Job titles (organisational designation, not access).
CREATE TABLE IF NOT EXISTS hr_designations (
    designation_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    designation_code VARCHAR(40) NOT NULL,
    title VARCHAR(120) NOT NULL,
    title_ta VARCHAR(120),
    role_category VARCHAR(30) NOT NULL,
    default_grade_id UUID REFERENCES hr_grades(grade_id),
    is_active BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_designations PRIMARY KEY (designation_id)
);

-- Module H1 – Organisation structure: hr_branches
-- Purpose: Head Office and branch offices.
CREATE TABLE IF NOT EXISTS hr_branches (
    branch_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    office_id UUID NOT NULL UNIQUE,
    branch_code VARCHAR(20) NOT NULL UNIQUE,
    branch_name VARCHAR(160) NOT NULL,
    is_head_office BOOLEAN NOT NULL,
    reporting_pattern VARCHAR(20) NOT NULL,
    holiday_calendar_id UUID,
    branch_manager_position_id UUID,
    opened_on DATE,
    closed_on DATE,
    branch_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_branches PRIMARY KEY (branch_id)
);

-- Module H1 – Organisation structure: hr_departments
-- Purpose: Reusable department tree.
CREATE TABLE IF NOT EXISTS hr_departments (
    department_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    branch_id UUID NOT NULL REFERENCES hr_branches(branch_id),
    parent_department_id UUID REFERENCES hr_departments(department_id),
    department_code VARCHAR(30) NOT NULL,
    department_name VARCHAR(160) NOT NULL,
    head_position_id UUID,
    valid_from DATE NOT NULL,
    valid_until DATE,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_departments PRIMARY KEY (department_id)
);

-- Module H1 – Organisation structure: hr_teams
-- Purpose: Teams within departments.
CREATE TABLE IF NOT EXISTS hr_teams (
    team_id UUID DEFAULT gen_random_uuid() NOT NULL,
    department_id UUID NOT NULL REFERENCES hr_departments(department_id),
    team_name VARCHAR(120) NOT NULL,
    lead_position_id UUID,
    is_active BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_teams PRIMARY KEY (team_id)
);

-- Module H1 – Organisation structure: hr_positions
-- Purpose: Budgeted seats.
CREATE TABLE IF NOT EXISTS hr_positions (
    position_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    position_code VARCHAR(30) NOT NULL UNIQUE,
    designation_id UUID NOT NULL REFERENCES hr_designations(designation_id),
    branch_id UUID NOT NULL REFERENCES hr_branches(branch_id),
    department_id UUID REFERENCES hr_departments(department_id),
    team_id UUID REFERENCES hr_teams(team_id),
    grade_id UUID REFERENCES hr_grades(grade_id),
    reports_to_position_id UUID REFERENCES hr_positions(position_id),
    position_status VARCHAR(20) NOT NULL,
    valid_from DATE NOT NULL,
    valid_until DATE,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_positions PRIMARY KEY (position_id)
);

-- Module H2 – Employees: hr_employees
-- Purpose: Employee master.
CREATE TABLE IF NOT EXISTS hr_employees (
    employee_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    employee_number VARCHAR(30) NOT NULL,
    user_id UUID,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100),
    preferred_name VARCHAR(100),
    date_of_birth_encrypted BYTEA,
    gender VARCHAR(20),
    work_email VARCHAR(254),
    employment_type VARCHAR(20) NOT NULL,
    joining_date DATE NOT NULL,
    probation_end_date DATE,
    confirmation_date DATE,
    employee_status VARCHAR(20) NOT NULL,
    separation_date DATE,
    sensitivity_class VARCHAR(30) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_employees PRIMARY KEY (employee_id)
);

-- Module H1 – Organisation structure: hr_reporting_lines
-- Purpose: Solid and dotted reporting lines.
CREATE TABLE IF NOT EXISTS hr_reporting_lines (
    reporting_line_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    manager_employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    line_type VARCHAR(10) NOT NULL,
    purpose_code VARCHAR(30),
    valid_from DATE NOT NULL,
    valid_until DATE,
    lifecycle_event_id UUID,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_reporting_lines PRIMARY KEY (reporting_line_id),
    CONSTRAINT ck_hr_reporting_lines_not_self CHECK (employee_id <> manager_employee_id),
    CONSTRAINT ck_hr_reporting_lines_type CHECK (line_type IN ('SOLID', 'DOTTED')),
    CONSTRAINT ck_hr_reporting_lines_dotted_purpose CHECK (line_type <> 'DOTTED' OR purpose_code IS NOT NULL)
);

-- Module H1 – Organisation structure: hr_board_members
-- Purpose: Board composition.
CREATE TABLE IF NOT EXISTS hr_board_members (
    board_member_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    user_id UUID NOT NULL,
    employee_id UUID REFERENCES hr_employees(employee_id),
    board_role VARCHAR(20) NOT NULL,
    committees JSONB,
    term_start DATE NOT NULL,
    term_end DATE,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_board_members PRIMARY KEY (board_member_id)
);

-- Module H1 – Organisation structure: hr_board_meetings
-- Purpose: Board meetings.
CREATE TABLE IF NOT EXISTS hr_board_meetings (
    board_meeting_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    meeting_date DATE NOT NULL,
    meeting_type VARCHAR(20) NOT NULL,
    minutes_document_id UUID,
    meeting_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_board_meetings PRIMARY KEY (board_meeting_id)
);

-- Module H1 – Organisation structure: hr_board_documents
-- Purpose: Board papers and approved reports.
CREATE TABLE IF NOT EXISTS hr_board_documents (
    board_document_id UUID DEFAULT gen_random_uuid() NOT NULL,
    board_meeting_id UUID REFERENCES hr_board_meetings(board_meeting_id),
    document_id UUID NOT NULL,
    title VARCHAR(200) NOT NULL,
    sensitivity_class VARCHAR(30) NOT NULL,
    published_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_board_documents PRIMARY KEY (board_document_id)
);

-- Module H2 – Employees: hr_employee_assignments
-- Purpose: Effective-dated placement (supersedes consolidated user_office_assignments for staff).
CREATE TABLE IF NOT EXISTS hr_employee_assignments (
    assignment_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    branch_id UUID NOT NULL REFERENCES hr_branches(branch_id),
    department_id UUID REFERENCES hr_departments(department_id),
    team_id UUID REFERENCES hr_teams(team_id),
    designation_id UUID NOT NULL REFERENCES hr_designations(designation_id),
    position_id UUID REFERENCES hr_positions(position_id),
    grade_id UUID REFERENCES hr_grades(grade_id),
    is_primary BOOLEAN NOT NULL,
    valid_from DATE NOT NULL,
    valid_until DATE,
    lifecycle_event_id UUID,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_employee_assignments PRIMARY KEY (assignment_id)
);

-- Module H2 – Employees: hr_employee_contacts
-- Purpose: Emergency and personal contacts.
CREATE TABLE IF NOT EXISTS hr_employee_contacts (
    employee_contact_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    contact_type VARCHAR(20) NOT NULL,
    name VARCHAR(160),
    relationship VARCHAR(60),
    value_encrypted BYTEA NOT NULL,
    address_id UUID,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_employee_contacts PRIMARY KEY (employee_contact_id)
);

-- Module H2 – Employees: hr_employee_statutory_ids
-- Purpose: Encrypted statutory identifiers.
CREATE TABLE IF NOT EXISTS hr_employee_statutory_ids (
    statutory_id_row UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    id_type VARCHAR(20) NOT NULL,
    value_encrypted BYTEA NOT NULL,
    value_hash CHAR(64) NOT NULL,
    masked_value VARCHAR(30) NOT NULL,
    verified_at TIMESTAMPTZ,
    sensitivity_class VARCHAR(30) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_employee_statutory_ids PRIMARY KEY (statutory_id_row)
);

-- Module H2 – Employees: hr_employee_bank_accounts
-- Purpose: Tokenised salary bank details.
CREATE TABLE IF NOT EXISTS hr_employee_bank_accounts (
    bank_account_row UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    account_token VARCHAR(120) NOT NULL,
    account_last4 CHAR(4) NOT NULL,
    ifsc_code VARCHAR(11) NOT NULL,
    is_primary BOOLEAN NOT NULL,
    valid_from DATE NOT NULL,
    valid_until DATE,
    verified_by_user_id UUID,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_employee_bank_accounts PRIMARY KEY (bank_account_row)
);

-- Module H2 – Employees: hr_employee_documents
-- Purpose: HR documents with sensitivity class.
CREATE TABLE IF NOT EXISTS hr_employee_documents (
    employee_document_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    document_id UUID NOT NULL,
    document_type VARCHAR(40) NOT NULL,
    sensitivity_class VARCHAR(30) NOT NULL,
    retention_until DATE,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_employee_documents PRIMARY KEY (employee_document_id)
);

-- Module H2 – Employees: hr_employee_change_requests
-- Purpose: Self-service sensitive change requests.
CREATE TABLE IF NOT EXISTS hr_employee_change_requests (
    change_request_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    change_type VARCHAR(20) NOT NULL,
    proposed_values_encrypted BYTEA NOT NULL,
    evidence_document_id UUID,
    request_status VARCHAR(20) NOT NULL,
    decided_by_user_id UUID,
    decision_reason TEXT,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_employee_change_requests PRIMARY KEY (change_request_id)
);

-- Module H3 – Talent and onboarding: hr_requisitions
-- Purpose: Hiring requests.
CREATE TABLE IF NOT EXISTS hr_requisitions (
    requisition_id UUID DEFAULT gen_random_uuid() NOT NULL,
    requisition_reference VARCHAR(30) NOT NULL UNIQUE,
    position_id UUID REFERENCES hr_positions(position_id),
    proposed_designation_id UUID REFERENCES hr_designations(designation_id),
    branch_id UUID NOT NULL REFERENCES hr_branches(branch_id),
    department_id UUID REFERENCES hr_departments(department_id),
    headcount SMALLINT NOT NULL,
    reason VARCHAR(30) NOT NULL,
    hiring_manager_employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    requisition_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_requisitions PRIMARY KEY (requisition_id),
    CONSTRAINT ck_hr_requisitions_headcount CHECK (headcount BETWEEN 1 AND 50)
);

-- Module H3 – Talent and onboarding: hr_approvals
-- Purpose: Generic approval steps for HR workflows (typed by subject).
CREATE TABLE IF NOT EXISTS hr_approvals (
    approval_id UUID DEFAULT gen_random_uuid() NOT NULL,
    subject_type VARCHAR(30) NOT NULL,
    subject_id UUID NOT NULL,
    step_no SMALLINT NOT NULL,
    approver_role_code VARCHAR(40) NOT NULL,
    approver_user_id UUID,
    decision VARCHAR(20) NOT NULL,
    reason TEXT,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_approvals PRIMARY KEY (approval_id),
    CONSTRAINT ck_hr_approvals_sod CHECK (approver_user_id IS NULL OR created_by_user_id IS NULL OR approver_user_id <> created_by_user_id)
);

-- Module H3 – Talent and onboarding: hr_candidates
-- Purpose: Candidates.
CREATE TABLE IF NOT EXISTS hr_candidates (
    candidate_id UUID DEFAULT gen_random_uuid() NOT NULL,
    full_name VARCHAR(160) NOT NULL,
    email VARCHAR(254),
    mobile VARCHAR(30),
    resume_document_id UUID,
    source VARCHAR(30) NOT NULL,
    consent_to_retain_until DATE,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_candidates PRIMARY KEY (candidate_id)
);

-- Module H3 – Talent and onboarding: hr_applications
-- Purpose: Candidate applications to requisitions.
CREATE TABLE IF NOT EXISTS hr_applications (
    application_id UUID DEFAULT gen_random_uuid() NOT NULL,
    requisition_id UUID NOT NULL REFERENCES hr_requisitions(requisition_id),
    candidate_id UUID NOT NULL REFERENCES hr_candidates(candidate_id),
    application_stage VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_applications PRIMARY KEY (application_id)
);

-- Module H3 – Talent and onboarding: hr_interviews
-- Purpose: Interview rounds and feedback.
CREATE TABLE IF NOT EXISTS hr_interviews (
    interview_id UUID DEFAULT gen_random_uuid() NOT NULL,
    application_id UUID NOT NULL REFERENCES hr_applications(application_id),
    round_no SMALLINT NOT NULL,
    scheduled_at TIMESTAMPTZ NOT NULL,
    panel_user_ids JSONB NOT NULL,
    feedback TEXT,
    rating SMALLINT,
    recommendation VARCHAR(20),
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_interviews PRIMARY KEY (interview_id),
    CONSTRAINT ck_hr_interviews_rating CHECK (rating IS NULL OR rating BETWEEN 1 AND 5)
);

-- Module H3 – Talent and onboarding: hr_offers
-- Purpose: Offers.
CREATE TABLE IF NOT EXISTS hr_offers (
    offer_id UUID DEFAULT gen_random_uuid() NOT NULL,
    application_id UUID NOT NULL REFERENCES hr_applications(application_id),
    designation_id UUID NOT NULL REFERENCES hr_designations(designation_id),
    grade_id UUID REFERENCES hr_grades(grade_id),
    annual_ctc NUMERIC(18,2) NOT NULL,
    currency_code CHAR(3) NOT NULL,
    proposed_joining_date DATE NOT NULL,
    offer_document_id UUID,
    offer_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_offers PRIMARY KEY (offer_id)
);

-- Module H3 – Talent and onboarding: hr_checklist_templates
-- Purpose: Templates for onboarding and offboarding.
CREATE TABLE IF NOT EXISTS hr_checklist_templates (
    template_id UUID DEFAULT gen_random_uuid() NOT NULL,
    checklist_type VARCHAR(20) NOT NULL,
    designation_id UUID REFERENCES hr_designations(designation_id),
    branch_id UUID REFERENCES hr_branches(branch_id),
    items_json JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_checklist_templates PRIMARY KEY (template_id)
);

-- Module H3 – Talent and onboarding: hr_checklists
-- Purpose: Checklist instances.
CREATE TABLE IF NOT EXISTS hr_checklists (
    checklist_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    template_id UUID NOT NULL REFERENCES hr_checklist_templates(template_id),
    checklist_type VARCHAR(20) NOT NULL,
    checklist_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_checklists PRIMARY KEY (checklist_id)
);

-- Module H3 – Talent and onboarding: hr_checklist_items
-- Purpose: Checklist items.
CREATE TABLE IF NOT EXISTS hr_checklist_items (
    item_id UUID DEFAULT gen_random_uuid() NOT NULL,
    checklist_id UUID NOT NULL REFERENCES hr_checklists(checklist_id),
    item_code VARCHAR(60) NOT NULL,
    owner_user_id UUID,
    due_date DATE,
    item_status VARCHAR(20) NOT NULL,
    evidence_document_id UUID,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_checklist_items PRIMARY KEY (item_id)
);

-- Module H4 – Lifecycle and offboarding: hr_lifecycle_events
-- Purpose: Joiner, mover and leaver events.
CREATE TABLE IF NOT EXISTS hr_lifecycle_events (
    lifecycle_event_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    event_type VARCHAR(30) NOT NULL,
    effective_date DATE NOT NULL,
    from_values JSONB,
    to_values JSONB NOT NULL,
    reason TEXT,
    event_status VARCHAR(20) NOT NULL,
    applied_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_lifecycle_events PRIMARY KEY (lifecycle_event_id)
);

-- Module H4 – Lifecycle and offboarding: hr_separations
-- Purpose: Separation details.
CREATE TABLE IF NOT EXISTS hr_separations (
    separation_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    lifecycle_event_id UUID NOT NULL REFERENCES hr_lifecycle_events(lifecycle_event_id),
    separation_type VARCHAR(20) NOT NULL,
    notice_date DATE NOT NULL,
    last_working_day DATE NOT NULL,
    exit_time TIMESTAMPTZ,
    exit_interview_notes TEXT,
    fnf_status VARCHAR(20) NOT NULL,
    separation_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_separations PRIMARY KEY (separation_id)
);

-- Module H4 – Lifecycle and offboarding: hr_access_provisioning_requests
-- Purpose: Joiner/mover/leaver access requests sent to the shared platform.
CREATE TABLE IF NOT EXISTS hr_access_provisioning_requests (
    provisioning_request_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    lifecycle_event_id UUID REFERENCES hr_lifecycle_events(lifecycle_event_id),
    request_type VARCHAR(10) NOT NULL,
    roles_to_add JSONB,
    roles_to_remove JSONB,
    shared_access_request_id UUID,
    request_status VARCHAR(20) NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_access_provisioning_requests PRIMARY KEY (provisioning_request_id)
);

-- Module H5 – Time: attendance: hr_shifts
-- Purpose: Shift definitions.
CREATE TABLE IF NOT EXISTS hr_shifts (
    shift_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    shift_code VARCHAR(20) NOT NULL,
    start_time TIME NOT NULL,
    end_time TIME NOT NULL,
    grace_minutes SMALLINT NOT NULL,
    break_minutes SMALLINT NOT NULL,
    week_offs JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_shifts PRIMARY KEY (shift_id)
);

-- Module H5 – Time: attendance: hr_shift_assignments
-- Purpose: Shift assignment.
CREATE TABLE IF NOT EXISTS hr_shift_assignments (
    shift_assignment_id UUID DEFAULT gen_random_uuid() NOT NULL,
    shift_id UUID NOT NULL REFERENCES hr_shifts(shift_id),
    branch_id UUID REFERENCES hr_branches(branch_id),
    team_id UUID REFERENCES hr_teams(team_id),
    employee_id UUID REFERENCES hr_employees(employee_id),
    valid_from DATE NOT NULL,
    valid_until DATE,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_shift_assignments PRIMARY KEY (shift_assignment_id)
);

-- Module H5 – Time: attendance: hr_holiday_calendars
-- Purpose: Holiday calendars.
CREATE TABLE IF NOT EXISTS hr_holiday_calendars (
    holiday_calendar_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    calendar_name VARCHAR(120) NOT NULL,
    calendar_year SMALLINT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_holiday_calendars PRIMARY KEY (holiday_calendar_id)
);

-- Module H5 – Time: attendance: hr_holidays
-- Purpose: Holiday dates.
CREATE TABLE IF NOT EXISTS hr_holidays (
    holiday_id UUID DEFAULT gen_random_uuid() NOT NULL,
    holiday_calendar_id UUID NOT NULL REFERENCES hr_holiday_calendars(holiday_calendar_id),
    holiday_date DATE NOT NULL,
    holiday_name VARCHAR(120) NOT NULL,
    is_optional BOOLEAN NOT NULL,
    CONSTRAINT pk_hr_holidays PRIMARY KEY (holiday_id)
);

-- Module H5 – Time: attendance: hr_attendance_periods
-- Purpose: Attendance periods and locks.
CREATE TABLE IF NOT EXISTS hr_attendance_periods (
    attendance_period_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    locked_at TIMESTAMPTZ,
    locked_by_user_id UUID,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_attendance_periods PRIMARY KEY (attendance_period_id)
);

-- Module H5 – Time: attendance: hr_attendance_records
-- Purpose: Daily attendance.
CREATE TABLE IF NOT EXISTS hr_attendance_records (
    attendance_record_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    work_date DATE NOT NULL,
    check_in_at TIMESTAMPTZ,
    check_out_at TIMESTAMPTZ,
    source VARCHAR(20) NOT NULL,
    check_in_lat NUMERIC(9,6),
    check_in_lng NUMERIC(9,6),
    day_status VARCHAR(20) NOT NULL,
    attendance_period_id UUID NOT NULL REFERENCES hr_attendance_periods(attendance_period_id),
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_attendance_records PRIMARY KEY (attendance_record_id),
    CONSTRAINT ck_hr_attendance_window CHECK (check_out_at IS NULL OR check_in_at IS NULL OR (check_out_at > check_in_at AND check_out_at <= check_in_at + INTERVAL '24 hours'))
);

-- Module H5 – Time: attendance: hr_attendance_imports
-- Purpose: Device/file imports.
CREATE TABLE IF NOT EXISTS hr_attendance_imports (
    import_id UUID DEFAULT gen_random_uuid() NOT NULL,
    branch_id UUID NOT NULL REFERENCES hr_branches(branch_id),
    document_id UUID NOT NULL,
    row_count INTEGER NOT NULL,
    matched_count INTEGER NOT NULL,
    import_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_attendance_imports PRIMARY KEY (import_id)
);

-- Module H5 – Time: attendance: hr_attendance_exceptions
-- Purpose: Detected exceptions.
CREATE TABLE IF NOT EXISTS hr_attendance_exceptions (
    exception_id UUID DEFAULT gen_random_uuid() NOT NULL,
    attendance_record_id UUID NOT NULL REFERENCES hr_attendance_records(attendance_record_id),
    exception_type VARCHAR(20) NOT NULL,
    branch_id UUID NOT NULL REFERENCES hr_branches(branch_id),
    department_id UUID REFERENCES hr_departments(department_id),
    review_status VARCHAR(20) NOT NULL,
    reviewed_by_user_id UUID,
    review_note TEXT,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_attendance_exceptions PRIMARY KEY (exception_id)
);

-- Module H5 – Time: attendance: hr_attendance_regularisations
-- Purpose: Employee correction requests.
CREATE TABLE IF NOT EXISTS hr_attendance_regularisations (
    regularisation_id UUID DEFAULT gen_random_uuid() NOT NULL,
    attendance_record_id UUID NOT NULL REFERENCES hr_attendance_records(attendance_record_id),
    requested_in_at TIMESTAMPTZ,
    requested_out_at TIMESTAMPTZ,
    reason TEXT NOT NULL,
    request_status VARCHAR(20) NOT NULL,
    decided_by_user_id UUID,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_attendance_regularisations PRIMARY KEY (regularisation_id)
);

-- Module H6 – Time: leave: hr_leave_types
-- Purpose: Leave types.
CREATE TABLE IF NOT EXISTS hr_leave_types (
    leave_type_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    leave_code VARCHAR(20) NOT NULL,
    leave_name VARCHAR(120) NOT NULL,
    is_paid BOOLEAN NOT NULL,
    allows_half_day BOOLEAN NOT NULL,
    requires_document_after_days SMALLINT,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_leave_types PRIMARY KEY (leave_type_id)
);

-- Module H6 – Time: leave: hr_leave_policies
-- Purpose: Policy by scope.
CREATE TABLE IF NOT EXISTS hr_leave_policies (
    leave_policy_id UUID DEFAULT gen_random_uuid() NOT NULL,
    leave_type_id UUID NOT NULL REFERENCES hr_leave_types(leave_type_id),
    branch_id UUID REFERENCES hr_branches(branch_id),
    employment_type VARCHAR(20),
    annual_entitlement NUMERIC(6,2) NOT NULL,
    accrual_frequency VARCHAR(10) NOT NULL,
    carry_forward_cap NUMERIC(6,2),
    encashable BOOLEAN NOT NULL,
    min_notice_days SMALLINT,
    approval_chain_json JSONB NOT NULL,
    valid_from DATE NOT NULL,
    valid_until DATE,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_leave_policies PRIMARY KEY (leave_policy_id)
);

-- Module H6 – Time: leave: hr_leave_requests
-- Purpose: Leave requests.
CREATE TABLE IF NOT EXISTS hr_leave_requests (
    leave_request_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    leave_type_id UUID NOT NULL REFERENCES hr_leave_types(leave_type_id),
    from_date DATE NOT NULL,
    to_date DATE NOT NULL,
    half_day_session VARCHAR(10),
    days_requested NUMERIC(6,2) NOT NULL,
    reason TEXT,
    is_loss_of_pay BOOLEAN NOT NULL,
    request_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_leave_requests PRIMARY KEY (leave_request_id)
);

-- Module H6 – Time: leave: hr_leave_balance_ledger
-- Purpose: Append-only leave ledger.
CREATE TABLE IF NOT EXISTS hr_leave_balance_ledger (
    ledger_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    leave_type_id UUID NOT NULL REFERENCES hr_leave_types(leave_type_id),
    entry_type VARCHAR(20) NOT NULL,
    days NUMERIC(6,2) NOT NULL,
    leave_request_id UUID REFERENCES hr_leave_requests(leave_request_id),
    effective_date DATE NOT NULL,
    reason TEXT,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_leave_balance_ledger PRIMARY KEY (ledger_id)
);

-- Module H6 – Time: leave: hr_leave_approvals
-- Purpose: Recommend and approve steps (subject type LEAVE may also use hr_approvals; this table holds leave-specific detail).
CREATE TABLE IF NOT EXISTS hr_leave_approvals (
    leave_approval_id UUID DEFAULT gen_random_uuid() NOT NULL,
    leave_request_id UUID NOT NULL REFERENCES hr_leave_requests(leave_request_id),
    step_type VARCHAR(20) NOT NULL,
    actor_user_id UUID NOT NULL,
    decision VARCHAR(20) NOT NULL,
    comment TEXT,
    decided_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_hr_leave_approvals PRIMARY KEY (leave_approval_id)
);

-- Module H6 – Time: leave: hr_leave_documents
-- Purpose: Leave supporting documents.
CREATE TABLE IF NOT EXISTS hr_leave_documents (
    leave_document_id UUID DEFAULT gen_random_uuid() NOT NULL,
    leave_request_id UUID NOT NULL REFERENCES hr_leave_requests(leave_request_id),
    document_id UUID NOT NULL,
    sensitivity_class VARCHAR(30) NOT NULL,
    verified_by_user_id UUID,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_leave_documents PRIMARY KEY (leave_document_id)
);

-- Module H7 – Payroll: hr_salary_components
-- Purpose: Earnings, deductions and contributions.
CREATE TABLE IF NOT EXISTS hr_salary_components (
    component_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    component_code VARCHAR(30) NOT NULL,
    component_type VARCHAR(20) NOT NULL,
    calculation_type VARCHAR(20) NOT NULL,
    formula TEXT,
    is_taxable BOOLEAN NOT NULL,
    payslip_order SMALLINT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_salary_components PRIMARY KEY (component_id)
);

-- Module H7 – Payroll: hr_salary_structures
-- Purpose: Structure templates.
CREATE TABLE IF NOT EXISTS hr_salary_structures (
    salary_structure_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    structure_name VARCHAR(120) NOT NULL,
    valid_from DATE NOT NULL,
    valid_until DATE,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_salary_structures PRIMARY KEY (salary_structure_id)
);

-- Module H7 – Payroll: hr_salary_structure_components
-- Purpose: Components in a structure.
CREATE TABLE IF NOT EXISTS hr_salary_structure_components (
    structure_component_id UUID DEFAULT gen_random_uuid() NOT NULL,
    salary_structure_id UUID NOT NULL REFERENCES hr_salary_structures(salary_structure_id),
    component_id UUID NOT NULL REFERENCES hr_salary_components(component_id),
    override_formula TEXT,
    CONSTRAINT pk_hr_salary_structure_components PRIMARY KEY (structure_component_id)
);

-- Module H7 – Payroll: hr_employee_salaries
-- Purpose: Employee compensation (RESTRICTED_PAYROLL).
CREATE TABLE IF NOT EXISTS hr_employee_salaries (
    employee_salary_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    salary_structure_id UUID NOT NULL REFERENCES hr_salary_structures(salary_structure_id),
    annual_ctc NUMERIC(18,2) NOT NULL,
    currency_code CHAR(3) NOT NULL,
    valid_from DATE NOT NULL,
    valid_until DATE,
    approved_by_user_id UUID NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_employee_salaries PRIMARY KEY (employee_salary_id),
    CONSTRAINT ck_hr_employee_salaries_nonneg CHECK (annual_ctc >= 0)
);

-- Module H7 – Payroll: hr_statutory_rules
-- Purpose: Effective-dated statutory rule configuration.
CREATE TABLE IF NOT EXISTS hr_statutory_rules (
    statutory_rule_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    scheme_code VARCHAR(20) NOT NULL,
    state_code VARCHAR(10),
    rule_json JSONB NOT NULL,
    valid_from DATE NOT NULL,
    valid_until DATE,
    reviewed_by VARCHAR(160),
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_statutory_rules PRIMARY KEY (statutory_rule_id)
);

-- Module H7 – Payroll: hr_payroll_periods
-- Purpose: Payroll periods.
CREATE TABLE IF NOT EXISTS hr_payroll_periods (
    payroll_period_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    pay_date DATE NOT NULL,
    period_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_payroll_periods PRIMARY KEY (payroll_period_id)
);

-- Module H7 – Payroll: hr_payroll_runs
-- Purpose: Payroll runs.
CREATE TABLE IF NOT EXISTS hr_payroll_runs (
    payroll_run_id UUID DEFAULT gen_random_uuid() NOT NULL,
    payroll_period_id UUID NOT NULL REFERENCES hr_payroll_periods(payroll_period_id),
    run_type VARCHAR(20) NOT NULL,
    prepared_by_user_id UUID NOT NULL,
    submitted_at TIMESTAMPTZ,
    variance_note TEXT,
    finalised_by_user_id UUID,
    finalised_at TIMESTAMPTZ,
    gross_total NUMERIC(18,2),
    net_total NUMERIC(18,2),
    currency_code CHAR(3) NOT NULL,
    run_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_payroll_runs PRIMARY KEY (payroll_run_id),
    CONSTRAINT ck_hr_payroll_runs_sod CHECK (finalised_by_user_id IS NULL OR finalised_by_user_id <> prepared_by_user_id)
);

-- Module H7 – Payroll: hr_payroll_results
-- Purpose: Per-employee results.
CREATE TABLE IF NOT EXISTS hr_payroll_results (
    payroll_result_id UUID DEFAULT gen_random_uuid() NOT NULL,
    payroll_run_id UUID NOT NULL REFERENCES hr_payroll_runs(payroll_run_id),
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    paid_days NUMERIC(6,2) NOT NULL,
    lop_days NUMERIC(6,2) NOT NULL,
    gross_pay NUMERIC(18,2) NOT NULL,
    total_deductions NUMERIC(18,2) NOT NULL,
    net_pay NUMERIC(18,2) NOT NULL,
    currency_code CHAR(3) NOT NULL,
    CONSTRAINT pk_hr_payroll_results PRIMARY KEY (payroll_result_id)
);

-- Module H7 – Payroll: hr_payroll_result_lines
-- Purpose: Component lines.
CREATE TABLE IF NOT EXISTS hr_payroll_result_lines (
    result_line_id UUID DEFAULT gen_random_uuid() NOT NULL,
    payroll_result_id UUID NOT NULL REFERENCES hr_payroll_results(payroll_result_id),
    component_id UUID NOT NULL REFERENCES hr_salary_components(component_id),
    amount NUMERIC(18,2) NOT NULL,
    calculation_basis JSONB,
    CONSTRAINT pk_hr_payroll_result_lines PRIMARY KEY (result_line_id)
);

-- Module H7 – Payroll: hr_payslips
-- Purpose: Published payslips.
CREATE TABLE IF NOT EXISTS hr_payslips (
    payslip_id UUID DEFAULT gen_random_uuid() NOT NULL,
    payroll_result_id UUID NOT NULL UNIQUE REFERENCES hr_payroll_results(payroll_result_id),
    document_id UUID NOT NULL,
    published_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_hr_payslips PRIMARY KEY (payslip_id)
);

-- Module H7 – Payroll: hr_payroll_exports
-- Purpose: Bank files and journals for finance.
CREATE TABLE IF NOT EXISTS hr_payroll_exports (
    payroll_export_id UUID DEFAULT gen_random_uuid() NOT NULL,
    payroll_run_id UUID NOT NULL REFERENCES hr_payroll_runs(payroll_run_id),
    export_type VARCHAR(20) NOT NULL,
    document_id UUID NOT NULL,
    checksum_sha256 CHAR(64) NOT NULL,
    exported_by_user_id UUID NOT NULL,
    exported_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_hr_payroll_exports PRIMARY KEY (payroll_export_id)
);

-- Module H9 – Performance: hr_kpis
-- Purpose: KPI definitions.
CREATE TABLE IF NOT EXISTS hr_kpis (
    kpi_id UUID DEFAULT gen_random_uuid() NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    kpi_code VARCHAR(40) NOT NULL,
    kpi_name VARCHAR(160) NOT NULL,
    unit VARCHAR(20) NOT NULL,
    owner_branch_id UUID REFERENCES hr_branches(branch_id),
    owner_department_id UUID REFERENCES hr_departments(department_id),
    target_value NUMERIC(18,4) NOT NULL,
    valid_from DATE NOT NULL,
    valid_until DATE,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_kpis PRIMARY KEY (kpi_id)
);

-- Module H9 – Performance: hr_kpi_results
-- Purpose: KPI results.
CREATE TABLE IF NOT EXISTS hr_kpi_results (
    kpi_result_id UUID DEFAULT gen_random_uuid() NOT NULL,
    kpi_id UUID NOT NULL REFERENCES hr_kpis(kpi_id),
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    actual_value NUMERIC(18,4) NOT NULL,
    source VARCHAR(30) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_kpi_results PRIMARY KEY (kpi_result_id)
);

-- Module H9 – Performance: hr_sop_publications
-- Purpose: SOPs published to audiences.
CREATE TABLE IF NOT EXISTS hr_sop_publications (
    sop_publication_id UUID DEFAULT gen_random_uuid() NOT NULL,
    document_id UUID NOT NULL,
    title VARCHAR(200) NOT NULL,
    audience_json JSONB NOT NULL,
    acknowledge_by DATE,
    published_by_user_id UUID NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_sop_publications PRIMARY KEY (sop_publication_id)
);

-- Module H9 – Performance: hr_sop_acknowledgements
-- Purpose: Acknowledgements.
CREATE TABLE IF NOT EXISTS hr_sop_acknowledgements (
    acknowledgement_id UUID DEFAULT gen_random_uuid() NOT NULL,
    sop_publication_id UUID NOT NULL REFERENCES hr_sop_publications(sop_publication_id),
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    acknowledged_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_hr_sop_acknowledgements PRIMARY KEY (acknowledgement_id)
);

-- Module H9 – Performance: hr_goals
-- Purpose: Employee goals.
CREATE TABLE IF NOT EXISTS hr_goals (
    goal_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    review_cycle_code VARCHAR(20) NOT NULL,
    goal_text TEXT NOT NULL,
    weight_pct NUMERIC(5,2) NOT NULL,
    kpi_id UUID REFERENCES hr_kpis(kpi_id),
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_goals PRIMARY KEY (goal_id)
);

-- Module H9 – Performance: hr_reviews
-- Purpose: Performance reviews.
CREATE TABLE IF NOT EXISTS hr_reviews (
    review_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    review_cycle_code VARCHAR(20) NOT NULL,
    reviewer_employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    reviewer_type VARCHAR(20) NOT NULL,
    rating SMALLINT,
    comments TEXT,
    review_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_reviews PRIMARY KEY (review_id),
    CONSTRAINT ck_hr_reviews_rating CHECK (rating IS NULL OR rating BETWEEN 1 AND 5)
);

-- Module H10 – Access governance and AI: hr_role_mappings
-- Purpose: Designation/unit to access role mapping.
CREATE TABLE IF NOT EXISTS hr_role_mappings (
    role_mapping_id UUID DEFAULT gen_random_uuid() NOT NULL,
    designation_id UUID NOT NULL REFERENCES hr_designations(designation_id),
    unit_type VARCHAR(20) NOT NULL,
    shared_role_id UUID NOT NULL,
    scope_code VARCHAR(30) NOT NULL REFERENCES hr_access_scopes(scope_code),
    allowed_classes JSONB NOT NULL,
    denied_classes JSONB,
    version_no INTEGER NOT NULL,
    approved_by_user_id UUID NOT NULL,
    valid_from TIMESTAMPTZ NOT NULL,
    valid_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_role_mappings PRIMARY KEY (role_mapping_id)
);

-- Module H10 – Access governance and AI: hr_access_recertifications
-- Purpose: Periodic access reviews.
CREATE TABLE IF NOT EXISTS hr_access_recertifications (
    recertification_id UUID DEFAULT gen_random_uuid() NOT NULL,
    campaign_code VARCHAR(30) NOT NULL,
    subject_employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    shared_role_id UUID NOT NULL,
    reviewer_user_id UUID NOT NULL,
    decision VARCHAR(10) NOT NULL,
    decided_at TIMESTAMPTZ,
    provisioning_request_id UUID REFERENCES hr_access_provisioning_requests(provisioning_request_id),
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_access_recertifications PRIMARY KEY (recertification_id)
);

-- Module H10 – Access governance and AI: hr_policy_decisions
-- Purpose: Policy decision log (restricted classes, denials, tests, AI).
CREATE TABLE IF NOT EXISTS hr_policy_decisions (
    decision_id UUID DEFAULT gen_random_uuid() NOT NULL,
    subject_user_id UUID NOT NULL,
    action VARCHAR(80) NOT NULL,
    resource_type VARCHAR(40) NOT NULL,
    resource_id UUID,
    resource_branch_id UUID REFERENCES hr_branches(branch_id),
    sensitivity_class VARCHAR(30),
    channel VARCHAR(10) NOT NULL,
    decision VARCHAR(10) NOT NULL,
    reason_code VARCHAR(40) NOT NULL,
    purpose TEXT,
    decided_at TIMESTAMPTZ NOT NULL,
    correlation_id VARCHAR(80) NOT NULL,
    CONSTRAINT pk_hr_policy_decisions PRIMARY KEY (decision_id, decided_at)
) PARTITION BY RANGE (decided_at);

-- Monthly partitions for hr_policy_decisions (hrms-db §6)
CREATE TABLE IF NOT EXISTS hr_policy_decisions_2026_12 PARTITION OF hr_policy_decisions FOR VALUES FROM ('2026-12-01T00:00:00Z') TO ('2027-01-01T00:00:00Z');
CREATE TABLE IF NOT EXISTS hr_policy_decisions_2027_01 PARTITION OF hr_policy_decisions FOR VALUES FROM ('2027-01-01T00:00:00Z') TO ('2027-02-01T00:00:00Z');
CREATE TABLE IF NOT EXISTS hr_policy_decisions_2027_02 PARTITION OF hr_policy_decisions FOR VALUES FROM ('2027-02-01T00:00:00Z') TO ('2027-03-01T00:00:00Z');
CREATE TABLE IF NOT EXISTS hr_policy_decisions_2027_03 PARTITION OF hr_policy_decisions FOR VALUES FROM ('2027-03-01T00:00:00Z') TO ('2027-04-01T00:00:00Z');
CREATE TABLE IF NOT EXISTS hr_policy_decisions_default PARTITION OF hr_policy_decisions DEFAULT;

-- Module H10 – Access governance and AI: hr_restricted_access_log
-- Purpose: Every read of a RESTRICTED record.
CREATE TABLE IF NOT EXISTS hr_restricted_access_log (
    access_log_id UUID DEFAULT gen_random_uuid() NOT NULL,
    decision_id UUID NOT NULL,
    user_id UUID NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    record_type VARCHAR(40) NOT NULL,
    record_id UUID NOT NULL,
    purpose TEXT NOT NULL,
    accessed_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_hr_restricted_access_log PRIMARY KEY (access_log_id)
);

-- Module H10 – Access governance and AI: hr_ai_interactions
-- Purpose: HRMS AI assistant interactions.
CREATE TABLE IF NOT EXISTS hr_ai_interactions (
    interaction_id UUID DEFAULT gen_random_uuid() NOT NULL,
    user_id UUID NOT NULL,
    session_ref VARCHAR(80) NOT NULL,
    prompt_redacted TEXT NOT NULL,
    resolved_action VARCHAR(80),
    resolved_resources JSONB,
    decision VARCHAR(10) NOT NULL,
    reason_code VARCHAR(40) NOT NULL,
    decision_ids JSONB,
    response_summary TEXT,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_ai_interactions PRIMARY KEY (interaction_id)
);

-- Module H11 – Reporting: hr_reporting_projection
-- Purpose: Aggregated HR metrics.
CREATE TABLE IF NOT EXISTS hr_reporting_projection (
    projection_id UUID DEFAULT gen_random_uuid() NOT NULL,
    metric_code VARCHAR(60) NOT NULL,
    period_date DATE NOT NULL,
    company_id UUID NOT NULL REFERENCES hr_companies(company_id),
    branch_id UUID REFERENCES hr_branches(branch_id),
    department_id UUID REFERENCES hr_departments(department_id),
    designation_id UUID REFERENCES hr_designations(designation_id),
    group_size INTEGER NOT NULL,
    metric_value NUMERIC(18,4) NOT NULL,
    refreshed_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_hr_reporting_projection PRIMARY KEY (projection_id)
);

-- Module H11 – Reporting: hr_export_jobs
-- Purpose: Audited exports.
CREATE TABLE IF NOT EXISTS hr_export_jobs (
    export_job_id UUID DEFAULT gen_random_uuid() NOT NULL,
    requested_by_user_id UUID NOT NULL,
    report_code VARCHAR(60) NOT NULL,
    filters_json JSONB NOT NULL,
    purpose TEXT NOT NULL,
    is_unmasked BOOLEAN NOT NULL,
    result_document_id UUID,
    expires_at TIMESTAMPTZ,
    job_status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_export_jobs PRIMARY KEY (export_job_id)
);

-- Module H12 – District offices, franchise staff and franchises: hr_branch_districts
-- Purpose: Districts covered by a district office.
CREATE TABLE IF NOT EXISTS hr_branch_districts (
    branch_district_id UUID DEFAULT gen_random_uuid() NOT NULL,
    branch_id UUID NOT NULL REFERENCES hr_branches(branch_id),
    district_code VARCHAR(10) NOT NULL,
    is_active BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_branch_districts PRIMARY KEY (branch_district_id)
);

-- Module H12 – District offices, franchise staff and franchises: hr_worker_locations
-- Purpose: Base location of field officers.
-- Uses PostGIS GEOGRAPHY(Point) when available, falling back to native POINT on local PostgreSQL 19 without PostGIS.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
        CREATE TABLE IF NOT EXISTS hr_worker_locations (
            worker_location_id UUID DEFAULT gen_random_uuid() NOT NULL,
            employee_id UUID NOT NULL UNIQUE REFERENCES hr_employees(employee_id),
            base_location GEOGRAPHY(Point) NOT NULL,
            updated_by_user_id UUID NOT NULL,
            created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
            created_by_user_id UUID,
            updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
            CONSTRAINT pk_hr_worker_locations PRIMARY KEY (worker_location_id)
        );
    ELSE
        CREATE TABLE IF NOT EXISTS hr_worker_locations (
            worker_location_id UUID DEFAULT gen_random_uuid() NOT NULL,
            employee_id UUID NOT NULL UNIQUE REFERENCES hr_employees(employee_id),
            base_location POINT NOT NULL,
            updated_by_user_id UUID NOT NULL,
            created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
            created_by_user_id UUID,
            updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
            CONSTRAINT pk_hr_worker_locations PRIMARY KEY (worker_location_id)
        );
    END IF;
END
$$;

-- Module H12 – District offices, franchise staff and franchises: hr_franchises
-- Purpose: Franchises whose staff are managed in the HRMS.
CREATE TABLE IF NOT EXISTS hr_franchises (
    franchise_id UUID DEFAULT gen_random_uuid() NOT NULL,
    organisation_id UUID NOT NULL,
    franchise_name VARCHAR(160) NOT NULL,
    status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_franchises PRIMARY KEY (franchise_id)
);

-- Module H12 – District offices, franchise staff and franchises: franchise_agreements
-- Purpose: Moved from CRMS [To confirm].
CREATE TABLE IF NOT EXISTS franchise_agreements (
    franchise_agreement_id UUID DEFAULT gen_random_uuid() NOT NULL,
    franchise_id UUID NOT NULL REFERENCES hr_franchises(franchise_id),
    agreement_document_id UUID NOT NULL,
    valid_from DATE NOT NULL,
    valid_to DATE,
    status VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_franchise_agreements PRIMARY KEY (franchise_agreement_id)
);

-- Module H12 – District offices, franchise staff and franchises: franchise_territories
-- Purpose: Moved from CRMS [To confirm].
CREATE TABLE IF NOT EXISTS franchise_territories (
    franchise_territory_id UUID DEFAULT gen_random_uuid() NOT NULL,
    franchise_agreement_id UUID NOT NULL REFERENCES franchise_agreements(franchise_agreement_id),
    district_code VARCHAR(10) NOT NULL,
    is_exclusive BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_franchise_territories PRIMARY KEY (franchise_territory_id)
);

-- Module H12 – District offices, franchise staff and franchises: hr_persona_catalogue
-- Purpose: Personas per BTP system (CRMS in release 1).
CREATE TABLE IF NOT EXISTS hr_persona_catalogue (
    persona_id UUID DEFAULT gen_random_uuid() NOT NULL,
    system_code VARCHAR(10) NOT NULL,
    persona_code VARCHAR(30) NOT NULL,
    role_ids UUID[] NOT NULL,
    grantable_by TEXT[] NOT NULL,
    scope_type VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_persona_catalogue PRIMARY KEY (persona_id)
);

-- Module H12 – District offices, franchise staff and franchises: hr_access_grants
-- Purpose: Persona grants made in the HRMS.
CREATE TABLE IF NOT EXISTS hr_access_grants (
    grant_id UUID DEFAULT gen_random_uuid() NOT NULL,
    employee_id UUID NOT NULL REFERENCES hr_employees(employee_id),
    persona_id UUID NOT NULL REFERENCES hr_persona_catalogue(persona_id),
    scope_office_id UUID REFERENCES hr_branches(branch_id),
    granted_by_user_id UUID NOT NULL,
    reason TEXT NOT NULL,
    valid_from TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    created_by_user_id UUID,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    CONSTRAINT pk_hr_access_grants PRIMARY KEY (grant_id)
);

-- ============================================================================
-- Transactional Outbox & Idempotent Inbox (Integration Backbone: Flows #5,#10,#19-25)
-- ============================================================================
CREATE TABLE IF NOT EXISTS hr_outbox_events (
    outbox_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    aggregate_type VARCHAR(60) NOT NULL,
    aggregate_id UUID NOT NULL,
    event_type VARCHAR(80) NOT NULL,
    event_version SMALLINT NOT NULL DEFAULT 1,
    correlation_id VARCHAR(80) NOT NULL,
    payload JSONB NOT NULL,
    publish_status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    retry_count SMALLINT NOT NULL DEFAULT 0,
    published_at TIMESTAMPTZ NULL,
    last_error TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hr_inbox_events (
    message_id VARCHAR(120) PRIMARY KEY,
    event_type VARCHAR(80) NOT NULL,
    source_system VARCHAR(30) NOT NULL,
    correlation_id VARCHAR(80) NOT NULL,
    payload JSONB NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- Deferred Cross-Module / Circular Foreign Keys
-- ============================================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_hr_branches_holiday_calendar_id') THEN
        ALTER TABLE hr_branches ADD CONSTRAINT fk_hr_branches_holiday_calendar_id FOREIGN KEY (holiday_calendar_id) REFERENCES hr_holiday_calendars(holiday_calendar_id) DEFERRABLE INITIALLY DEFERRED;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_hr_branches_branch_manager_position_id') THEN
        ALTER TABLE hr_branches ADD CONSTRAINT fk_hr_branches_branch_manager_position_id FOREIGN KEY (branch_manager_position_id) REFERENCES hr_positions(position_id) DEFERRABLE INITIALLY DEFERRED;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_hr_departments_head_position_id') THEN
        ALTER TABLE hr_departments ADD CONSTRAINT fk_hr_departments_head_position_id FOREIGN KEY (head_position_id) REFERENCES hr_positions(position_id) DEFERRABLE INITIALLY DEFERRED;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_hr_teams_lead_position_id') THEN
        ALTER TABLE hr_teams ADD CONSTRAINT fk_hr_teams_lead_position_id FOREIGN KEY (lead_position_id) REFERENCES hr_positions(position_id) DEFERRABLE INITIALLY DEFERRED;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_hr_reporting_lines_lifecycle_event_id') THEN
        ALTER TABLE hr_reporting_lines ADD CONSTRAINT fk_hr_reporting_lines_lifecycle_event_id FOREIGN KEY (lifecycle_event_id) REFERENCES hr_lifecycle_events(lifecycle_event_id) DEFERRABLE INITIALLY DEFERRED;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_hr_employee_assignments_lifecycle_event_id') THEN
        ALTER TABLE hr_employee_assignments ADD CONSTRAINT fk_hr_employee_assignments_lifecycle_event_id FOREIGN KEY (lifecycle_event_id) REFERENCES hr_lifecycle_events(lifecycle_event_id) DEFERRABLE INITIALLY DEFERRED;
    END IF;
END
$$;

-- ============================================================================
-- Partial Unique Indexes & Suggested Indexes (hrms-db §Module Notes & §6)
-- ============================================================================
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_branches_head_office ON hr_branches (company_id) WHERE is_head_office = true;
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_departments_branch_code ON hr_departments (branch_id, department_code);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_designations_company_code ON hr_designations (company_id, designation_code);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_reporting_lines_solid_active ON hr_reporting_lines (employee_id) WHERE line_type = 'SOLID' AND valid_until IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_employees_company_empno ON hr_employees (company_id, employee_number);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_employees_company_user_active ON hr_employees (company_id, user_id) WHERE user_id IS NOT NULL AND employee_status <> 'SEPARATED';
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_employee_assignments_primary_active ON hr_employee_assignments (employee_id) WHERE is_primary = true AND valid_until IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_employee_statutory_ids_hash ON hr_employee_statutory_ids (id_type, value_hash);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_applications_req_cand ON hr_applications (requisition_id, candidate_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_attendance_records_emp_date ON hr_attendance_records (employee_id, work_date);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_employee_salaries_active ON hr_employee_salaries (employee_id) WHERE valid_until IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_payroll_runs_regular_period ON hr_payroll_runs (payroll_period_id) WHERE run_type = 'REGULAR' AND run_status <> 'CANCELLED';
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_payroll_results_run_emp ON hr_payroll_results (payroll_run_id, employee_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_sop_ack_pub_emp ON hr_sop_acknowledgements (sop_publication_id, employee_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_branch_districts_active ON hr_branch_districts (district_code) WHERE is_active = true;
CREATE UNIQUE INDEX IF NOT EXISTS uq_franchise_territories_exclusive ON franchise_territories (district_code) WHERE is_exclusive = true;

-- Suggested operational indexes (hrms-db §6)
CREATE INDEX IF NOT EXISTS ix_hr_employee_assignments_branch_dept ON hr_employee_assignments (branch_id, department_id) WHERE valid_until IS NULL;
CREATE INDEX IF NOT EXISTS ix_hr_reporting_lines_manager_active ON hr_reporting_lines (manager_employee_id) WHERE valid_until IS NULL;
CREATE INDEX IF NOT EXISTS ix_hr_attendance_records_emp_date ON hr_attendance_records (employee_id, work_date);
CREATE INDEX IF NOT EXISTS ix_hr_attendance_exceptions_branch_status ON hr_attendance_exceptions (branch_id, review_status);
CREATE INDEX IF NOT EXISTS ix_hr_leave_requests_emp_from ON hr_leave_requests (employee_id, from_date);
CREATE INDEX IF NOT EXISTS ix_hr_payroll_results_emp ON hr_payroll_results (employee_id);
CREATE INDEX IF NOT EXISTS ix_hr_policy_decisions_user_decided ON hr_policy_decisions (subject_user_id, decided_at);
CREATE INDEX IF NOT EXISTS ix_hr_restricted_access_log_decision ON hr_restricted_access_log (decision_id);
CREATE INDEX IF NOT EXISTS ix_hr_worker_locations_gist ON hr_worker_locations USING GIST (base_location);
CREATE INDEX IF NOT EXISTS ix_hr_outbox_events_pending ON hr_outbox_events (publish_status, created_at) WHERE publish_status = 'PENDING';

-- ============================================================================
-- Append-Only Immutability Triggers (hrms-db §4)
-- ============================================================================
CREATE OR REPLACE FUNCTION fn_hrms_prevent_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Table % is append-only; % operations are prohibited.', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_hr_leave_balance_ledger_immutable ON hr_leave_balance_ledger;
CREATE TRIGGER trg_hr_leave_balance_ledger_immutable
    BEFORE UPDATE OR DELETE ON hr_leave_balance_ledger
    FOR EACH ROW EXECUTE FUNCTION fn_hrms_prevent_mutation();

DROP TRIGGER IF EXISTS trg_hr_restricted_access_log_immutable ON hr_restricted_access_log;
CREATE TRIGGER trg_hr_restricted_access_log_immutable
    BEFORE UPDATE OR DELETE ON hr_restricted_access_log
    FOR EACH ROW EXECUTE FUNCTION fn_hrms_prevent_mutation();

DROP TRIGGER IF EXISTS trg_hr_ai_interactions_immutable ON hr_ai_interactions;
CREATE TRIGGER trg_hr_ai_interactions_immutable
    BEFORE UPDATE OR DELETE ON hr_ai_interactions
    FOR EACH ROW EXECUTE FUNCTION fn_hrms_prevent_mutation();

DROP TRIGGER IF EXISTS trg_hr_policy_decisions_immutable ON hr_policy_decisions;
CREATE TRIGGER trg_hr_policy_decisions_immutable
    BEFORE UPDATE OR DELETE ON hr_policy_decisions
    FOR EACH ROW EXECUTE FUNCTION fn_hrms_prevent_mutation();

-- ============================================================================
-- Row-Level Security Defence-in-Depth on company_id & branch_id (hrms-db §4)
-- ============================================================================
CREATE OR REPLACE FUNCTION fn_hrms_rls_company_match(row_company_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    IF current_setting('app.bypass_rls', true) = 'true' THEN
        RETURN TRUE;
    END IF;
    IF NULLIF(current_setting('app.current_company_id', true), '') IS NULL THEN
        RETURN FALSE;
    END IF;
    RETURN row_company_id = current_setting('app.current_company_id', true)::UUID;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION fn_hrms_rls_branch_match(row_branch_id UUID)
RETURNS BOOLEAN AS $$
DECLARE
    branches TEXT;
    cid TEXT;
BEGIN
    IF current_setting('app.bypass_rls', true) = 'true' THEN
        RETURN TRUE;
    END IF;
    cid := NULLIF(current_setting('app.current_company_id', true), '');
    IF cid IS NULL THEN
        RETURN FALSE;
    END IF;
    branches := NULLIF(current_setting('app.current_branch_ids', true), '');
    IF branches IS NULL THEN
        RETURN FALSE;
    END IF;
    IF branches = '*' THEN
        RETURN EXISTS (
            SELECT 1 FROM hr_branches b
            WHERE b.branch_id = row_branch_id
              AND b.company_id = cid::UUID
        );
    END IF;
    RETURN row_branch_id = ANY(string_to_array(branches, ',')::UUID[])
       AND EXISTS (
            SELECT 1 FROM hr_branches b
            WHERE b.branch_id = row_branch_id
              AND b.company_id = cid::UUID
       );
END;
$$ LANGUAGE plpgsql STABLE;

ALTER TABLE hr_employees ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_hr_employees_company ON hr_employees;
CREATE POLICY p_hr_employees_company ON hr_employees
    USING (fn_hrms_rls_company_match(company_id));

ALTER TABLE hr_employee_assignments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_hr_employee_assignments_branch ON hr_employee_assignments;
CREATE POLICY p_hr_employee_assignments_branch ON hr_employee_assignments
    USING (fn_hrms_rls_branch_match(branch_id));

ALTER TABLE hr_attendance_exceptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_hr_attendance_exceptions_branch ON hr_attendance_exceptions;
CREATE POLICY p_hr_attendance_exceptions_branch ON hr_attendance_exceptions
    USING (fn_hrms_rls_branch_match(branch_id));

ALTER TABLE hr_payroll_periods ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_hr_payroll_periods_company ON hr_payroll_periods;
CREATE POLICY p_hr_payroll_periods_company ON hr_payroll_periods
    USING (fn_hrms_rls_company_match(company_id));

ALTER TABLE hr_reporting_projection ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_hr_reporting_projection_company ON hr_reporting_projection;
CREATE POLICY p_hr_reporting_projection_company ON hr_reporting_projection
    USING (fn_hrms_rls_company_match(company_id));

-- ============================================================================
-- HR-FR-001 Company/Branch Constraints & Lookup Indexes
-- ============================================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_hr_companies_status') THEN
        ALTER TABLE hr_companies
            ADD CONSTRAINT ck_hr_companies_status
            CHECK (company_status IN ('PLANNED', 'ACTIVE', 'INACTIVE'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_hr_branches_status') THEN
        ALTER TABLE hr_branches
            ADD CONSTRAINT ck_hr_branches_status
            CHECK (branch_status IN ('PLANNED', 'ACTIVE', 'CLOSED'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_hr_branches_pattern') THEN
        ALTER TABLE hr_branches
            ADD CONSTRAINT ck_hr_branches_pattern
            CHECK (reporting_pattern IN ('HEAD_OFFICE', 'LARGE_BRANCH', 'SMALL_BRANCH')) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_hr_branches_dates') THEN
        ALTER TABLE hr_branches
            ADD CONSTRAINT ck_hr_branches_dates
            CHECK (closed_on IS NULL OR opened_on IS NULL OR closed_on >= opened_on);
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS ix_hr_companies_status ON hr_companies (company_status, company_code);
CREATE INDEX IF NOT EXISTS ix_hr_branches_company_status ON hr_branches (company_id, branch_status, branch_code);
