import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { ApiError, setCsrf } from '../services/api';
import {
  acknowledgeSop,
  createExportJob,
  createKpi,
  expireStaleExportJobs,
  getExecutiveSummary,
  initiateReviewCycle,
  listAiInteractions,
  listExportJobs,
  listKpis,
  listPendingSops,
  listVisibleReviews,
  publishSop,
  queryWorkforceMetrics,
  recordKpiResult,
  refreshReportingProjections,
  sendAiChat,
  setEmployeeGoals,
  submitReview,
} from '../services/api/insights';
import { server } from './setup';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const KPI_ID = '00000000-0000-0000-0000-000000000201';
const SOP_ID = '00000000-0000-0000-0000-000000000301';
const DOC_ID = '00000000-0000-0000-0000-000000000401';
const REV_ID = '00000000-0000-0000-0000-000000000501';
const JOB_ID = '00000000-0000-0000-0000-000000000601';

describe('F6 Phase 1 — Typed Performance, Reporting & AI Assistant Adapters', () => {
  beforeEach(() => {
    setCsrf('test-csrf-f6');
  });

  it('routes all /performance endpoints cleanly', async () => {
    server.use(
      http.post('/api/v1/performance/kpis', () =>
        HttpResponse.json(
          { kpi_id: KPI_ID, company_id: COMP_ID, kpi_code: 'TAT_SLA', kpi_name: 'Onboarding TAT %', unit: 'PERCENT', owner_branch_id: BRANCH_ID, owner_department_id: null, target_value: '95.0000', valid_from: '2026-01-01', valid_until: null },
          { status: 201 },
        ),
      ),
      http.get('/api/v1/performance/kpis', () => HttpResponse.json([])),
      http.post('/api/v1/performance/kpi-results', () =>
        HttpResponse.json(
          { kpi_result_id: KPI_ID, kpi_id: KPI_ID, period_start: '2026-12-01', period_end: '2026-12-31', actual_value: '96.5000', source: 'MANUAL' },
          { status: 201 },
        ),
      ),
      http.post('/api/v1/performance/sops', () =>
        HttpResponse.json(
          { sop_publication_id: SOP_ID, document_id: DOC_ID, title: 'Branch Cash Handling v2', audience_json: { branch_ids: [BRANCH_ID] }, acknowledge_by: '2027-01-10', published_by_user_id: USER_ID },
          { status: 201 },
        ),
      ),
      http.get('/api/v1/performance/sops/pending', () => HttpResponse.json([])),
      http.post(`/api/v1/performance/sops/${SOP_ID}/acknowledge`, () =>
        HttpResponse.json({ acknowledgement_id: SOP_ID, sop_publication_id: SOP_ID, employee_id: EMP_ID, acknowledged_at: '2026-12-27T01:00:00Z' }, { status: 201 }),
      ),
      http.put('/api/v1/performance/goals', () =>
        HttpResponse.json([{ goal_id: KPI_ID, employee_id: EMP_ID, review_cycle_code: '2026-H2', goal_text: 'Complete audit cleanup', weight_pct: '100.00', kpi_id: KPI_ID }]),
      ),
      http.post('/api/v1/performance/reviews/initiate', () =>
        HttpResponse.json([{ review_id: REV_ID, employee_id: EMP_ID, review_cycle_code: '2026-H2', reviewer_employee_id: EMP_ID, reviewer_type: 'SELF', rating: null, comments: null, review_status: 'DRAFT' }], { status: 201 }),
      ),
      http.post(`/api/v1/performance/reviews/${REV_ID}/submit`, () =>
        HttpResponse.json({ review_id: REV_ID, employee_id: EMP_ID, review_cycle_code: '2026-H2', reviewer_employee_id: EMP_ID, reviewer_type: 'SELF', rating: 5, comments: 'Delivered all exit gates', review_status: 'SUBMITTED' }),
      ),
      http.get('/api/v1/performance/reviews', ({ request }) => {
        expect(new URL(request.url).searchParams.get('review_cycle_code')).toBe('2026-H2');
        return HttpResponse.json([]);
      }),
    );

    expect((await createKpi({ kpi_code: 'TAT_SLA', kpi_name: 'Onboarding TAT %', unit: 'PERCENT', target_value: 95, valid_from: '2026-01-01' })).kpi_code).toBe('TAT_SLA');
    expect(await listKpis()).toEqual([]);
    expect((await recordKpiResult({ kpi_id: KPI_ID, period_start: '2026-12-01', period_end: '2026-12-31', actual_value: 96.5 })).actual_value).toBe('96.5000');
    expect((await publishSop({ document_id: DOC_ID, title: 'Branch Cash Handling v2', audience: { branch_ids: [BRANCH_ID] } })).sop_publication_id).toBe(SOP_ID);
    expect(await listPendingSops()).toEqual([]);
    expect((await acknowledgeSop(SOP_ID)).employee_id).toBe(EMP_ID);
    expect((await setEmployeeGoals({ employee_id: EMP_ID, review_cycle_code: '2026-H2', goals: [{ goal_text: 'Complete audit cleanup', weight_pct: 100, kpi_id: KPI_ID }] }))[0]?.weight_pct).toBe('100.00');
    expect((await initiateReviewCycle({ employee_id: EMP_ID, review_cycle_code: '2026-H2' }))[0]?.reviewer_type).toBe('SELF');
    expect((await submitReview(REV_ID, { rating: 5, comments: 'Delivered all exit gates' })).review_status).toBe('SUBMITTED');
    expect(await listVisibleReviews({ review_cycle_code: '2026-H2' })).toEqual([]);
  });

  it('routes /reports and /ai endpoints cleanly and propagates PDP errors', async () => {
    server.use(
      http.post('/api/v1/reports/projections/refresh', () =>
        HttpResponse.json({ period_date: '2026-12-31', rows_written: 12, metrics_refreshed: ['HEADCOUNT'] }),
      ),
      http.post('/api/v1/reports/executive-summary', () =>
        HttpResponse.json({ from_date: '2026-12-01', to_date: '2026-12-31', branch_id: null, department_id: null, suppressed_metric_count: 1, metrics: [{ metric_code: 'HEADCOUNT', total_group_size: 42, total_value: '42', suppressed: false }] }),
      ),
      http.post('/api/v1/reports/metrics', () =>
        HttpResponse.json({ metric_code: 'HEADCOUNT', suppressed_slice_count: 0, items: [] }),
      ),
      http.get('/api/v1/reports/exports', () => HttpResponse.json([])),
      http.post('/api/v1/reports/exports', () =>
        HttpResponse.json(
          { export_job_id: JOB_ID, requested_by_user_id: USER_ID, report_code: 'HEADCOUNT', filters_json: { export_format: 'CSV' }, purpose: 'Board pack', is_unmasked: false, result_document_id: DOC_ID, expires_at: '2027-01-01T00:00:00Z', job_status: 'READY' },
          { status: 201 },
        ),
      ),
      http.post('/api/v1/reports/exports/expire-stale', () => HttpResponse.json({ expired_count: 2 })),
      http.post('/api/v1/ai/chat', () =>
        HttpResponse.json({ allowed: false, decision: 'DENY', reason_code: 'HIGH_IMPACT_ACTION', decision_id: 'dec-1', resolved_action: 'payroll.finalize', resolved_resources: {}, summary: 'Blocked by guardrail', sources: [], data: {}, guidance: 'Use Payroll screen.' }),
      ),
      http.get('/api/v1/ai/interactions', () =>
        HttpResponse.json([{ interaction_id: JOB_ID, user_id: USER_ID, session_ref: 'ui-hr-scr-15', prompt_redacted: 'Show headcount', resolved_action: 'hr.dashboard.view', resolved_resources: null, decision: 'ALLOW', reason_code: 'PDP_ALLOW', decision_ids: null, response_summary: 'Returned 42', created_at: '2026-12-27T01:00:00Z' }]),
      ),
    );

    expect((await refreshReportingProjections({ from_date: '2026-12-01', to_date: '2026-12-31' })).rows_written).toBe(12);
    expect((await getExecutiveSummary({ from_date: '2026-12-01', to_date: '2026-12-31' })).suppressed_metric_count).toBe(1);
    expect((await queryWorkforceMetrics({ metric_code: 'HEADCOUNT', from_date: '2026-12-01', to_date: '2026-12-31' })).items).toEqual([]);
    expect(await listExportJobs()).toEqual([]);
    expect((await createExportJob({ report_code: 'HEADCOUNT', from_date: '2026-12-01', to_date: '2026-12-31', purpose: 'Board pack' })).job_status).toBe('READY');
    expect((await expireStaleExportJobs()).expired_count).toBe(2);

    const chatRes = await sendAiChat({ prompt: 'Finalize December payroll' });
    expect(chatRes.allowed).toBe(false);
    expect(chatRes.reason_code).toBe('HIGH_IMPACT_ACTION');
    expect((await listAiInteractions())[0]?.decision).toBe('ALLOW');

    server.use(
      http.post('/api/v1/reports/metrics', () =>
        HttpResponse.json({ error: { code: 'SUPPRESSED_SMALL_GROUP', message: 'Range exceeds 366 days.' } }, { status: 422 }),
      ),
    );
    await expect(
      queryWorkforceMetrics({ metric_code: 'HEADCOUNT', from_date: '2025-01-01', to_date: '2026-12-31' }),
    ).rejects.toMatchObject({ status: 422, code: 'SUPPRESSED_SMALL_GROUP' } satisfies Partial<ApiError>);
  });
});
