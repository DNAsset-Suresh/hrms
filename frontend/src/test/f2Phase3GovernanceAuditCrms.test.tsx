import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { Audit } from '../pages/Audit';
import { CrmsAccess } from '../pages/CrmsAccess';
import { GovernancePolicy } from '../pages/GovernancePolicy';
import { setCsrf } from '../services/api';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, waitFor } from './testUtils';

const COMPANY_ID = '00000000-0000-0000-0000-000000000001';
const MAPPING_ID = '00000000-0000-0000-0000-000000000601';
const RECERT_ID = '00000000-0000-0000-0000-000000000701';
const GRANT_ID = '00000000-0000-0000-0000-000000000801';

describe('F2 Phase 3 — GovernancePolicy, Audit & CrmsAccess (HR-SCR-14/15/Audit)', () => {
  it('supports Role Mapping approval SoD handling and Recertification REVOKE workflow in GovernancePolicy', async () => {
    setCsrf('csrf-f2-p3-1');
    let recertBody: unknown = null;

    server.use(
      http.get('/api/v1/governance/sensitivity-classes', () =>
        HttpResponse.json([
          { class_code: 'RESTRICTED_PAYROLL', requires_purpose: true, requires_mfa_step_up: true },
        ]),
      ),
      http.get('/api/v1/governance/roles', () =>
        HttpResponse.json([
          {
            role_code: 'HR_ADMIN',
            scope: 'COMPANY',
            permissions: ['employee.view'],
            allowed_classes: ['INTERNAL', 'CONFIDENTIAL'],
            denied_classes: ['RESTRICTED_PAYROLL'],
          },
        ]),
      ),
      http.get('/api/v1/governance/role-mappings', () =>
        HttpResponse.json([
          {
            role_mapping_id: MAPPING_ID,
            designation_id: '00000000-0000-0000-0000-000000000501',
            designation_code: 'BR_MGR',
            unit_type: 'BRANCH',
            shared_role_id: '00000000-0000-0000-0000-000000000511',
            scope_code: 'BRANCH',
            allowed_classes: ['INTERNAL', 'CONFIDENTIAL'],
            denied_classes: [],
            version_no: 1,
            role_code: 'BRANCH_MANAGER',
            mapping_status: 'PENDING',
            proposed_by_user_id: '00000000-0000-0000-0000-000000000101',
            approved_by_user_id: null,
            is_approved: false,
            created_by_user_id: '00000000-0000-0000-0000-000000000101',
            valid_from: '2026-12-01T00:00:00Z',
            valid_until: null,
          },
        ]),
      ),
      http.post(`/api/v1/governance/role-mappings/${MAPPING_ID}/approve`, () =>
        HttpResponse.json(
          { error: { code: 'SOD_CONFLICT', message: 'Mapping creator cannot self-approve.' } },
          { status: 403 },
        ),
      ),
      http.get('/api/v1/governance/recertifications', () =>
        HttpResponse.json([
          {
            recertification_id: RECERT_ID,
            campaign_code: 'Q4-2026',
            subject_employee_id: '00000000-0000-0000-0000-000000000201',
            shared_role_id: '00000000-0000-0000-0000-000000000511',
            reviewer_user_id: '00000000-0000-0000-0000-000000000102',
            decision: 'PENDING',
            decided_at: null,
            provisioning_request_id: null,
            created_at: '2026-12-01T00:00:00Z',
          },
        ]),
      ),
      http.post(`/api/v1/governance/recertifications/${RECERT_ID}/decide`, async ({ request }) => {
        recertBody = await request.json();
        return HttpResponse.json({
          recertification_id: RECERT_ID,
          decision: 'REVOKE',
          decided_at: '2026-12-27T00:00:00Z',
          provisioning_request_id: '00000000-0000-0000-0000-000000000799',
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = renderWithProviders(<GovernancePolicy />);

    expect(await screen.findByText('BR_MGR')).toBeInTheDocument();
    expect(screen.getByText('Q4-2026')).toBeInTheDocument();
    await expectNoA11yViolations(container);

    // Act — attempt self-approval (triggers 403 SOD_CONFLICT alert)
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot self-approve/i);

    // Act — revoke recertification with mandatory reason
    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    await user.type(screen.getByLabelText('Revocation reason'), 'Role transferred to branch ops');
    await user.click(screen.getByRole('button', { name: 'Confirm revoke' }));

    await waitFor(() =>
      expect(recertBody).toEqual({
        decision: 'REVOKE',
        reason: 'Role transferred to branch ops',
      }),
    );
  });

  it('renders FastAPI PDP decision logs and restricted access logs in Audit without calling legacy /admin/audit', async () => {
    setCsrf('csrf-f2-p3-2');
    let capturedDecisionFilter = '';

    server.use(
      http.get('/api/v1/governance/policy-decisions', ({ request }) => {
        capturedDecisionFilter = new URL(request.url).searchParams.get('decision') ?? '';
        return HttpResponse.json([
          {
            decision_id: '00000000-0000-0000-0000-000000000901',
            subject_user_id: '00000000-0000-0000-0000-000000000101',
            action: 'payroll.finalize',
            resource_type: 'PAYROLL_RUN',
            resource_id: null,
            resource_branch_id: null,
            sensitivity_class: 'RESTRICTED_PAYROLL',
            channel: 'AI',
            decision: 'DENY',
            reason_code: 'HIGH_IMPACT_ACTION',
            purpose: 'Payroll check',
            decided_at: '2026-12-27T01:00:00Z',
            correlation_id: 'corr-audit-1',
          },
        ]);
      }),
      http.get('/api/v1/governance/restricted-access-logs', () =>
        HttpResponse.json([
          {
            access_log_id: '00000000-0000-0000-0000-000000000950',
            decision_id: '00000000-0000-0000-0000-000000000902',
            user_id: '00000000-0000-0000-0000-000000000101',
            employee_id: '00000000-0000-0000-0000-000000000201',
            record_type: 'STATUTORY_ID',
            record_id: '00000000-0000-0000-0000-000000000250',
            purpose: 'Annual Form 16 verification',
            accessed_at: '2026-12-27T02:00:00Z',
          },
        ]),
      ),
    );

    const user = userEvent.setup();
    const { container } = renderWithProviders(<Audit />);

    expect(await screen.findByText('HIGH_IMPACT_ACTION')).toBeInTheDocument();
    expect(screen.getByText('payroll.finalize')).toBeInTheDocument();
    await expectNoA11yViolations(container);

    // Filter decision = DENY
    await user.selectOptions(screen.getByLabelText('Filter verdict'), 'DENY');
    await waitFor(() => expect(capturedDecisionFilter).toBe('DENY'));

    // Switch to Restricted Access Logs tab
    await user.click(screen.getByRole('tab', { name: 'Restricted Access Logs' }));
    expect(await screen.findByText('Annual Form 16 verification')).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it('lists CRMS persona grants and revokes active grants cleanly in CrmsAccess', async () => {
    setCsrf('csrf-f2-p3-3');
    let revokePayload: unknown = null;

    server.use(
      http.get('/api/v1/crms-access/personas', () =>
        HttpResponse.json([
          {
            persona_id: '00000000-0000-0000-0000-000000000810',
            system_code: 'CRMS',
            persona_code: 'LOAN_OFFICER',
            role_ids: [],
            grantable_by: ['HR_ADMIN'],
            scope_type: 'DISTRICT',
          },
        ]),
      ),
      http.get('/api/v1/crms-access/grants', () =>
        HttpResponse.json([
          {
            grant_id: GRANT_ID,
            employee_id: '00000000-0000-0000-0000-000000000201',
            board_member_id: null,
            persona_id: '00000000-0000-0000-0000-000000000810',
            scope_office_id: null,
            granted_by_user_id: '00000000-0000-0000-0000-000000000101',
            reason: 'District coverage',
            valid_from: '2026-12-01T00:00:00Z',
            revoked_at: null,
          },
        ]),
      ),
      http.post(`/api/v1/crms-access/grants/${GRANT_ID}/revoke`, async ({ request }) => {
        revokePayload = await request.json();
        return HttpResponse.json({
          grant_id: GRANT_ID,
          employee_id: '00000000-0000-0000-0000-000000000201',
          board_member_id: null,
          persona_id: '00000000-0000-0000-0000-000000000810',
          scope_office_id: null,
          granted_by_user_id: '00000000-0000-0000-0000-000000000101',
          reason: 'Relieved from district duty',
          valid_from: '2026-12-01T00:00:00Z',
          revoked_at: '2026-12-27T04:00:00Z',
        });
      }),
      http.get('/api/v1/franchises', () =>
        HttpResponse.json([
          {
            franchise_id: '00000000-0000-0000-0000-000000000990',
            organisation_id: COMPANY_ID,
            franchise_name: 'Delta District Partner',
            status: 'ACTIVE',
            agreements: [],
            territories: [{ franchise_territory_id: 't1', franchise_agreement_id: 'a1', district_code: 'TN-MDU', is_exclusive: true }],
          },
        ]),
      ),
    );

    const user = userEvent.setup();
    const { container } = renderWithProviders(<CrmsAccess />);

    expect(await screen.findByText('LOAN_OFFICER')).toBeInTheDocument();
    expect(screen.getByText('District coverage')).toBeInTheDocument();
    await expectNoA11yViolations(container);

    // Act — revoke active CRMS grant
    await user.click(screen.getByRole('button', { name: 'Revoke grant' }));
    await user.type(screen.getByLabelText('Revocation reason'), 'Relieved from district duty');
    await user.click(screen.getByRole('button', { name: 'Confirm revoke' }));

    await waitFor(() => expect(revokePayload).toEqual({ reason: 'Relieved from district duty' }));

    // Act — switch to Franchises tab
    await user.click(screen.getByRole('tab', { name: /franchises/i }));
    expect(await screen.findByText('Delta District Partner')).toBeInTheDocument();
  });
});
