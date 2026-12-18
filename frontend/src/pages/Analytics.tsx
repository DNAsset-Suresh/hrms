import { useState } from 'react';
import { useGet } from '../hooks/data';
import { Async, Card, PageHead } from '../components/ui';
import { UsersIcon, WalletIcon } from '../components/Icons';
import {
  AreaLineChart,
  DonutChart,
  FunnelChart,
  GroupedBarChart,
  HorizontalBarChart,
} from '../features/analytics/AnalyticsCharts';
import { saveBlob } from '../services/api';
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
  const q = useGet<any>('/analytics');
  const [deptFilter, setDeptFilter] = useState('');

  return (
    <>
      <PageHead
        title="Analytics"
        desc=""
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
    </>
  );
}
