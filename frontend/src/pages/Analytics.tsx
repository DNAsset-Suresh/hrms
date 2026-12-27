import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Async, Card, PageHead, Pill, Table, Tabs, useToast } from '../components/ui';
import { UsersIcon } from '../components/Icons';
import { DonutChart, HorizontalBarChart } from '../features/analytics/AnalyticsCharts';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { ApiError, saveBlob } from '../services/api';
import {
  createExportJob,
  expireStaleExportJobs,
  getExecutiveSummary,
  queryWorkforceMetrics,
  refreshReportingProjections,
  type ExecutiveMetricSummary,
  type ExecutiveSummaryResponse,
  type ExportFormat,
  type ExportJobOut,
  type MetricCode,
  type ReportingSliceOut,
} from '../services/api/insights';
import type { BranchOut, DepartmentOut } from '../services/api/org';
import { fdate, sanitizeCsvCell } from '../services/format';

function sliceValue(slice: ReportingSliceOut): number {
  const raw = slice.metric_value ?? slice.value ?? slice.group_size ?? 0;
  return Number(raw) || 0;
}

function aggregateLabelSeries(
  items: readonly ReportingSliceOut[],
  resolveLabel: (slice: ReportingSliceOut) => string,
): [string, number][] {
  const totals = new Map<string, number>();
  for (const item of items) {
    const label = resolveLabel(item);
    totals.set(label, (totals.get(label) ?? 0) + sliceValue(item));
  }
  return Array.from(totals.entries()).sort((a, b) => b[1] - a[1]);
}

function exportBreakdownCsv(
  fromDate: string,
  toDate: string,
  byBranch: readonly (readonly [string, number])[],
  byDept: readonly (readonly [string, number])[],
): void {
  const esc = (v: unknown) => `"${sanitizeCsvCell(v).replace(/"/g, '""')}"`;
  const lines = [
    ['Section', 'Scope', 'Headcount'].map(esc).join(','),
    ...byBranch.map(([k, v]) => ['By Branch', k, v].map(esc).join(',')),
    ...byDept.map(([k, v]) => ['By Department', k, v].map(esc).join(',')),
  ];
  saveBlob(new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' }), `analytics-${fromDate}-to-${toDate}.csv`);
}

export function Analytics() {
  const { t } = useI18n();
  const toast = useToast();
  const [tab, setTab] = useState<'exec' | 'charts'>('exec');
  const [fromDate, setFromDate] = useState('2026-01-01');
  const [toDate, setToDate] = useState('2026-12-31');
  const [execSummary, setExecSummary] = useState<ExecutiveSummaryResponse | null>(null);
  const [execError, setExecError] = useState('');
  const [execBusy, setExecBusy] = useState(false);

  const [exportMetric, setExportMetric] = useState<MetricCode>('HEADCOUNT');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('CSV');
  const [exportPurpose, setExportPurpose] = useState('');
  const [exportUnmasked, setExportUnmasked] = useState(false);
  const [exportMsg, setExportMsg] = useState('');

  const exportsQ = useGet<ExportJobOut[]>(tab === 'exec' ? '/reports/exports' : null);
  const branchesQ = useGet<BranchOut[]>(tab === 'charts' ? '/org/branches' : null);
  const deptsQ = useGet<DepartmentOut[]>(tab === 'charts' ? '/org/departments' : null);

  const breakdownQ = useQuery({
    queryKey: ['api', 'reports', 'charts', fromDate, toDate],
    enabled: tab === 'charts',
    queryFn: async () => {
      const [branchRes, deptRes] = await Promise.all([
        queryWorkforceMetrics({ metric_code: 'HEADCOUNT', from_date: fromDate, to_date: toDate, dimensions: ['branch'], consolidated: true }),
        queryWorkforceMetrics({ metric_code: 'HEADCOUNT', from_date: fromDate, to_date: toDate, dimensions: ['department'], consolidated: true }),
      ]);
      return { branchRes, deptRes };
    },
  });

  const validateWindow = (): boolean => {
    const start = new Date(fromDate);
    const end = new Date(toDate);
    const diffDays = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
    if (Number.isNaN(diffDays) || diffDays < 0 || diffDays > 366) {
      setExecError('Reporting window must be valid and <= 366 days (HR-FR-050).');
      return false;
    }
    return true;
  };

  const onRunSummary = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setExecError('');
    if (!validateWindow()) return;
    setExecBusy(true);
    try {
      const res = await getExecutiveSummary({ from_date: fromDate, to_date: toDate });
      setExecSummary(res);
    } catch (err: unknown) {
      setExecError(err instanceof ApiError ? err.message : 'Failed to load executive summary.');
    } finally {
      setExecBusy(false);
    }
  };

  const onRefreshProjections = async () => {
    setExecError('');
    if (!validateWindow()) return;
    try {
      const res = await refreshReportingProjections({ from_date: fromDate, to_date: toDate });
      toast(`Refreshed ${res.rows_written} projection row(s)`);
    } catch (err: unknown) {
      setExecError(err instanceof ApiError ? err.message : 'Could not refresh reporting projections.');
    }
  };

  const onCreateExport = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setExecError('');
    setExportMsg('');
    if (!validateWindow()) return;
    if (exportPurpose.trim().length < 3) {
      setExecError('Export purpose (>= 3 chars) is mandatory (HR-FR-052).');
      return;
    }
    try {
      const job = await createExportJob({
        report_code: exportMetric,
        export_format: exportFormat,
        from_date: fromDate,
        to_date: toDate,
        dimensions: ['branch'],
        purpose: exportPurpose.trim(),
        is_unmasked: exportUnmasked,
      });
      setExportMsg(`Export job ${job.export_job_id} queued (${job.is_unmasked ? 'Unmasked' : 'Masked'}).`);
      setExportPurpose('');
      await exportsQ.refetch();
    } catch (err: unknown) {
      setExecError(err instanceof ApiError ? err.message : 'Export request denied.');
    }
  };

  const onExpireStale = async () => {
    try {
      const res = await expireStaleExportJobs();
      toast(`Expired ${res.expired_count} stale export(s)`);
      await exportsQ.refetch();
    } catch (err: unknown) {
      setExecError(err instanceof ApiError ? err.message : 'Failed to expire stale exports.');
    }
  };

  const branches = branchesQ.data ?? [];
  const depts = deptsQ.data ?? [];
  const branchSeries = breakdownQ.data
    ? aggregateLabelSeries(breakdownQ.data.branchRes.items, (s) => branches.find((b) => b.branch_id === s.branch_id)?.branch_name ?? s.branch_id ?? 'Unassigned')
    : [];
  const deptSeries = breakdownQ.data
    ? aggregateLabelSeries(breakdownQ.data.deptRes.items, (s) => depts.find((d) => d.department_id === s.department_id)?.department_name ?? s.department_id ?? 'Unassigned')
    : [];

  return (
    <>
      <PageHead
        title={t('rep.execTitle')}
        desc={t('rep.execDesc')}
        actions={
          tab === 'charts' && breakdownQ.data ? (
            <button type="button" className="btn sm" onClick={() => exportBreakdownCsv(fromDate, toDate, branchSeries, deptSeries)}>
              Export CSV
            </button>
          ) : undefined
        }
      />
      <Tabs
        tabs={[
          ['exec', 'Executive Rollups & Exports (HR-SCR-16)'],
          ['charts', 'Visual Breakdown (Charts)'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'exec' && (
        <div className="stack">
          <Card
            title="Executive Rollup Filter (Max 366 Days, Group Size >= 5)"
            actions={
              <button type="button" className="btn sm" onClick={() => void onRefreshProjections()}>
                Refresh Projections
              </button>
            }
          >
            <form onSubmit={(e) => void onRunSummary(e)} className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div className="fld">
                <label htmlFor="rep-from">From Date</label>
                <input id="rep-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} required />
              </div>
              <div className="fld">
                <label htmlFor="rep-to">To Date</label>
                <input id="rep-to" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} required />
              </div>
              <button type="submit" className="btn primary" disabled={execBusy}>
                {execBusy ? 'Querying…' : 'Query Consolidated Rollups'}
              </button>
            </form>

            {execError && <div className="alert bad" role="alert" style={{ marginTop: 12 }}>{execError}</div>}
            {execSummary && (
              <div style={{ marginTop: 14 }}>
                {execSummary.suppressed_metric_count > 0 && (
                  <div className="alert warn" role="status" style={{ marginBottom: 10 }}>
                    {execSummary.suppressed_metric_count} metric slice(s) suppressed because underlying group size is below 5 (HR-FR-051).
                  </div>
                )}
                <Table<ExecutiveMetricSummary>
                  rows={[...execSummary.metrics]}
                  keyOf={(r) => r.metric_code}
                  empty="No projections generated in window yet."
                  cols={[
                    { h: 'Metric', k: 'metric_code' },
                    { h: 'Group Size', f: (r) => String(r.total_group_size), num: true },
                    { h: 'Consolidated Value', f: (r) => (r.suppressed ? 'Suppressed (<5)' : r.total_value ?? '0'), num: true },
                    { h: 'Status', f: (r) => <Pill kind={r.suppressed ? 'warn' : 'good'}>{r.suppressed ? 'SUPPRESSED' : 'VISIBLE'}</Pill> },
                  ]}
                />
              </div>
            )}
          </Card>

          <Card
            title="Create Purpose-Logged Export Job (Masked by Default)"
            actions={
              <button type="button" className="btn sm ghost" onClick={() => void onExpireStale()}>
                Expire Stale
              </button>
            }
          >
            <form onSubmit={(e) => void onCreateExport(e)} className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div className="fld">
                <label htmlFor="exp-code">Metric Report</label>
                <select id="exp-code" value={exportMetric} onChange={(e) => setExportMetric(e.target.value as MetricCode)}>
                  <option value="HEADCOUNT">HEADCOUNT</option>
                  <option value="JOINERS">JOINERS</option>
                  <option value="LEAVERS">LEAVERS</option>
                  <option value="ATTENDANCE_EXCEPTIONS">ATTENDANCE_EXCEPTIONS</option>
                  <option value="LEAVE_UTILISATION">LEAVE_UTILISATION</option>
                  <option value="PAYROLL_COST">PAYROLL_COST (CFO/Payroll Only)</option>
                  <option value="EXPENSE_TOTAL">EXPENSE_TOTAL</option>
                </select>
              </div>
              <div className="fld">
                <label htmlFor="exp-fmt">Format</label>
                <select id="exp-fmt" value={exportFormat} onChange={(e) => setExportFormat(e.target.value as ExportFormat)}>
                  <option value="CSV">CSV</option>
                  <option value="XLSX">XLSX</option>
                </select>
              </div>
              <div className="fld" style={{ minWidth: 260 }}>
                <label htmlFor="exp-purpose">Business Purpose (Mandatory)</label>
                <input
                  id="exp-purpose"
                  value={exportPurpose}
                  onChange={(e) => setExportPurpose(e.target.value)}
                  minLength={3}
                  required
                  placeholder="Quarterly Board review / audit"
                />
              </div>
              <div className="fld">
                <label htmlFor="exp-unmasked">
                  <input id="exp-unmasked" type="checkbox" checked={exportUnmasked} onChange={(e) => setExportUnmasked(e.target.checked)} /> Request unmasked (requires MFA + elevation)
                </label>
              </div>
              <button type="submit" className="btn primary">Queue Export</button>
            </form>
            {exportMsg && <div className="alert good" role="status" style={{ marginTop: 12 }}>{exportMsg}</div>}
            <div style={{ marginTop: 14 }}>
              <Async q={exportsQ}>
                {(jobs) => (
                  <Table<ExportJobOut>
                    rows={jobs}
                    keyOf={(j) => j.export_job_id}
                    empty="No export jobs queued yet."
                    cols={[
                      { h: 'Report', k: 'report_code' },
                      { h: 'Purpose', k: 'purpose' },
                      { h: 'Masking', f: (j) => <Pill kind={j.is_unmasked ? 'warn' : 'good'}>{j.is_unmasked ? 'UNMASKED' : 'MASKED'}</Pill> },
                      { h: 'Status', f: (j) => <Pill>{j.job_status}</Pill> },
                      { h: 'Expires At', f: (j) => (j.expires_at ? fdate(j.expires_at) : '—') },
                    ]}
                  />
                )}
              </Async>
            </div>
          </Card>
        </div>
      )}

      {tab === 'charts' && (
        <Async q={breakdownQ}>
          {({ branchRes, deptRes }) => {
            const totalHeadcount = branchSeries.reduce((s, [, v]) => s + v, 0);
            const suppressedSlices = branchRes.suppressed_slice_count + deptRes.suppressed_slice_count;
            return (
              <div className="stack">
                {suppressedSlices > 0 && (
                  <div className="alert warn" role="status">
                    {suppressedSlices} dimension slice(s) suppressed under k-anonymity (&lt; 5 employees).
                  </div>
                )}
                <div className="analytics-kpis">
                  <div className="analytics-kpi-card">
                    <div className="analytics-kpi-ic"><UsersIcon size={22} /></div>
                    <div>
                      <div className="analytics-kpi-lbl">Visible Workforce Slices Total</div>
                      <div className="analytics-kpi-val">{totalHeadcount}</div>
                      <div className="analytics-kpi-sub">{fromDate} to {toDate}</div>
                    </div>
                  </div>
                </div>
                <div className="analytics-grid">
                  <Card title="Headcount by Branch">
                    <HorizontalBarChart data={branchSeries} />
                  </Card>
                  <Card title="Headcount by Department">
                    <DonutChart data={deptSeries} centerLabel="Workforce" />
                  </Card>
                </div>
              </div>
            );
          }}
        </Async>
      )}
    </>
  );
}
