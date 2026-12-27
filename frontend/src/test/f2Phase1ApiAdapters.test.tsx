import { describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setCsrf } from '../services/api';
import {
  approveRoleMapping,
  createRoleMapping,
  decideRecertification,
  grantCrmsPersona,
  listCrmsAccessGrants,
  listFranchises,
  listPolicyDecisions,
  listRecertifications,
  listRestrictedAccessLogs,
  revokeCrmsPersona,
  runPolicyTest,
} from '../services/api/governance';
import {
  closeBranch,
  createBranch,
  createReportingLine,
  exportOrgChart,
  fetchOrgChart,
  listBranches,
  publishBoardDocument,
} from '../services/api/org';
import { toQueryString } from '../services/api/queryString';
import { server } from './setup';

const COMPANY_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000301';

describe('F2 Phase 1 — Typed Org, Board, Governance & CRMS API adapters', () => {
  it('builds deterministic query strings omitting undefined and blank values', () => {
    expect(
      toQueryString({
        company_id: COMPANY_ID,
        active_only: true,
        empty: '',
        skipped: undefined,
        limit: 50,
      }),
    ).toBe(`?company_id=${COMPANY_ID}&active_only=true&limit=50`);
    expect(toQueryString({ a: undefined, b: '' })).toBe('');
  });

  it('invokes org, branch, reporting line, org-chart export, and board document routes cleanly', async () => {
    // Arrange
    setCsrf('csrf-f2-01');
    let capturedCreateBody: unknown = null;
    let capturedExportFormat = '';
    let capturedReportingBody: unknown = null;
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-org-csv');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    server.use(
      http.get('/api/v1/org/branches', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('company_id')).toBe(COMPANY_ID);
        return HttpResponse.json([
          {
            branch_id: BRANCH_ID,
            company_id: COMPANY_ID,
            office_id: '00000000-0000-0000-0000-000000000310',
            branch_code: 'CHN-01',
            branch_name: 'Chennai Main',
            is_head_office: true,
            reporting_pattern: 'HEAD_OFFICE',
            branch_manager_position_id: null,
            opened_on: '2025-01-01',
            closed_on: null,
            branch_status: 'ACTIVE',
          },
        ]);
      }),
      http.post('/api/v1/org/branches', async ({ request }) => {
        capturedCreateBody = await request.json();
        return HttpResponse.json(
          {
            branch_id: BRANCH_ID,
            company_id: COMPANY_ID,
            office_id: '00000000-0000-0000-0000-000000000310',
            branch_code: 'MDU-02',
            branch_name: 'Madurai Branch',
            is_head_office: false,
            reporting_pattern: 'SMALL_BRANCH',
            branch_manager_position_id: null,
            opened_on: null,
            closed_on: null,
            branch_status: 'ACTIVE',
          },
          { status: 201 },
        );
      }),
      http.post(`/api/v1/org/branches/${BRANCH_ID}/close`, () =>
        HttpResponse.json({
          branch_id: BRANCH_ID,
          company_id: COMPANY_ID,
          office_id: '00000000-0000-0000-0000-000000000310',
          branch_code: 'CHN-01',
          branch_name: 'Chennai Main',
          is_head_office: true,
          reporting_pattern: 'HEAD_OFFICE',
          branch_manager_position_id: null,
          opened_on: '2025-01-01',
          closed_on: '2026-12-31',
          branch_status: 'CLOSED',
        }),
      ),
      http.post('/api/v1/org/reporting-lines', async ({ request }) => {
        capturedReportingBody = await request.json();
        return HttpResponse.json(
          {
            reporting_line_id: '00000000-0000-0000-0000-000000000401',
            employee_id: '00000000-0000-0000-0000-000000000201',
            manager_employee_id: '00000000-0000-0000-0000-000000000202',
            line_type: 'DOTTED',
            purpose_code: 'FINANCE_POLICY',
            valid_from: '2026-12-01',
            valid_until: null,
          },
          { status: 201 },
        );
      }),
      http.get('/api/v1/org/chart', () => HttpResponse.json({ nodes: [], edges: [] })),
      http.get('/api/v1/org/chart/export', ({ request }) => {
        capturedExportFormat = new URL(request.url).searchParams.get('format') ?? '';
        return new HttpResponse('employee_number,display_name\n', {
          status: 200,
          headers: { 'Content-Type': 'text/csv' },
        });
      }),
      http.post('/api/v1/board/documents', () =>
        HttpResponse.json(
          {
            board_document_id: '00000000-0000-0000-0000-000000000501',
            board_meeting_id: null,
            document_id: '00000000-0000-0000-0000-000000000502',
            title: 'Q4 Board Resolution',
            sensitivity_class: 'BOARD',
            published_at: '2026-12-20T10:00:00Z',
          },
          { status: 201 },
        ),
      ),
    );

    try {
      const branches = await listBranches({ company_id: COMPANY_ID });
      const created = await createBranch({
        company_id: COMPANY_ID,
        office_id: '00000000-0000-0000-0000-000000000310',
        branch_code: 'MDU-02',
        branch_name: 'Madurai Branch',
      });
      const closed = await closeBranch(BRANCH_ID, { closed_on: '2026-12-31' });
      await createReportingLine({
        employee_id: '00000000-0000-0000-0000-000000000201',
        manager_employee_id: '00000000-0000-0000-0000-000000000202',
        line_type: 'DOTTED',
        purpose_code: 'FINANCE_POLICY',
        valid_from: '2026-12-01',
      });
      const chart = await fetchOrgChart();
      await exportOrgChart('csv');
      const boardDoc = await publishBoardDocument({
        document_id: '00000000-0000-0000-0000-000000000502',
        title: 'Q4 Board Resolution',
      });

      expect(branches).toHaveLength(1);
      expect(created.branch_code).toBe('MDU-02');
      expect(capturedCreateBody).toMatchObject({ branch_code: 'MDU-02' });
      expect(closed.branch_status).toBe('CLOSED');
      expect(capturedReportingBody).toMatchObject({ line_type: 'DOTTED', purpose_code: 'FINANCE_POLICY' });
      expect(chart).toEqual({ nodes: [], edges: [] });
      expect(capturedExportFormat).toBe('csv');
      expect(boardDoc.sensitivity_class).toBe('BOARD');
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });

  it('invokes governance policy harness, role-mapping SoD, recertifications, logs, CRMS grants & franchises', async () => {
    // Arrange
    setCsrf('csrf-f2-02');
    const mappingId = '00000000-0000-0000-0000-000000000601';
    const recertId = '00000000-0000-0000-0000-000000000701';
    const grantId = '00000000-0000-0000-0000-000000000801';

    server.use(
      http.post('/api/v1/governance/policy-test', () =>
        HttpResponse.json({
          decision_id: '00000000-0000-0000-0000-000000000600',
          decision: 'DENY',
          reason_code: 'MFA_STEP_UP_REQUIRED',
          detail: 'MFA verification required for RESTRICTED_PAYROLL.',
          matched_roles: ['CFO'],
          decided_at: '2026-12-26T10:00:00Z',
        }),
      ),
      http.post('/api/v1/governance/role-mappings', () =>
        HttpResponse.json(
          {
            role_mapping_id: mappingId,
            designation_id: '00000000-0000-0000-0000-000000000610',
            designation_code: 'HR_MGR',
            unit_type: 'ANY',
            shared_role_id: '00000000-0000-0000-0000-000000000611',
            scope_code: 'BRANCH',
            allowed_classes: ['INTERNAL', 'CONFIDENTIAL'],
            denied_classes: [],
            version_no: 1,
            approved_by_user_id: '00000000-0000-0000-0000-000000000102',
            is_approved: false,
            created_by_user_id: '00000000-0000-0000-0000-000000000101',
            valid_from: '2026-12-26T00:00:00Z',
            valid_until: null,
          },
          { status: 201 },
        ),
      ),
      http.post(`/api/v1/governance/role-mappings/${mappingId}/approve`, () =>
        HttpResponse.json(
          { error: { code: 'SOD_CONFLICT', message: 'Mapping creator cannot approve own revision.' } },
          { status: 403 },
        ),
      ),
      http.get('/api/v1/governance/recertifications', () => HttpResponse.json([])),
      http.post(`/api/v1/governance/recertifications/${recertId}/decide`, () =>
        HttpResponse.json({
          recertification_id: recertId,
          decision: 'REVOKE',
          decided_at: '2026-12-26T12:00:00Z',
          provisioning_request_id: '00000000-0000-0000-0000-000000000702',
        }),
      ),
      http.get('/api/v1/governance/policy-decisions', ({ request }) => {
        expect(new URL(request.url).searchParams.get('channel')).toBe('AI');
        return HttpResponse.json([]);
      }),
      http.get('/api/v1/governance/restricted-access-logs', () => HttpResponse.json([])),
      http.get('/api/v1/crms-access/grants', ({ request }) => {
        expect(new URL(request.url).searchParams.get('active_only')).toBe('true');
        return HttpResponse.json([]);
      }),
      http.post('/api/v1/crms-access/grants', () =>
        HttpResponse.json(
          {
            grant_id: grantId,
            employee_id: '00000000-0000-0000-0000-000000000201',
            board_member_id: null,
            persona_id: '00000000-0000-0000-0000-000000000810',
            scope_office_id: null,
            granted_by_user_id: '00000000-0000-0000-0000-000000000101',
            reason: 'Quarterly loan servicing duty',
            valid_from: '2026-12-26T00:00:00Z',
            revoked_at: null,
          },
          { status: 201 },
        ),
      ),
      http.post(`/api/v1/crms-access/grants/${grantId}/revoke`, () =>
        HttpResponse.json({
          grant_id: grantId,
          employee_id: '00000000-0000-0000-0000-000000000201',
          board_member_id: null,
          persona_id: '00000000-0000-0000-0000-000000000810',
          scope_office_id: null,
          granted_by_user_id: '00000000-0000-0000-0000-000000000101',
          reason: 'Transfer complete',
          valid_from: '2026-12-26T00:00:00Z',
          revoked_at: '2026-12-26T15:00:00Z',
        }),
      ),
      http.get('/api/v1/franchises', () => HttpResponse.json([])),
    );

    // Act & Assert
    const sim = await runPolicyTest({
      subject_user_id: '00000000-0000-0000-0000-000000000101',
      company_id: COMPANY_ID,
      roles: ['CFO'],
      action: 'payroll.finalize',
      resource_type: 'PAYROLL_RUN',
      sensitivity_class: 'RESTRICTED_PAYROLL',
      mfa_verified: false,
    });
    expect(sim.reason_code).toBe('MFA_STEP_UP_REQUIRED');

    const createdMapping = await createRoleMapping({
      designation_id: '00000000-0000-0000-0000-000000000610',
      shared_role_id: '00000000-0000-0000-0000-000000000611',
      scope_code: 'BRANCH',
      allowed_classes: ['INTERNAL', 'CONFIDENTIAL'],
    });
    expect(createdMapping.is_approved).toBe(false);

    await expect(approveRoleMapping(mappingId)).rejects.toMatchObject({
      code: 'SOD_CONFLICT',
      status: 403,
    });

    expect(await listRecertifications()).toEqual([]);
    const recert = await decideRecertification(recertId, { decision: 'REVOKE', reason: 'Role changed' });
    expect(recert.decision).toBe('REVOKE');

    expect(await listPolicyDecisions({ channel: 'AI' })).toEqual([]);
    expect(await listRestrictedAccessLogs()).toEqual([]);
    expect(await listCrmsAccessGrants({ active_only: true })).toEqual([]);

    const grant = await grantCrmsPersona({
      employee_id: '00000000-0000-0000-0000-000000000201',
      persona_id: '00000000-0000-0000-0000-000000000810',
      reason: 'Quarterly loan servicing duty',
    });
    expect(grant.revoked_at).toBeNull();

    const revoked = await revokeCrmsPersona(grantId, { reason: 'Transfer complete' });
    expect(revoked.revoked_at).not.toBeNull();
    expect(await listFranchises()).toEqual([]);
  });
});
