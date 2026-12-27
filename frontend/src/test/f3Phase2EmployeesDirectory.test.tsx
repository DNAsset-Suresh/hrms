import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { Employees } from '../pages/Employees';
import { setCsrf } from '../services/api';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, waitFor } from './testUtils';

const COMPANY_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000301';
const DESIG_ID = '00000000-0000-0000-0000-000000000501';
const EMP_ID = '00000000-0000-0000-0000-000000000201';
const CHANGE_ID = '00000000-0000-0000-0000-000000000801';

describe('F3 Phase 2 — Decomposed Employees directory, Create modal & Change requests', () => {
  it('filters directory, creates a FastAPI employee record, and handles Change Request SoD & reject flows', async () => {
    setCsrf('csrf-f3-p2-1');
    let capturedSearch = '';
    let createdPayload: unknown = null;
    let rejectPayload: unknown = null;

    server.use(
      http.get('/api/v1/org/companies', () =>
        HttpResponse.json([
          {
            company_id: COMPANY_ID,
            organisation_id: '00000000-0000-0000-0000-000000000090',
            company_code: 'DNA',
            legal_name: 'DNAsset India Pvt Ltd',
            payroll_currency: 'INR',
            company_status: 'ACTIVE',
          },
        ]),
      ),
      http.get('/api/v1/org/branches', () =>
        HttpResponse.json([
          {
            branch_id: BRANCH_ID,
            company_id: COMPANY_ID,
            office_id: '00000000-0000-0000-0000-000000000310',
            branch_code: 'CHN-01',
            branch_name: 'Chennai HQ',
            is_head_office: true,
            reporting_pattern: 'HEAD_OFFICE',
            branch_manager_position_id: null,
            opened_on: '2024-01-01',
            closed_on: null,
            branch_status: 'ACTIVE',
          },
        ]),
      ),
      http.get('/api/v1/org/departments', () => HttpResponse.json([])),
      http.get('/api/v1/org/designations', () =>
        HttpResponse.json([
          {
            designation_id: DESIG_ID,
            company_id: COMPANY_ID,
            designation_code: 'HR_LEAD',
            title: 'HR Lead',
            title_ta: null,
            role_category: 'CORPORATE_ADMIN',
            default_grade_id: null,
            is_active: true,
          },
        ]),
      ),
      http.get('/api/v1/employees', ({ request }) => {
        capturedSearch = new URL(request.url).searchParams.get('search') ?? '';
        return HttpResponse.json([
          {
            employee_id: EMP_ID,
            company_id: COMPANY_ID,
            employee_number: 'EMP-101',
            user_id: null,
            first_name: 'Meera',
            last_name: 'Iyer',
            preferred_name: null,
            gender: 'FEMALE',
            work_email: 'meera@dnasset.example',
            employment_type: 'PERMANENT',
            joining_date: '2025-02-01',
            probation_end_date: '2025-08-01',
            confirmation_date: '2025-08-01',
            employee_status: 'ACTIVE',
            separation_date: null,
            sensitivity_class: 'CONFIDENTIAL',
            branch_id: BRANCH_ID,
            department_id: null,
            designation_id: DESIG_ID,
          },
        ]);
      }),
      http.post('/api/v1/employees', async ({ request }) => {
        createdPayload = await request.json();
        return HttpResponse.json(
          {
            employee_id: '00000000-0000-0000-0000-000000000202',
            company_id: COMPANY_ID,
            employee_number: 'EMP-102',
            user_id: null,
            first_name: 'Arjun',
            last_name: 'Rao',
            preferred_name: null,
            gender: null,
            work_email: 'arjun@dnasset.example',
            employment_type: 'PERMANENT',
            joining_date: '2026-12-27',
            probation_end_date: null,
            confirmation_date: null,
            employee_status: 'ACTIVE',
            separation_date: null,
            sensitivity_class: 'CONFIDENTIAL',
            branch_id: BRANCH_ID,
            department_id: null,
            designation_id: DESIG_ID,
          },
          { status: 201 },
        );
      }),
      http.get('/api/v1/employees/change-requests', () =>
        HttpResponse.json([
          {
            change_request_id: CHANGE_ID,
            employee_id: EMP_ID,
            change_type: 'BANK',
            evidence_document_id: null,
            request_status: 'PENDING',
            decided_by_user_id: null,
            decision_reason: null,
            created_at: '2026-12-26T08:00:00Z',
          },
        ]),
      ),
      http.post(`/api/v1/employees/change-requests/${CHANGE_ID}/decide`, async ({ request }) => {
        const body = (await request.json()) as { decision: string; decision_reason?: string };
        if (body.decision === 'APPROVED') {
          return HttpResponse.json(
            { error: { code: 'SOD_CONFLICT', message: 'Reviewer cannot approve own request.' } },
            { status: 403 },
          );
        }
        rejectPayload = body;
        return HttpResponse.json({
          change_request_id: CHANGE_ID,
          employee_id: EMP_ID,
          change_type: 'BANK',
          evidence_document_id: null,
          request_status: 'REJECTED',
          decided_by_user_id: '00000000-0000-0000-0000-000000000102',
          decision_reason: body.decision_reason ?? null,
          created_at: '2026-12-26T08:00:00Z',
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = renderWithProviders(<Employees />);

    // Assert directory renders FastAPI data cleanly
    expect(await screen.findByText('EMP-101')).toBeInTheDocument();
    expect(screen.getByText('Meera Iyer')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Chennai HQ' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'HR Lead' })).toBeInTheDocument();
    await expectNoA11yViolations(container);

    // Search directory
    await user.type(screen.getByLabelText('Search employees'), 'Meera');
    await waitFor(() => expect(capturedSearch).toBe('Meera'));

    // Add employee modal
    await user.click(screen.getByRole('button', { name: 'Add employee' }));
    await user.type(screen.getByLabelText('Employee number'), 'EMP-102');
    await user.type(screen.getByLabelText('First name'), 'Arjun');
    await user.type(screen.getByLabelText('Last name'), 'Rao');
    await user.type(screen.getByLabelText('Work email'), 'arjun@dnasset.example');
    const joinInput = screen.getByLabelText('Joining date');
    await user.clear(joinInput);
    await user.type(joinInput, '2026-12-27');
    await user.click(screen.getByRole('button', { name: 'Create employee' }));

    await waitFor(() =>
      expect(createdPayload).toMatchObject({
        employee_number: 'EMP-102',
        first_name: 'Arjun',
        last_name: 'Rao',
        branch_id: BRANCH_ID,
        designation_id: DESIG_ID,
      }),
    );

    // Switch to Change Requests tab and test SoD + Reject
    await user.click(screen.getByRole('tab', { name: 'Change Requests' }));
    expect(await screen.findByText('BANK')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot approve own request/i);

    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await user.type(screen.getByLabelText('Rejection reason'), 'Cancelled check mismatch');
    await user.click(screen.getByRole('button', { name: 'Confirm reject' }));

    await waitFor(() =>
      expect(rejectPayload).toEqual({
        decision: 'REJECTED',
        decision_reason: 'Cancelled check mismatch',
      }),
    );
  });
});
