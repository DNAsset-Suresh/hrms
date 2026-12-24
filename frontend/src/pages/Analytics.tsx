import { useState, type FormEvent } from 'react';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { Async, Card, PageHead, Pill, Table, Tabs } from '../components/ui';
import { UsersIcon, WalletIcon } from '../components/Icons';
import {
  AreaLineChart,
  DonutChart,
  FunnelChart,
  GroupedBarChart,
  HorizontalBarChart,
} from '../features/analytics/AnalyticsCharts';
import { saveBlob } from '../services/api';
import {
  createExportJob,
  fetchExecutiveSummary,
  type ExecutiveMetricSummaryItem,
  type ExecutiveSummaryResponse,
  type ExportJobItem,
  type ReportingMetricCode,
} from '../services/hrmsApi';
import { fdate, fmonth, inr } from '../services/format';

function exportAnalyticsCsv(d: any) {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines: string[] = [
    ['Section', 'Label', 'Value 1', 'Value 2'].map(esc).join(','),
    ['Summary', 'Headcount', d.headcount, d.asOf].map(esc).join(','),
    ...(d.byDept || []).map(([k, v]: [string, number]) => ['By Department', k, v, ''].map(esc).join(',')),
    ...(d.byState || []).map(([k, v]: [string, number]) => ['By Work State', k, v, ''].map(esc).join(',')),
    ...(d.costByDept || []).map(([k, v]: [string, number]) => ['Annual CTC (INR)', k, Math.round(v / 100), ''].map(esc).join(',')),
    ...(d.joinExit || []).map((r: any) => ['Joiners & Exits', r.month, r.joiners, r.exits].map(esc).join(',')),
    ...(d.payrollTrend || []).map((r: any) => ['Payroll Trend (INR)', r.period, Math.round(r.gross / 100), Math.round(r.net / 100)].map(esc).join(',')),
  ];
  saveBlob(new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), `analytics-${d.asOf || 'report'}.csv`);
}

function shortMonth(isoMonth: string) {
  const [y, m] = isoMonth.split('-').map(Number);
  if (!y || !m) return isoMonth;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
}

export function Analytics() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'exec' | 'charts'>('exec');
  const q = useGet<any>(tab === 'charts' ? '/analytics' : null);
  const exportsQ = useGet<ExportJobItem[]>(tab === 'exec' ? '/reports/exports' : null);
  const [deptFilter, setDeptFilter] = useState('');

  const [fromDate, setFromDate] = useState('2026-01-01');
  const [toDate, setToDate] = useState('2026-12-31');
  const [execSummary, setExecSummary] = useState<ExecutiveSummaryResponse | null>(null);
  const [execError, setExecError] = useState('');
  const [execBusy, setExecBusy] = useState(false);

  const [exportMetric, setExportMetric] = useState<ReportingMetricCode>('HEADCOUNT');
  const [exportFormat, setExportFormat] = useState<'CSV' | 'XLSX'>('CSV');
  const [exportPurpose, setExportPurpose] = useState('');
  const [exportUnmasked, setExportUnmasked] = useState(false);
  const [exportMsg, setExportMsg] = useState('');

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

  const onRunSummary = async (e: FormEvent) => {
    e.preventDefault();
    setExecError('');
    if (!validateWindow()) return;
    setExecBusy(true);
    try {
      const res = await fetchExecutiveSummary({ from_date: fromDate, to_date: toDate });
      setExecSummary(res);
    } catch (err) {
      setExecError(err instanceof Error ? err.message : 'Failed to load executive summary.');
    } finally {
      setExecBusy(false);
    }
  };

  const onCreateExport = async (e: FormEvent) => {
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
    } catch (err) {
      setExecError(err instanceof Error ? err.message : 'Export request denied.');
    }
  };

  return (
    <>
      <PageHead
        title={t('rep.execTitle')}
        desc={t('rep.execDesc')}
        actions={
          q.data && (
            <div className="inline">
              <select
                aria-label="Highlight department"
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
              >
                <option value="">All departments</option>
                {(q.data.byDept || []).map(([name]: [string, number]) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <button type="button" className="btn sm" onClick={() => exportAnalyticsCsv(q.data)}>
                Export CSV
              </button>
            </div>
          )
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
          <Card title="Executive Rollup Filter (Max 366 Days, Group Size >= 5)">
            <form onSubmit={onRunSummary} className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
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
                <Table<ExecutiveMetricSummaryItem>
                  rows={execSummary.metrics}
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

          <Card title="Create Purpose-Logged Export Job (Masked by Default)">
            <form onSubmit={onCreateExport} className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div className="fld">
                <label htmlFor="exp-code">Metric Report</label>
                <select id="exp-code" value={exportMetric} onChange={(e) => setExportMetric(e.target.value as ReportingMetricCode)}>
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
                <select id="exp-fmt" value={exportFormat} onChange={(e) => setExportFormat(e.target.value as 'CSV' | 'XLSX')}>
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
                <label>
                  <input type="checkbox" checked={exportUnmasked} onChange={(e) => setExportUnmasked(e.target.checked)} /> Request unmasked (requires MFA + elevation)
                </label>
              </div>
              <button type="submit" className="btn primary">Queue Export</button>
            </form>
            {exportMsg && <div className="alert good" role="status" style={{ marginTop: 12 }}>{exportMsg}</div>}
            <div style={{ marginTop: 14 }}>
              <Async q={exportsQ}>
                {(jobs) => (
                  <Table<ExportJobItem>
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
        <Async q={q}>
        {(d) => {
          const totalCtc = (d.costByDept || []).reduce((s: number, x: any) => s + x[1], 0);
          const attendancePoints = (d.attendanceTrend || []).map((t: any) => ({
            date: t.date,
            label: fdate(t.date),
            pct: t.headcount ? Math.round((t.present / t.headcount) * 100) : 0,
            present: t.present,
            headcount: t.headcount,
          }));
          const joinExitGroups = (d.joinExit || []).map((r: any) => ({
            label: shortMonth(r.month),
            fullLabel: fmonth(r.month),
            a: r.joiners,
            b: r.exits,
          }));
          const payrollGroups = (d.payrollTrend || []).map((r: any) => ({
            label: shortMonth(r.period),
            fullLabel: fmonth(r.period),
            a: r.gross,
            b: r.net,
          }));

          return (
            <div className="stack">
              {/* Top Row: Workforce Overview */}
              <div className="analytics-kpis">
                <div className="analytics-kpi-card">
                  <div className="analytics-kpi-ic">
                    <UsersIcon size={22} />
                  </div>
                  <div>
                    <div className="analytics-kpi-lbl">Total Headcount</div>
                    <div className="analytics-kpi-val">{d.headcount}</div>
                    <div className="analytics-kpi-sub">as of {fdate(d.asOf)}</div>
                  </div>
                </div>
                <div className="analytics-kpi-card">
                  <div className="analytics-kpi-ic">
                    <WalletIcon size={22} />
                  </div>
                  <div>
                    <div className="analytics-kpi-lbl">Annual CTC</div>
                    <div className="analytics-kpi-val">{inr(totalCtc)}</div>
                    <div className="analytics-kpi-sub">effective today</div>
                  </div>
                </div>
              </div>

              {/* Charts Grid (3 cols desktop, 2 cols tablet/mobile) */}
              <div className="analytics-grid">
                <Card title="By department">
                  <HorizontalBarChart data={d.byDept || []} highlight={deptFilter || undefined} />
                </Card>
                <Card title="By work state">
                  <DonutChart data={d.byState || []} centerLabel="Employees" />
                </Card>
                <Card title="By tenure">
                  <DonutChart data={d.byTenure || []} centerLabel="Employees" />
                </Card>
                <Card title="By gender">
                  <DonutChart data={d.byGender || []} pie />
                </Card>
                <Card title="Annual CTC by department">
                  <HorizontalBarChart
                    data={d.costByDept || []}
                    fmt={(v) => inr(v)}
                    highlight={deptFilter || undefined}
                  />
                </Card>
                <Card title="Recruitment funnel (all candidates)">
                  <FunnelChart stages={d.funnel || []} />
                </Card>
                <Card title="Attendance trend, last 14 working days">
                  <AreaLineChart points={attendancePoints} />
                </Card>
                <Card title="Joiners and exits, last 6 months">
                  <GroupedBarChart
                    groups={joinExitGroups}
                    seriesA={{ name: 'Joiners', color: '#1c7a3a' }}
                    seriesB={{ name: 'Exits', color: '#b1261d' }}
                  />
                </Card>
                <Card title="Payroll trend (locked runs)">
                  <GroupedBarChart
                    groups={payrollGroups}
                    seriesA={{ name: 'Gross', color: '#2b5ab5' }}
                    seriesB={{ name: 'Net', color: '#a87928' }}
                    fmt={(v) => inr(v)}
                    empty="No locked payroll yet."
                  />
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
