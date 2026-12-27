import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { ApiError, setCsrf } from '../services/api';
import {
  applyLifecycleEvent,
  createLifecycleEvent,
  decideLifecycleStep,
  executeLeaverExit,
  getSeparation,
  initiateSeparation,
  listLifecycleEvents,
  listSeparations,
  updateFnfStatus,
} from '../services/api/lifecycle';
import {
  acceptOffer,
  activateJoiner,
  completeChecklistItem,
  createApplication,
  createCandidate,
  createChecklistTemplate,
  createOffer,
  createRequisition,
  decideProbation,
  decideRequisitionStep,
  listApplications,
  listCandidates,
  listChecklistTemplates,
  listChecklists,
  listInterviews,
  listOffers,
  listProbationAlerts,
  listRequisitions,
  recordInterview,
} from '../services/api/talent';
import { server } from './setup';

const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const DESIG_ID = '00000000-0000-0000-0000-000000000021';
const REQ_ID = '00000000-0000-0000-0000-000000000101';
const CAND_ID = '00000000-0000-0000-0000-000000000201';
const APP_ID = '00000000-0000-0000-0000-000000000301';
const INT_ID = '00000000-0000-0000-0000-000000000401';
const OFFER_ID = '00000000-0000-0000-0000-000000000501';
const EMP_ID = '00000000-0000-0000-0000-000000000601';
const USER_ID = '00000000-0000-0000-0000-000000000701';
const TPL_ID = '00000000-0000-0000-0000-000000000801';
const CHK_ID = '00000000-0000-0000-0000-000000000802';
const ITEM_ID = '00000000-0000-0000-0000-000000000803';
const DOC_ID = '00000000-0000-0000-0000-000000000901';
const EVENT_ID = '00000000-0000-0000-0000-000000001001';
const SEP_ID = '00000000-0000-0000-0000-000000001101';

const reqFixture = (statusLabel: string) => ({
  requisition_id: REQ_ID,
  requisition_reference: 'REQ-2026-01',
  position_id: null,
  proposed_designation_id: DESIG_ID,
  branch_id: BRANCH_ID,
  department_id: null,
  headcount: 2,
  reason: 'EXPANSION',
  hiring_manager_employee_id: EMP_ID,
  requisition_status: statusLabel,
});

const lifecycleFixture = (eventStatus: string) => ({
  lifecycle_event_id: EVENT_ID,
  employee_id: EMP_ID,
  event_type: 'TRANSFER',
  effective_date: '2026-12-01',
  from_values: null,
  to_values: { branch_id: BRANCH_ID },
  reason: 'Regional expansion',
  event_status: eventStatus,
  applied_at: eventStatus === 'APPLIED' ? '2026-12-27T00:00:00Z' : null,
  arrears_required: true,
  provisioning_request_id: null,
});

const separationFixture = (fnfStatus: string, sepStatus: string) => ({
  separation_id: SEP_ID,
  employee_id: EMP_ID,
  lifecycle_event_id: EVENT_ID,
  separation_type: 'RESIGNATION',
  notice_date: '2026-12-01',
  last_working_day: '2026-12-31',
  exit_time: sepStatus === 'EXITED' ? '2026-12-31T17:30:00Z' : null,
  exit_interview_notes: sepStatus === 'EXITED' ? 'Completed' : null,
  fnf_status: fnfStatus,
  separation_status: sepStatus,
  checklist_id: CHK_ID,
  provisioning_request_id: sepStatus === 'EXITED' ? '00000000-0000-0000-0000-000000001201' : null,
  leaver_sla_within_1h: sepStatus === 'EXITED' ? true : null,
});

describe('F4 Phase 1 — Typed Talent, Onboarding & Lifecycle API Adapters', () => {
  beforeEach(() => {
    setCsrf('test-csrf-f4');
  });

  it('routes all /talent endpoints with typed parameters and bodies', async () => {
    server.use(
      http.post('/api/v1/talent/requisitions', () => HttpResponse.json(reqFixture('PENDING_APPROVAL'), { status: 201 })),
      http.get('/api/v1/talent/requisitions', ({ request }) => {
        expect(new URL(request.url).searchParams.get('limit')).toBe('25');
        return HttpResponse.json([]);
      }),
      http.post(`/api/v1/talent/requisitions/${REQ_ID}/approvals/1`, async ({ request }) => {
        const body = (await request.json()) as { decision: string };
        expect(body.decision).toBe('APPROVED');
        return HttpResponse.json(reqFixture('OPEN'));
      }),
      http.post('/api/v1/talent/candidates', () =>
        HttpResponse.json(
          {
            candidate_id: CAND_ID,
            full_name: 'Ananya Krishnan',
            email: 'ananya@example.com',
            mobile: '9876543210',
            resume_document_id: DOC_ID,
            source: 'CAREERS_PAGE',
            consent_to_retain_until: '2027-12-31',
          },
          { status: 201 },
        ),
      ),
      http.get('/api/v1/talent/candidates', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('source')).toBe('CAREERS_PAGE');
        expect(url.searchParams.get('search')).toBe('Ananya');
        return HttpResponse.json([]);
      }),
      http.post('/api/v1/talent/applications', () =>
        HttpResponse.json(
          { application_id: APP_ID, requisition_id: REQ_ID, candidate_id: CAND_ID, application_stage: 'APPLIED' },
          { status: 201 },
        ),
      ),
      http.get('/api/v1/talent/applications', ({ request }) => {
        expect(new URL(request.url).searchParams.get('stage')).toBe('INTERVIEW');
        return HttpResponse.json([]);
      }),
      http.post('/api/v1/talent/interviews', () =>
        HttpResponse.json(
          {
            interview_id: INT_ID,
            application_id: APP_ID,
            round_no: 1,
            scheduled_at: '2026-12-28T10:00:00Z',
            panel_user_ids: [USER_ID],
            feedback: 'Strong architecture depth',
            rating: 5,
            recommendation: 'HIRE',
          },
          { status: 201 },
        ),
      ),
      http.get('/api/v1/talent/interviews', ({ request }) => {
        expect(new URL(request.url).searchParams.get('application_id')).toBe(APP_ID);
        return HttpResponse.json([]);
      }),
      http.post('/api/v1/talent/offers', () =>
        HttpResponse.json(
          {
            offer_id: OFFER_ID,
            application_id: APP_ID,
            designation_id: DESIG_ID,
            grade_id: null,
            annual_ctc: '1200000.00',
            currency_code: 'INR',
            proposed_joining_date: '2027-01-15',
            offer_document_id: DOC_ID,
            offer_status: 'SENT',
          },
          { status: 201 },
        ),
      ),
      http.get('/api/v1/talent/offers', ({ request }) => {
        expect(new URL(request.url).searchParams.get('status')).toBe('SENT');
        return HttpResponse.json([]);
      }),
      http.post(`/api/v1/talent/offers/${OFFER_ID}/accept`, () =>
        HttpResponse.json({ offer_id: OFFER_ID, offer_status: 'ACCEPTED', employee_id: EMP_ID, checklist_id: CHK_ID }),
      ),
    );

    const req = await createRequisition({
      requisition_reference: 'REQ-2026-01',
      proposed_designation_id: DESIG_ID,
      branch_id: BRANCH_ID,
      headcount: 2,
      reason: 'EXPANSION',
      hiring_manager_employee_id: EMP_ID,
    });
    expect(req.requisition_status).toBe('PENDING_APPROVAL');
    expect(await listRequisitions({ limit: 25 })).toEqual([]);
    expect((await decideRequisitionStep(REQ_ID, 1, { decision: 'APPROVED' })).requisition_status).toBe('OPEN');

    const cand = await createCandidate({
      full_name: 'Ananya Krishnan',
      email: 'ananya@example.com',
      resume_document_id: DOC_ID,
      source: 'CAREERS_PAGE',
    });
    expect(cand.candidate_id).toBe(CAND_ID);
    expect(await listCandidates({ source: 'CAREERS_PAGE', search: 'Ananya' })).toEqual([]);

    const app = await createApplication({ requisition_id: REQ_ID, candidate_id: CAND_ID });
    expect(app.application_stage).toBe('APPLIED');
    expect(await listApplications({ stage: 'INTERVIEW' })).toEqual([]);

    const iv = await recordInterview({
      application_id: APP_ID,
      round_no: 1,
      scheduled_at: '2026-12-28T10:00:00Z',
      panel_user_ids: [USER_ID],
      rating: 5,
      recommendation: 'HIRE',
    });
    expect(iv.recommendation).toBe('HIRE');
    expect(await listInterviews({ application_id: APP_ID })).toEqual([]);

    const offer = await createOffer({
      application_id: APP_ID,
      designation_id: DESIG_ID,
      annual_ctc: 1200000,
      proposed_joining_date: '2027-01-15',
      offer_document_id: DOC_ID,
    });
    expect(offer.offer_status).toBe('SENT');
    expect(await listOffers({ status: 'SENT' })).toEqual([]);

    const accepted = await acceptOffer(OFFER_ID, { employee_number: 'EMP-301', user_id: USER_ID });
    expect(accepted.employee_id).toBe(EMP_ID);
    expect(accepted.checklist_id).toBe(CHK_ID);
  });

  it('routes all /onboarding endpoints cleanly', async () => {
    server.use(
      http.post('/api/v1/onboarding/templates', () =>
        HttpResponse.json({ template_id: TPL_ID, checklist_type: 'ONBOARDING' }, { status: 201 }),
      ),
      http.get('/api/v1/onboarding/templates', ({ request }) => {
        expect(new URL(request.url).searchParams.get('checklist_type')).toBe('ONBOARDING');
        return HttpResponse.json([]);
      }),
      http.get('/api/v1/onboarding/checklists', ({ request }) => {
        expect(new URL(request.url).searchParams.get('employee_id')).toBe(EMP_ID);
        return HttpResponse.json([]);
      }),
      http.post(`/api/v1/onboarding/checklist-items/${ITEM_ID}/complete`, () =>
        HttpResponse.json({
          item_id: ITEM_ID,
          checklist_id: CHK_ID,
          item_code: 'DOC_KYC',
          owner_user_id: USER_ID,
          due_date: '2027-01-20',
          item_status: 'DONE',
          evidence_document_id: DOC_ID,
          completed_at: '2027-01-16T09:00:00Z',
        }),
      ),
      http.post(`/api/v1/onboarding/joiners/${EMP_ID}/activate`, () =>
        HttpResponse.json({
          provisioning_request_id: '00000000-0000-0000-0000-000000000950',
          employee_id: EMP_ID,
          request_type: 'JOINER',
          roles_to_add: ['EMPLOYEE'],
          request_status: 'PENDING',
          requested_at: '2027-01-15T08:00:00Z',
        }),
      ),
      http.get('/api/v1/onboarding/probation/alerts', () =>
        HttpResponse.json([
          { employee_id: EMP_ID, employee_number: 'EMP-301', probation_end_date: '2027-07-15', window_stage: 'T_30' },
        ]),
      ),
      http.post(`/api/v1/onboarding/probation/${EMP_ID}/decide`, () =>
        HttpResponse.json({ lifecycle_event_id: EVENT_ID, event_type: 'CONFIRMATION', event_status: 'APPLIED' }),
      ),
    );

    const tpl = await createChecklistTemplate({
      checklist_type: 'ONBOARDING',
      items: [{ item_code: 'DOC_KYC', owner_role: 'HR_ADMIN', requires_evidence: true, due_offset_days: 5 }],
    });
    expect(tpl.template_id).toBe(TPL_ID);
    expect(await listChecklistTemplates({ checklist_type: 'ONBOARDING' })).toEqual([]);
    expect(await listChecklists({ employee_id: EMP_ID })).toEqual([]);
    expect((await completeChecklistItem(ITEM_ID, { item_status: 'DONE', evidence_document_id: DOC_ID })).item_status).toBe('DONE');
    expect((await activateJoiner(EMP_ID, { user_id: USER_ID, shared_roles_to_request: ['EMPLOYEE'] })).request_type).toBe('JOINER');
    expect((await listProbationAlerts())[0]?.window_stage).toBe('T_30');
    expect(
      (await decideProbation(EMP_ID, {
        action: 'CONFIRMATION',
        effective_date: '2027-07-15',
        reason: 'Successfully completed probation review',
      })).event_type,
    ).toBe('CONFIRMATION');
  });

  it('routes all /lifecycle mover and separation endpoints and propagates typed ApiError', async () => {
    server.use(
      http.post('/api/v1/lifecycle/events', () => HttpResponse.json(lifecycleFixture('PENDING_APPROVAL'), { status: 201 })),
      http.get('/api/v1/lifecycle/events', ({ request }) => {
        expect(new URL(request.url).searchParams.get('employee_id')).toBe(EMP_ID);
        return HttpResponse.json([]);
      }),
      http.post(`/api/v1/lifecycle/events/${EVENT_ID}/approvals/1`, () => HttpResponse.json(lifecycleFixture('APPROVED'))),
      http.post(`/api/v1/lifecycle/events/${EVENT_ID}/apply`, () => HttpResponse.json(lifecycleFixture('APPLIED'))),
      http.post('/api/v1/lifecycle/separations', () =>
        HttpResponse.json(separationFixture('PENDING', 'INITIATED'), { status: 201 }),
      ),
      http.get('/api/v1/lifecycle/separations', () => HttpResponse.json([])),
      http.get(`/api/v1/lifecycle/separations/${SEP_ID}`, () => HttpResponse.json(separationFixture('PENDING', 'INITIATED'))),
      http.post(`/api/v1/lifecycle/separations/${SEP_ID}/execute-exit`, () =>
        HttpResponse.json(
          { error: { code: 'CLEARANCE_INCOMPLETE', message: 'Clearance checklist has pending items.' } },
          { status: 409 },
        ),
      ),
      http.post(`/api/v1/lifecycle/separations/${SEP_ID}/fnf-status`, () =>
        HttpResponse.json(separationFixture('CALCULATED', 'EXITED')),
      ),
    );

    const ev = await createLifecycleEvent({
      employee_id: EMP_ID,
      event_type: 'TRANSFER',
      effective_date: '2026-12-01',
      to_values: { branch_id: BRANCH_ID },
      reason: 'Regional expansion',
    });
    expect(ev.arrears_required).toBe(true);
    expect(await listLifecycleEvents({ employee_id: EMP_ID })).toEqual([]);
    expect((await decideLifecycleStep(EVENT_ID, 1, { decision: 'APPROVED', reason: 'Concur' })).event_status).toBe('APPROVED');
    expect((await applyLifecycleEvent(EVENT_ID)).event_status).toBe('APPLIED');

    const sep = await initiateSeparation({
      employee_id: EMP_ID,
      separation_type: 'RESIGNATION',
      notice_date: '2026-12-01',
      last_working_day: '2026-12-31',
      reason: 'Personal relocation',
    });
    expect(sep.separation_status).toBe('INITIATED');
    expect(await listSeparations()).toEqual([]);
    expect((await getSeparation(SEP_ID)).separation_id).toBe(SEP_ID);

    await expect(executeLeaverExit(SEP_ID, { require_clearance_complete: true })).rejects.toMatchObject({
      status: 409,
      code: 'CLEARANCE_INCOMPLETE',
    } satisfies Partial<ApiError>);

    const fnf = await updateFnfStatus(SEP_ID, { fnf_status: 'CALCULATED' });
    expect(fnf.fnf_status).toBe('CALCULATED');
    expect(fnf.leaver_sla_within_1h).toBe(true);
  });
});
