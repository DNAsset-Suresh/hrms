-- ============================================================================
-- Optional Development Tenant Dataset for HR R1 Foundation (Local / Dev Only)
-- Source: BTP HRMS Spec v1.3 (H1, H2, H3, H5, H6, H10)
-- Note: Executed safely under RLS as non-superuser hrms_app inside transaction.
-- ============================================================================

BEGIN;

SELECT
    set_config('app.bypass_rls', 'false', true),
    set_config('app.current_company_id', '00000000-0000-0000-0000-000000000001', true),
    set_config('app.current_branch_ids', '*', true);

-- 1. Branches (1 Head Office + 1 Lean District Branch)
INSERT INTO hr_branches (
    branch_id, company_id, office_id, branch_code, branch_name,
    is_head_office, reporting_pattern, opened_on, branch_status
)
VALUES
    ('10000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000001',
     '20000000-0000-0000-0000-000000000101', 'HO', 'Chennai Head Office', true, 'HEAD_OFFICE', '2026-01-01', 'ACTIVE'),
    ('10000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000001',
     '20000000-0000-0000-0000-000000000102', 'CBE', 'Coimbatore District Office', false, 'SMALL_BRANCH', '2026-04-01', 'ACTIVE')
ON CONFLICT (branch_code) DO UPDATE SET reporting_pattern = EXCLUDED.reporting_pattern;

-- 2. Departments & Teams
INSERT INTO hr_departments (
    department_id, company_id, branch_id, department_code, department_name, valid_from
)
VALUES
    ('10000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000001',
     '10000000-0000-0000-0000-000000000101', 'HR', 'Human Resources', '2026-01-01'),
    ('10000000-0000-0000-0000-000000000202', '00000000-0000-0000-0000-000000000001',
     '10000000-0000-0000-0000-000000000101', 'FIN', 'Finance & Accounts', '2026-01-01'),
    ('10000000-0000-0000-0000-000000000203', '00000000-0000-0000-0000-000000000001',
     '10000000-0000-0000-0000-000000000102', 'OPS', 'District Operations', '2026-04-01')
ON CONFLICT (branch_id, department_code) DO NOTHING;

INSERT INTO hr_teams (team_id, department_id, team_name, is_active)
VALUES
    ('10000000-0000-0000-0000-000000000301', '10000000-0000-0000-0000-000000000203', 'Coimbatore Field Force', true)
ON CONFLICT (team_id) DO NOTHING;

-- 3. Positions (linked to seeded company designations)
INSERT INTO hr_positions (
    position_id, company_id, position_code, designation_id, branch_id, department_id, position_status, valid_from
)
SELECT
    v.pos_id::uuid,
    '00000000-0000-0000-0000-000000000001'::uuid,
    v.pos_code,
    d.designation_id,
    v.branch_id::uuid,
    v.dept_id::uuid,
    'FILLED',
    '2026-04-01'::date
FROM (VALUES
    ('10000000-0000-0000-0000-000000000401', 'POS-HO-HR-01', 'HR_ADMIN', '10000000-0000-0000-0000-000000000101', '10000000-0000-0000-0000-000000000201'),
    ('10000000-0000-0000-0000-000000000402', 'POS-CBE-BM-01', 'BRANCH_MANAGER', '10000000-0000-0000-0000-000000000102', '10000000-0000-0000-0000-000000000203'),
    ('10000000-0000-0000-0000-000000000403', 'POS-CBE-AFO-01', 'ASSOCIATE_FINANCE_OFFICER', '10000000-0000-0000-0000-000000000102', '10000000-0000-0000-0000-000000000203'),
    ('10000000-0000-0000-0000-000000000404', 'POS-CBE-EMP-01', 'DEPARTMENT_EMPLOYEE', '10000000-0000-0000-0000-000000000102', '10000000-0000-0000-0000-000000000203'),
    ('10000000-0000-0000-0000-000000000405', 'POS-CBE-FO-01', 'SITE_INSPECTION_OFFICER', '10000000-0000-0000-0000-000000000102', '10000000-0000-0000-0000-000000000203')
) AS v(pos_id, pos_code, desig_code, branch_id, dept_id)
JOIN hr_designations d
  ON d.company_id = '00000000-0000-0000-0000-000000000001'::uuid
 AND d.designation_code = v.desig_code
ON CONFLICT (position_code) DO NOTHING;

-- 4. Sample Dev Employees + Primary Assignments
INSERT INTO hr_employees (
    employee_id, company_id, employee_number, user_id, first_name, last_name,
    work_email, employment_type, joining_date, employee_status, sensitivity_class
)
VALUES
    ('10000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-000000000001',
     'BTP-0001', '30000000-0000-0000-0000-000000000501', 'Hema', 'Raj',
     'hema.raj@btp.local', 'PERMANENT', '2026-01-05', 'ACTIVE', 'CONFIDENTIAL'),
    ('10000000-0000-0000-0000-000000000502', '00000000-0000-0000-0000-000000000001',
     'BTP-0002', '30000000-0000-0000-0000-000000000502', 'Latha', 'Murugan',
     'latha.murugan@btp.local', 'PERMANENT', '2026-04-02', 'ACTIVE', 'CONFIDENTIAL'),
    ('10000000-0000-0000-0000-000000000503', '00000000-0000-0000-0000-000000000001',
     'BTP-0003', '30000000-0000-0000-0000-000000000503', 'Anbu', 'Selvan',
     'anbu.selvan@btp.local', 'PERMANENT', '2026-04-03', 'ACTIVE', 'CONFIDENTIAL'),
    ('10000000-0000-0000-0000-000000000504', '00000000-0000-0000-0000-000000000001',
     'BTP-0004', '30000000-0000-0000-0000-000000000504', 'Kumar', 'Selvam',
     'kumar.selvam@btp.local', 'PERMANENT', '2026-04-10', 'ACTIVE', 'CONFIDENTIAL'),
    ('10000000-0000-0000-0000-000000000505', '00000000-0000-0000-0000-000000000001',
     'BTP-0005', '30000000-0000-0000-0000-000000000505', 'Karthik', 'Vel',
     'karthik.vel@btp.local', 'PERMANENT', '2026-04-15', 'ACTIVE', 'CONFIDENTIAL')
ON CONFLICT (company_id, employee_number) DO NOTHING;

INSERT INTO hr_employee_assignments (
    assignment_id, employee_id, branch_id, department_id, team_id,
    designation_id, position_id, is_primary, valid_from
)
SELECT
    v.assign_id::uuid,
    v.emp_id::uuid,
    v.branch_id::uuid,
    v.dept_id::uuid,
    v.team_id::uuid,
    d.designation_id,
    v.pos_id::uuid,
    true,
    '2026-04-01'::date
FROM (VALUES
    ('10000000-0000-0000-0000-000000000601', '10000000-0000-0000-0000-000000000501', '10000000-0000-0000-0000-000000000101', '10000000-0000-0000-0000-000000000201', NULL, 'HR_ADMIN', '10000000-0000-0000-0000-000000000401'),
    ('10000000-0000-0000-0000-000000000602', '10000000-0000-0000-0000-000000000502', '10000000-0000-0000-0000-000000000102', '10000000-0000-0000-0000-000000000203', NULL, 'BRANCH_MANAGER', '10000000-0000-0000-0000-000000000402'),
    ('10000000-0000-0000-0000-000000000603', '10000000-0000-0000-0000-000000000503', '10000000-0000-0000-0000-000000000102', '10000000-0000-0000-0000-000000000203', NULL, 'ASSOCIATE_FINANCE_OFFICER', '10000000-0000-0000-0000-000000000403'),
    ('10000000-0000-0000-0000-000000000604', '10000000-0000-0000-0000-000000000504', '10000000-0000-0000-0000-000000000102', '10000000-0000-0000-0000-000000000203', '10000000-0000-0000-0000-000000000301', 'DEPARTMENT_EMPLOYEE', '10000000-0000-0000-0000-000000000404'),
    ('10000000-0000-0000-0000-000000000605', '10000000-0000-0000-0000-000000000505', '10000000-0000-0000-0000-000000000102', '10000000-0000-0000-0000-000000000203', '10000000-0000-0000-0000-000000000301', 'SITE_INSPECTION_OFFICER', '10000000-0000-0000-0000-000000000405')
) AS v(assign_id, emp_id, branch_id, dept_id, team_id, desig_code, pos_id)
JOIN hr_designations d
  ON d.company_id = '00000000-0000-0000-0000-000000000001'::uuid
 AND d.designation_code = v.desig_code
WHERE NOT EXISTS (
    SELECT 1 FROM hr_employee_assignments a
    WHERE a.employee_id = v.emp_id::uuid AND a.is_primary = true AND a.valid_until IS NULL
);

-- 5. Initial Approved Role Mappings (HR-FR-045 baseline)
INSERT INTO hr_role_mappings (
    role_mapping_id, designation_id, unit_type, shared_role_id, role_code, scope_code,
    allowed_classes, denied_classes, version_no, mapping_status, proposed_by_user_id,
    approved_by_user_id, valid_from
)
SELECT
    v.map_id::uuid,
    d.designation_id,
    v.unit_type,
    v.role_id::uuid,
    v.desig_code,
    v.scope_code,
    v.allowed::jsonb,
    v.denied::jsonb,
    1,
    'APPROVED',
    '00000000-0000-0000-0000-000000000000'::uuid,
    '30000000-0000-0000-0000-000000000501'::uuid,
    '2026-04-01'::date
FROM (VALUES
    ('10000000-0000-0000-0000-000000000701', 'HR_ADMIN', 'HEAD_OFFICE', 'b43aae71-900a-5dd6-bc89-0cbd3641bea4', 'COMPANY', '["PUBLIC_DIRECTORY","INTERNAL","CONFIDENTIAL","RESTRICTED_MEDICAL"]', '["RESTRICTED_PAYROLL"]'),
    ('10000000-0000-0000-0000-000000000702', 'BRANCH_MANAGER', 'BRANCH', '92149ddf-ee9d-55c8-bb00-3fb041a1ca5d', 'BRANCH', '["PUBLIC_DIRECTORY","INTERNAL","CONFIDENTIAL"]', '["RESTRICTED_PAYROLL","RESTRICTED_MEDICAL"]'),
    ('10000000-0000-0000-0000-000000000703', 'ASSOCIATE_FINANCE_OFFICER', 'BRANCH', '822aea55-78fa-5e19-bf98-006a63420615', 'BRANCH', '["PUBLIC_DIRECTORY","INTERNAL"]', '["RESTRICTED_PAYROLL","RESTRICTED_MEDICAL"]'),
    ('10000000-0000-0000-0000-000000000704', 'DEPARTMENT_EMPLOYEE', 'BRANCH', 'bf9ee6ec-7b16-54b5-9cd3-8b749f6ae88c', 'SELF', '["PUBLIC_DIRECTORY","INTERNAL","CONFIDENTIAL","RESTRICTED_MEDICAL","RESTRICTED_PAYROLL"]', '[]'),
    ('10000000-0000-0000-0000-000000000705', 'SITE_INSPECTION_OFFICER', 'BRANCH', '4b3eb92a-ffd9-5237-8c43-b3da3f21b42e', 'SELF', '["PUBLIC_DIRECTORY","INTERNAL","CONFIDENTIAL"]', '["RESTRICTED_PAYROLL","RESTRICTED_MEDICAL"]'),
    ('10000000-0000-0000-0000-000000000706', 'OVERALL_ADMIN', 'HEAD_OFFICE', '08b0e578-311b-508a-85bd-3f6d59aef17d', 'CONFIG_ONLY', '["PUBLIC_DIRECTORY","INTERNAL"]', '["CONFIDENTIAL","RESTRICTED_PAYROLL","RESTRICTED_MEDICAL","RESTRICTED_LEGAL"]'),
    ('10000000-0000-0000-0000-000000000707', 'CFO', 'HEAD_OFFICE', 'b3f1724b-d96d-5c2a-ada0-9a46cabe4543', 'COMPANY', '["PUBLIC_DIRECTORY","INTERNAL","CONFIDENTIAL","RESTRICTED_PAYROLL"]', '["RESTRICTED_MEDICAL"]'),
    ('10000000-0000-0000-0000-000000000708', 'CTO', 'HEAD_OFFICE', 'ec395964-85d3-55dc-af64-7e3c70adb97f', 'TECHNOLOGY', '["PUBLIC_DIRECTORY","INTERNAL"]', '["RESTRICTED_PAYROLL","RESTRICTED_MEDICAL"]'),
    ('10000000-0000-0000-0000-000000000709', 'COO', 'HEAD_OFFICE', '7c4dfd61-46a2-5067-9de4-58683346c7d0', 'COMPANY', '["PUBLIC_DIRECTORY","INTERNAL","CONFIDENTIAL"]', '["RESTRICTED_PAYROLL","RESTRICTED_MEDICAL"]'),
    ('10000000-0000-0000-0000-000000000710', 'BOARD_MEMBER', 'ANY', 'a2d8423c-f04f-5586-8212-a7bb8a3a4dc0', 'CONSOLIDATED', '["PUBLIC_DIRECTORY","BOARD"]', '["RESTRICTED_PAYROLL","RESTRICTED_MEDICAL"]')
) AS v(map_id, desig_code, unit_type, role_id, scope_code, allowed, denied)
JOIN hr_designations d
  ON d.company_id = '00000000-0000-0000-0000-000000000001'::uuid
 AND d.designation_code = v.desig_code
WHERE NOT EXISTS (
    SELECT 1 FROM hr_role_mappings m WHERE m.role_mapping_id = v.map_id::uuid
);

-- Sample mappings loaded before ADR-0027 used unit types that never applied.
UPDATE hr_role_mappings m
SET unit_type = CASE m.unit_type WHEN 'HO' THEN 'HEAD_OFFICE' ELSE 'ANY' END
WHERE m.unit_type IN ('HO', 'BOARD')
  AND m.role_mapping_id::text LIKE '10000000-0000-0000-0000-0000000007%';

-- 6. Checklist Templates (HR-FSD-012)
INSERT INTO hr_checklist_templates (template_id, checklist_type, items_json)
VALUES
    ('10000000-0000-0000-0000-000000000801', 'JOINING',
     '[{"title":"Upload PAN and Aadhaar reference","owner_role":"EMPLOYEE","requires_evidence":true},{"title":"Verify KYC documents","owner_role":"HR_ADMIN","requires_evidence":true},{"title":"Provision Entra ID & work email","owner_role":"CTO","requires_evidence":false}]'::jsonb),
    ('10000000-0000-0000-0000-000000000802', 'EXIT',
     '[{"title":"Disable shared identity and CRMS access within 1 hour","owner_role":"CTO","requires_evidence":true},{"title":"Return company assets","owner_role":"BRANCH_MANAGER","requires_evidence":true}]'::jsonb)
ON CONFLICT (template_id) DO NOTHING;

-- 7. Leave Types & Policies (HR-FSD-020, HR-FSD-021 default <=3d recommend / >3d HR Admin)
INSERT INTO hr_leave_types (
    leave_type_id, company_id, leave_code, leave_name, is_paid, allows_half_day, requires_document_after_days
)
VALUES
    ('10000000-0000-0000-0000-000000000901', '00000000-0000-0000-0000-000000000001', 'CL', 'Casual Leave', true, true, NULL),
    ('10000000-0000-0000-0000-000000000902', '00000000-0000-0000-0000-000000000001', 'SL', 'Sick Leave', true, true, 2),
    ('10000000-0000-0000-0000-000000000903', '00000000-0000-0000-0000-000000000001', 'EL', 'Earned Leave', true, false, NULL)
ON CONFLICT (leave_type_id) DO NOTHING;

INSERT INTO hr_leave_policies (
    leave_policy_id, leave_type_id, annual_entitlement, accrual_frequency,
    carry_forward_cap, encashable, min_notice_days, approval_chain_json, valid_from
)
VALUES
    ('10000000-0000-0000-0000-000000000911', '10000000-0000-0000-0000-000000000901',
     12.00, 'MONTHLY', 0.00, false, 1, '{"recommend_role":"BRANCH_MANAGER","final_role":"HR_ADMIN","max_direct_days":3}'::jsonb, '2026-04-01'),
    ('10000000-0000-0000-0000-000000000912', '10000000-0000-0000-0000-000000000902',
     12.00, 'MONTHLY', 0.00, false, 0, '{"recommend_role":"BRANCH_MANAGER","final_role":"HR_ADMIN","requires_medical_after_days":2}'::jsonb, '2026-04-01'),
    ('10000000-0000-0000-0000-000000000913', '10000000-0000-0000-0000-000000000903',
     18.00, 'MONTHLY', 30.00, true, 7, '{"recommend_role":"BRANCH_MANAGER","final_role":"HR_ADMIN","max_direct_days":3}'::jsonb, '2026-04-01')
ON CONFLICT (leave_policy_id) DO NOTHING;

COMMIT;
