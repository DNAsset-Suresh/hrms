import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setCsrf } from '../services/api';
import {
  addBankAccount,
  createAssignment,
  createEmployee,
  decideChangeRequest,
  getEmployee,
  listAssignments,
  listBankAccounts,
  listChangeRequests,
  listEmployeeOptions,
  listEmployees,
  listFieldOfficers,
  listStatutoryIds,
  readEmployeeDocument,
  registerEmployeeDocument,
  unmaskStatutoryId,
  upsertFieldOfficerLocation,
  upsertStatutoryId,
} from '../services/api/employees';
import { server } from './setup';

const COMPANY_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000301';
const DESIG_ID = '00000000-0000-0000-0000-000000000501';
const EMP_ID = '00000000-0000-0000-0000-000000000201';
const DOC_ROW_ID = '00000000-0000-0000-0000-000000000701';
const CHANGE_ID = '00000000-0000-0000-0000-000000000801';

const SAMPLE_EMP = {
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
};

describe('F3 Phase 1 — Typed Employee Master, Statutory Unmask & Field Force adapters', () => {
  it('lists full employees & options directory, creates and fetches an employee cleanly', async () => {
    setCsrf('csrf-f3-p1-1');
    server.use(
      http.get('/api/v1/employees', ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get('view') === 'options') {
          expect(url.searchParams.get('search')).toBe('Meera');
          return HttpResponse.json([
            {
              employee_id: EMP_ID,
              employee_number: 'EMP-101',
              display_name: 'Meera Iyer',
              branch_id: BRANCH_ID,
              designation_id: DESIG_ID,
              employee_status: 'ACTIVE',
            },
          ]);
        }
        return HttpResponse.json([SAMPLE_EMP]);
      }),
      http.post('/api/v1/employees', () => HttpResponse.json(SAMPLE_EMP, { status: 201 })),
      http.get(`/api/v1/employees/${EMP_ID}`, () => HttpResponse.json(SAMPLE_EMP)),
    );

    const fullList = await listEmployees({ branch_id: BRANCH_ID, status: 'ACTIVE' });
    const opts = await listEmployeeOptions({ search: 'Meera', limit: 25 });
    const created = await createEmployee({
      company_id: COMPANY_ID,
      employee_number: 'EMP-101',
      first_name: 'Meera',
      last_name: 'Iyer',
      joining_date: '2025-02-01',
      branch_id: BRANCH_ID,
      designation_id: DESIG_ID,
    });
    const detail = await getEmployee(EMP_ID);

    expect(fullList).toHaveLength(1);
    expect(opts[0]?.display_name).toBe('Meera Iyer');
    expect(created.employee_number).toBe('EMP-101');
    expect(detail.employee_id).toBe(EMP_ID);
  });

  it('handles assignments, masked statutory IDs, MFA-guarded unmask, bank accounts & purpose-logged documents', async () => {
    setCsrf('csrf-f3-p1-2');
    let capturedDocPurpose = '';

    server.use(
      http.get(`/api/v1/employees/${EMP_ID}/assignments`, () => HttpResponse.json([])),
      http.post(`/api/v1/employees/${EMP_ID}/assignments`, () =>
        HttpResponse.json(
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
          { status: 201 },
        ),
      ),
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
      http.put(`/api/v1/employees/${EMP_ID}/statutory-ids`, () =>
        HttpResponse.json({
          statutory_id_row: '00000000-0000-0000-0000-000000000610',
          employee_id: EMP_ID,
          id_type: 'PAN',
          masked_value: 'XXXXX1234X',
          verified_at: null,
          sensitivity_class: 'CONFIDENTIAL',
        }),
      ),
      http.post(`/api/v1/employees/${EMP_ID}/statutory-ids/PAN/unmask`, () =>
        HttpResponse.json(
          { error: { code: 'MFA_STEP_UP_REQUIRED', message: 'MFA verification required.' } },
          { status: 403 },
        ),
      ),
      http.get(`/api/v1/employees/${EMP_ID}/bank-accounts`, () => HttpResponse.json([])),
      http.post(`/api/v1/employees/${EMP_ID}/bank-accounts`, () =>
        HttpResponse.json(
          {
            bank_account_row: '00000000-0000-0000-0000-000000000620',
            employee_id: EMP_ID,
            account_last4: '4321',
            ifsc_code: 'HDFC0001234',
            is_primary: true,
            valid_from: '2025-02-01',
            valid_until: null,
          },
          { status: 201 },
        ),
      ),
      http.post(`/api/v1/employees/${EMP_ID}/documents`, () =>
        HttpResponse.json(
          {
            employee_document_id: DOC_ROW_ID,
            employee_id: EMP_ID,
            document_id: '00000000-0000-0000-0000-000000000702',
            document_type: 'MEDICAL',
            sensitivity_class: 'RESTRICTED_MEDICAL',
            retention_until: null,
            verified_at: null,
          },
          { status: 201 },
        ),
      ),
      http.get(`/api/v1/employees/${EMP_ID}/documents/${DOC_ROW_ID}`, ({ request }) => {
        capturedDocPurpose = request.headers.get('X-Access-Purpose') ?? '';
        return HttpResponse.json({
          employee_document_id: DOC_ROW_ID,
          employee_id: EMP_ID,
          document_id: '00000000-0000-0000-0000-000000000702',
          document_type: 'MEDICAL',
          sensitivity_class: 'RESTRICTED_MEDICAL',
          retention_until: null,
          verified_at: null,
        });
      }),
    );

    expect(await listAssignments(EMP_ID)).toEqual([]);
    const assigned = await createAssignment(EMP_ID, {
      branch_id: BRANCH_ID,
      designation_id: DESIG_ID,
      valid_from: '2025-02-01',
    });
    expect(assigned.is_primary).toBe(true);

    const masked = await listStatutoryIds(EMP_ID, { id_type: 'PAN' });
    expect(masked[0]?.masked_value).toBe('XXXXX1234X');
    await upsertStatutoryId(EMP_ID, { id_type: 'PAN', value: 'ABCDE1234F' });

    await expect(unmaskStatutoryId(EMP_ID, 'PAN', { purpose: 'Form 16 audit' })).rejects.toMatchObject({
      code: 'MFA_STEP_UP_REQUIRED',
      status: 403,
    });

    expect(await listBankAccounts(EMP_ID)).toEqual([]);
    const bank = await addBankAccount(EMP_ID, {
      account_token: 'tok_bank_999',
      account_last4: '4321',
      ifsc_code: 'HDFC0001234',
      valid_from: '2025-02-01',
    });
    expect(bank.account_last4).toBe('4321');

    await registerEmployeeDocument(EMP_ID, {
      document_id: '00000000-0000-0000-0000-000000000702',
      document_type: 'MEDICAL',
      sensitivity_class: 'RESTRICTED_MEDICAL',
      content_type: 'application/pdf',
      size_bytes: 2048,
    });
    const doc = await readEmployeeDocument(EMP_ID, DOC_ROW_ID, 'Fitness review');
    expect(doc.sensitivity_class).toBe('RESTRICTED_MEDICAL');
    expect(capturedDocPurpose).toBe('Fitness review');
  });

  it('handles HR change-request queue SoD decisions and field-officer GPS base locations', async () => {
    setCsrf('csrf-f3-p1-3');
    server.use(
      http.get('/api/v1/employees/change-requests', ({ request }) => {
        expect(new URL(request.url).searchParams.get('status')).toBe('PENDING');
        return HttpResponse.json([]);
      }),
      http.post(`/api/v1/employees/change-requests/${CHANGE_ID}/decide`, () =>
        HttpResponse.json({
          change_request_id: CHANGE_ID,
          employee_id: EMP_ID,
          change_type: 'NAME',
          evidence_document_id: null,
          request_status: 'APPROVED',
          decided_by_user_id: '00000000-0000-0000-0000-000000000102',
          decision_reason: 'Verified gazette copy',
          created_at: '2026-12-27T00:00:00Z',
        }),
      ),
      http.get('/api/v1/districts/field-officers', () =>
        HttpResponse.json([
          {
            employee_id: EMP_ID,
            employee_number: 'EMP-101',
            display_name: 'Meera Iyer',
            employment_type: 'PERMANENT',
            branch_id: BRANCH_ID,
            available_today: true,
          },
        ]),
      ),
      http.put(`/api/v1/districts/field-officers/${EMP_ID}/base-location`, () =>
        HttpResponse.json({
          worker_location_id: '00000000-0000-0000-0000-000000000950',
          employee_id: EMP_ID,
          updated_by_user_id: '00000000-0000-0000-0000-000000000101',
        }),
      ),
    );

    expect(await listChangeRequests({ status: 'PENDING' })).toEqual([]);
    const decided = await decideChangeRequest(CHANGE_ID, {
      decision: 'APPROVED',
      decision_reason: 'Verified gazette copy',
    });
    expect(decided.request_status).toBe('APPROVED');

    const officers = await listFieldOfficers();
    expect(officers[0]?.available_today).toBe(true);

    const loc = await upsertFieldOfficerLocation(EMP_ID, { latitude: 13.0827, longitude: 80.2707 });
    expect(loc.employee_id).toBe(EMP_ID);
  });
});
