-- ============================================================================
-- BTP HRMS Reference Data Seed (PostgreSQL)
-- Source: BTPnDNG_Platform.html (HRMS SRS §3.4, §4.10, §4.15; HRMS FSD §4.1-4.2)
-- ============================================================================

-- 1. Seven Sensitivity Classes (HR-FR-039, HR-FR-040)
INSERT INTO hr_sensitivity_classes (class_code, description, requires_purpose, requires_mfa_step_up, retention_years)
VALUES
    ('PUBLIC_DIRECTORY', 'Work directory fields visible in org chart (name, designation, unit, manager)', false, false, 8),
    ('INTERNAL', 'Internal operational records (shifts, calendars, general SOPs)', false, false, 8),
    ('CONFIDENTIAL', 'Personal employment records, lifecycle history, and appraisals', false, false, 8),
    ('RESTRICTED_PAYROLL', 'Compensation structures, salaries, payslips, offers, and statutory IDs', true, true, 8),
    ('RESTRICTED_MEDICAL', 'Medical leave certificates and health records (employee + audited HR Admin only)', true, true, 8),
    ('RESTRICTED_LEGAL', 'Employee legal cases, disciplinary records, and legal notices', true, true, 8),
    ('BOARD', 'Board meeting minutes, board papers, and consolidated governance packs', false, false, 8)
ON CONFLICT (class_code) DO NOTHING;

-- 2. ABAC Access Scope Templates (hrms-fsd §4.1, §4.2)
INSERT INTO hr_access_scopes (scope_code, description, attribute_rule)
VALUES
    ('COMPANY', 'Full company scope (subject to sensitivity class rules)', '{"level": "company", "match": ["company_id"]}'::jsonb),
    ('BRANCH', 'Assigned branch only: branch_id = user.assigned_branch', '{"level": "branch", "match": ["company_id", "assigned_branch_ids"]}'::jsonb),
    ('DEPARTMENT_SUBTREE', 'Own department and descendant sub-departments', '{"level": "department", "match": ["company_id", "department_subtree_ids"]}'::jsonb),
    ('TEAM', 'Own team scope', '{"level": "team", "match": ["company_id", "team_ids"]}'::jsonb),
    ('CONSOLIDATED', 'Aggregated governance metrics only (minimum group size >= 5)', '{"level": "consolidated", "aggregation_level": "consolidated", "min_group_size": 5}'::jsonb),
    ('TECHNOLOGY', 'Technology systems, IT assets, and security audit logs only', '{"level": "company", "domain": "technology"}'::jsonb),
    ('SELF', 'Employee self-service records only', '{"level": "self", "match": ["employee_id"]}'::jsonb),
    ('CONFIG_ONLY', 'System configuration only; zero default business-data sensitivity classes', '{"level": "config", "business_data": false}'::jsonb)
ON CONFLICT (scope_code) DO NOTHING;

-- 3. Default Company & 23 v1 Designations across 7 Categories (HRMS SRS §3.4)
--    Note: Designations carry zero permissions (HR-FR-003).
INSERT INTO hr_companies (company_id, organisation_id, company_code, legal_name, payroll_currency, company_status)
VALUES (
    '00000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    'BTP',
    'BuyTrustedProperty Pvt Ltd',
    'INR',
    'ACTIVE'
)
ON CONFLICT (company_code) DO NOTHING;

INSERT INTO hr_designations (designation_id, company_id, designation_code, title, role_category, is_active)
SELECT gen_random_uuid(), c.company_id, v.code, v.title, v.cat, true
FROM hr_companies c
CROSS JOIN (VALUES
    -- Governance (2)
    ('BOARD_CHAIRPERSON', 'Board Chairperson', 'GOVERNANCE'),
    ('BOARD_MEMBER', 'Board Member', 'GOVERNANCE'),
    -- Executive (5)
    ('CEO', 'Chief Executive Officer', 'EXECUTIVE'),
    ('CTO', 'Chief Technology Officer', 'EXECUTIVE'),
    ('CFO', 'Chief Financial Officer', 'EXECUTIVE'),
    ('CMO', 'Chief Marketing Officer', 'EXECUTIVE'),
    ('COO', 'Chief Operating Officer', 'EXECUTIVE'),
    -- Corporate Administration (4)
    ('OVERALL_ADMIN', 'Overall Administrator', 'CORPORATE_ADMIN'),
    ('FINANCIAL_ADMIN', 'Financial Administrator', 'CORPORATE_ADMIN'),
    ('HR_ADMIN', 'HR Administrator', 'CORPORATE_ADMIN'),
    ('LEGAL_ADMIN', 'Legal Administrator', 'CORPORATE_ADMIN'),
    -- Department Hierarchy (4)
    ('DEPARTMENT_HEAD', 'Department Head', 'DEPARTMENT_HIERARCHY'),
    ('DEPARTMENT_MANAGER', 'Department Manager', 'DEPARTMENT_HIERARCHY'),
    ('TEAM_LEAD', 'Team Lead', 'DEPARTMENT_HIERARCHY'),
    ('EMPLOYEE', 'Employee', 'DEPARTMENT_HIERARCHY'),
    -- Branch Leadership (2)
    ('BRANCH_MANAGER', 'Branch Manager', 'BRANCH_LEADERSHIP'),
    ('BRANCH_SUPERVISOR', 'Branch Supervisor', 'BRANCH_LEADERSHIP'),
    -- Branch Functional Roles (3)
    ('ASSOCIATE_FINANCE_OFFICER', 'Associate Finance Officer', 'BRANCH_FUNCTIONAL'),
    ('ASSOCIATE_LEGAL_OFFICER', 'Associate Legal Officer', 'BRANCH_FUNCTIONAL'),
    ('SITE_INSPECTION_OFFICER', 'Site Inspection Officer', 'BRANCH_FUNCTIONAL'),
    -- Branch Workforce (3)
    ('BRANCH_DEPT_MANAGER', 'Branch Department Manager', 'BRANCH_WORKFORCE'),
    ('BRANCH_TEAM_LEAD', 'Branch Team Lead', 'BRANCH_WORKFORCE'),
    ('DEPARTMENT_EMPLOYEE', 'Department Employee', 'BRANCH_WORKFORCE')
) AS v(code, title, cat)
WHERE c.company_code = 'BTP'
ON CONFLICT (company_id, designation_code) DO NOTHING;

-- 4. CRMS 9-Persona Catalogue (HR-FR-060, HR-FR-061)
INSERT INTO hr_persona_catalogue (persona_id, system_code, persona_code, role_ids, grantable_by, scope_type)
SELECT
    v.pid::uuid,
    'CRMS',
    v.code,
    ARRAY[v.pid::uuid],
    v.grantable,
    v.scope_type
FROM (VALUES
    ('10000000-0000-0000-0000-000000000001', 'BOARD_MEMBER', ARRAY['SYSTEM_ADMIN'], 'ALL'),
    ('10000000-0000-0000-0000-000000000002', 'CEO', ARRAY['SYSTEM_ADMIN'], 'ALL'),
    ('10000000-0000-0000-0000-000000000003', 'CTO', ARRAY['SYSTEM_ADMIN', 'DEPARTMENT_ADMIN:TECHNOLOGY'], 'ALL'),
    ('10000000-0000-0000-0000-000000000004', 'COO', ARRAY['SYSTEM_ADMIN', 'DEPARTMENT_ADMIN:OPERATIONS'], 'ALL'),
    ('10000000-0000-0000-0000-000000000005', 'CMO', ARRAY['SYSTEM_ADMIN', 'DEPARTMENT_ADMIN:MARKETING'], 'ALL'),
    ('10000000-0000-0000-0000-000000000006', 'CFO', ARRAY['SYSTEM_ADMIN', 'DEPARTMENT_ADMIN:FINANCE'], 'ALL'),
    ('10000000-0000-0000-0000-000000000007', 'SYSTEM_ADMIN', ARRAY['SYSTEM_ADMIN'], 'ALL'),
    ('10000000-0000-0000-0000-000000000008', 'DISTRICT_MANAGER', ARRAY['SYSTEM_ADMIN', 'DEPARTMENT_ADMIN:OPERATIONS'], 'DISTRICT'),
    ('10000000-0000-0000-0000-000000000009', 'DISTRICT_STAFF', ARRAY['SYSTEM_ADMIN', 'DEPARTMENT_ADMIN:OPERATIONS'], 'OWN')
) AS v(pid, code, grantable, scope_type)
WHERE NOT EXISTS (
    SELECT 1 FROM hr_persona_catalogue p
    WHERE p.system_code = 'CRMS' AND p.persona_code = v.code
);
