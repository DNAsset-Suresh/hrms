import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { ToastProvider } from '../components/ui';
import { AuthProvider, useAuth } from '../hooks/auth';
import { I18nProvider } from '../hooks/i18n';
import { EmployeeProfiles } from '../pages/EmployeeProfiles';
import { setCsrf } from '../services/api';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, screen, userEvent, waitFor } from './testUtils';

const COMPANY_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000301';
const DESIG_ID = '00000000-0000-0000-0000-000000000501';
const EMP_ID = '00000000-0000-0000-0000-000000000201';
const FILE_ID = '00000000-0000-0000-0000-000000000999';
const EMP_DOC_ID = '00000000-0000-0000-0000-000000000777';

const HR_AUTH_ME: AuthMeOut = {
  user_id: '00000000-0000-0000-0000-000000000101',
  company_id: COMPANY_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: ['employee.view', 'employee.lifecycle.manage', 'hr.statutory.unmask'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED_MEDICAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 2,
  csrf_token: 'csrf-f3-p3-1',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'EMP-101',
    full_name: 'Meera Iyer',
    department_name: 'Human Resources',
    designation_title: 'HR Lead',
    employee_status: 'ACTIVE',
    branch_id: BRANCH_ID,
  },
};

function ProfileHarness() {
  const { me, loading } = useAuth();
  if (loading || !me) return <div>Loading session…</div>;
  return (
    <Routes>
      <Route path="/employees/profiles/:id" element={<EmployeeProfiles />} />
    </Routes>
  );
}

function renderProfileRoute() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <I18nProvider>
          <MemoryRouter initialEntries={[`/employees/profiles/${EMP_ID}`]}>
            <AuthProvider>
              <ProfileHarness />
            </AuthProvider>
          </MemoryRouter>
        </I18nProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('F3 Phase 3 — EmployeeProfiles decomposition, Statutory unmask & Document bridge', () => {
  it('loads FastAPI profile overview & assignments, enforces purpose+MFA statutory unmask, and registers documents', async () => {
    setCsrf('csrf-f3-p3-1');
    let failFirstUnmask = true;
    let capturedDocHeader = '';
    let addedAssignmentBody: unknown = null;

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_AUTH_ME)),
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
      http.get(`/api/v1/employees/${EMP_ID}`, () =>
        HttpResponse.json({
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
        }),
      ),
      http.get(`/api/v1/employees/${EMP_ID}/assignments`, () =>
        HttpResponse.json([
          {
            assignment_id: '00000000-0000-0000-0000-000000000601',
            employee_id: EMP_ID,
            branch_id: BRANCH_ID,
            department_id: null,
            team_id: null,
            designation_id: DESIG_ID,
            position_id: null,
            grade_id: null,
            is_primary: true,
            valid_from: '2025-02-01',
            valid_until: null,
          },
        ]),
      ),
      http.post(`/api/v1/employees/${EMP_ID}/assignments`, async ({ request }) => {
        addedAssignmentBody = await request.json();
        return HttpResponse.json(
          {
            assignment_id: '00000000-0000-0000-0000-000000000602',
            employee_id: EMP_ID,
            branch_id: BRANCH_ID,
            department_id: null,
            team_id: null,
            designation_id: DESIG_ID,
            position_id: null,
            grade_id: null,
            is_primary: true,
            valid_from: '2026-12-27',
            valid_until: null,
          },
          { status: 201 },
        );
      }),
      http.get(`/api/v1/employees/${EMP_ID}/statutory-ids`, () =>
        HttpResponse.json([
          {
            statutory_id_row: '00000000-0000-0000-0000-000000000610',
            employee_id: EMP_ID,
            id_type: 'PAN',
            masked_value: 'XXXXX1234X',
            verified_at: null,
            sensitivity_class: 'CONFIDENTIAL',
          },
        ]),
      ),
      http.post(`/api/v1/employees/${EMP_ID}/statutory-ids/PAN/unmask`, () => {
        if (failFirstUnmask) {
          failFirstUnmask = false;
          return HttpResponse.json(
            { error: { code: 'MFA_STEP_UP_REQUIRED', message: 'MFA step-up required to unmask statutory ID.' } },
            { status: 403 },
          );
        }
        return HttpResponse.json({
          statutory_id_row: '00000000-0000-0000-0000-000000000610',
          employee_id: EMP_ID,
          id_type: 'PAN',
          value: 'ABCDE1234F',
          decision_id: '00000000-0000-0000-0000-000000000901',
        });
      }),
      http.get(`/api/v1/employees/${EMP_ID}/bank-accounts`, () =>
        HttpResponse.json([
          {
            bank_account_row: '00000000-0000-0000-0000-000000000620',
            employee_id: EMP_ID,
            account_last4: '4321',
            ifsc_code: 'HDFC0001234',
            is_primary: true,
            valid_from: '2025-02-01',
            valid_until: null,
          },
        ]),
      ),
      http.post('/api/v1/files/upload-url', () =>
        HttpResponse.json(
          {
            fileId: FILE_ID,
            uploadUrl: `/api/v1/files/${FILE_ID}/content`,
            headers: { 'X-Upload-Token': 'up-tok', 'Content-Type': 'application/pdf' },
          },
          { status: 201 },
        ),
      ),
      http.put(`/api/v1/files/${FILE_ID}/content`, () => new HttpResponse(null, { status: 204 })),
      http.post(`/api/v1/files/${FILE_ID}/complete`, () =>
        HttpResponse.json({ fileId: FILE_ID, status: 'VERIFIED', sha256: 'sha-1' }),
      ),
      http.post(`/api/v1/employees/${EMP_ID}/documents`, () =>
        HttpResponse.json(
          {
            employee_document_id: EMP_DOC_ID,
            employee_id: EMP_ID,
            document_id: FILE_ID,
            document_type: 'MEDICAL',
            sensitivity_class: 'RESTRICTED_MEDICAL',
            retention_until: null,
            verified_at: null,
          },
          { status: 201 },
        ),
      ),
      http.get(`/api/v1/employees/${EMP_ID}/documents/${EMP_DOC_ID}`, ({ request }) => {
        capturedDocHeader = request.headers.get('X-Access-Purpose') ?? '';
        return HttpResponse.json({
          employee_document_id: EMP_DOC_ID,
          employee_id: EMP_ID,
          document_id: FILE_ID,
          document_type: 'MEDICAL',
          sensitivity_class: 'RESTRICTED_MEDICAL',
          retention_until: null,
          verified_at: null,
        });
      }),
    );

    const user = userEvent.setup();
    const { container } = renderProfileRoute();

    // Assert Overview & Assignments load
    expect(await screen.findByText('EMP-101')).toBeInTheDocument();
    expect(screen.getByText('Meera Iyer')).toBeInTheDocument();
    expect(await screen.findByRole('cell', { name: 'Chennai HQ' })).toBeInTheDocument();
    await expectNoA11yViolations(container);

    // Act — Add assignment
    await user.click(screen.getByRole('button', { name: 'Add assignment' }));
    await user.click(screen.getByRole('button', { name: 'Save assignment' }));
    await waitFor(() =>
      expect(addedAssignmentBody).toMatchObject({ branch_id: BRANCH_ID, designation_id: DESIG_ID }),
    );

    // Switch to Statutory & Bank tab
    await user.click(screen.getByRole('tab', { name: 'Statutory & Bank' }));
    expect(await screen.findByText('XXXXX1234X')).toBeInTheDocument();
    expect(screen.getByText('4321')).toBeInTheDocument();

    // First unmask attempt fails with 403 MFA_STEP_UP_REQUIRED -> shows accessible alert
    await user.click(screen.getByRole('button', { name: 'Unmask PAN' }));
    await user.type(screen.getByLabelText('Audit purpose'), 'Form 16 audit');
    await user.click(screen.getByRole('button', { name: 'Confirm unmask' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/MFA step-up required/i);

    // Retry unmask succeeds and displays ABCDE1234F
    await user.click(screen.getByRole('button', { name: 'Confirm unmask' }));
    expect(await screen.findByText('ABCDE1234F')).toBeInTheDocument();

    // Hide unmasked value again
    await user.click(screen.getByRole('button', { name: 'Hide PAN' }));
    expect(screen.queryByText('ABCDE1234F')).not.toBeInTheDocument();

    // Switch to Documents tab, register PDF, and verify inspect w/ X-Access-Purpose
    await user.click(screen.getByRole('tab', { name: 'Documents' }));
    const pdfFile = new File(['%PDF-1.4'], 'cert.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByLabelText('Choose file'), pdfFile);
    await user.selectOptions(screen.getByLabelText('Document type'), 'MEDICAL');
    await user.selectOptions(screen.getByLabelText('Sensitivity class'), 'RESTRICTED_MEDICAL');
    await user.click(screen.getByRole('button', { name: 'Upload & register document' }));

    expect(await screen.findByText(EMP_DOC_ID)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Access purpose'), 'Pre-employment medical check');
    await user.click(screen.getByRole('button', { name: 'Verify access' }));

    await waitFor(() => expect(capturedDocHeader).toBe('Pre-employment medical check'));
  });
});
