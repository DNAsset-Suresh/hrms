-- Mock shared offices for local development and tests (INTEGRATION_MODE=mock only).
-- Needs Alembic 0006. Safe to run again. 101 and 102 belong to the branches in 003_dev_seed_r1.sql.
INSERT INTO mock_shared_offices (office_id, organisation_id, office_code, office_name, office_status)
VALUES
    ('20000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000001', 'CHN-HO', 'Chennai Head Office', 'ACTIVE'),
    ('20000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000001', 'CBE-01', 'Coimbatore District Office', 'ACTIVE'),
    ('20000000-0000-0000-0000-000000000103', '00000000-0000-0000-0000-000000000001', 'MDU-01', 'Madurai Office', 'ACTIVE'),
    ('20000000-0000-0000-0000-000000000104', '00000000-0000-0000-0000-000000000001', 'TRY-01', 'Tiruchirappalli Office', 'ACTIVE'),
    ('20000000-0000-0000-0000-000000000105', '00000000-0000-0000-0000-000000000001', 'SLM-01', 'Salem Office (inactive)', 'INACTIVE'),
    ('20000000-0000-0000-0000-000000000201', '50000000-0000-0000-0000-000000000002', 'ORG2-HO', 'Second Organisation Head Office', 'ACTIVE')
ON CONFLICT (office_id) DO NOTHING;
