import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { Card, Kpi, Loading, PageHead, Pill, Table } from '../components/ui';
import {
  buildTeamReportSummary,
  type TeamMemberSummaryRow,
  type TeamScheduleLeaveRow,
} from '../features/analytics/teamSummaryBuilder';
import { useI18n } from '../hooks/i18n';
import { ApiError, saveBlob } from '../services/api';
import { listEmployeeOptions } from '../services/api/employees';
import { listVisibleReviews } from '../services/api/insights';
import { listAttendanceRecords, listLeaveRequests, listRegularisations } from '../services/api/time';
import { fdate, sanitizeCsvCell, todayIST } from '../services/format';

function shiftDays(isoDate: string, delta: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function exportTeamCsv(from: string, to: string, members: readonly TeamMemberSummaryRow[]): void {
  const esc = (v: unknown) => `"${sanitizeCsvCell(v).replace(/"/g, '""')}"`;
  const headers = ['Code', 'Name', 'Status', 'Present Days', 'Half Days', 'Leave Days', 'Reviews'];
  const rows = members.map((m) => [
    m.code,
    m.name,
    m.status,
    m.presentDays,
    m.halfDays,
    m.leaveDays,
    m.reviewCount,
  ]);
  const csv = [headers, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
  saveBlob(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }), `team-report-${from}-to-${to}.csv`);
}

async function safeList<T>(fn: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fn();
  } catch (err: unknown) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      return [];
    }
    throw err;
  }
}

export function TeamReports() {
  const { t } = useI18n();
  const today = todayIST();
  const monthStart = `${today.slice(0, 7)}-01`;
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [search, setSearch] = useState('');

  const [empQ, attQ, regQ, leaveQ, revQ] = useQueries({
    queries: [
      { queryKey: ['api', 'team-reports', 'employees'], queryFn: () => safeList(() => listEmployeeOptions()) },
      { queryKey: ['api', 'team-reports', 'attendance', from, to], queryFn: () => safeList(() => listAttendanceRecords({ from_date: from, to_date: to })) },
      { queryKey: ['api', 'team-reports', 'regs'], queryFn: () => safeList(() => listRegularisations()) },
      { queryKey: ['api', 'team-reports', 'leaves'], queryFn: () => safeList(() => listLeaveRequests()) },
      { queryKey: ['api', 'team-reports', 'reviews'], queryFn: () => safeList(() => listVisibleReviews()) },
    ],
  });

  const isLoading = [empQ, attQ, regQ, leaveQ, revQ].some((q) => q.isLoading);
  const firstError = [empQ, attQ, regQ, leaveQ, revQ].find((q) => q.error)?.error;

  const summary = buildTeamReportSummary({
    employees: empQ.data ?? [],
    records: attQ.data ?? [],
    regularisations: regQ.data ?? [],
    leaves: leaveQ.data ?? [],
    reviews: revQ.data ?? [],
    from,
    to,
    today,
  });

  const term = search.trim().toLowerCase();
  const filteredMembers = summary.members.filter(
    (m) =>
      !term ||
      m.name.toLowerCase().includes(term) ||
      m.code.toLowerCase().includes(term) ||
      m.status.toLowerCase().includes(term),
  );

  return (
    <>
      <PageHead
        title={t('team.title', 'Team Reports & Schedule')}
        actions={
          summary.members.length > 0 ? (
            <button type="button" className="btn sm" onClick={() => exportTeamCsv(from, to, summary.members)}>
              Export CSV
            </button>
          ) : undefined
        }
      />

      <div className="filters">
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="sm muted">From</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="sm muted">To</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button type="button" className={`btn sm${from === monthStart && to === today ? ' primary' : ''}`} onClick={() => { setFrom(monthStart); setTo(today); }}>
          This month
        </button>
        <button type="button" className={`btn sm${from === shiftDays(today, -6) && to === today ? ' primary' : ''}`} onClick={() => { setFrom(shiftDays(today, -6)); setTo(today); }}>
          Last 7 days
        </button>
        <button type="button" className={`btn sm${from === shiftDays(today, -29) && to === today ? ' primary' : ''}`} onClick={() => { setFrom(shiftDays(today, -29)); setTo(today); }}>
          Last 30 days
        </button>
      </div>

      {firstError && (
        <div className="alert bad" role="alert">
          <b>Could not load team summary</b>
          <span>{firstError instanceof ApiError ? firstError.message : 'Retry loading team reports.'}</span>
        </div>
      )}

      {isLoading ? (
        <Loading skeleton />
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          <div className="kpis">
            <Kpi label="Team Members" value={summary.teamSize} to="/employees/profiles" />
            <Kpi label="Present Records" value={summary.presentCount} sub={`${summary.pendingRegCount} pending regularisations`} to="/attendance" />
            <Kpi label="Approved Leave Days" value={summary.approvedLeaveDays} sub={`${summary.pendingLeaveCount} pending requests`} to="/leave" />
            <Kpi label="Reviews in Scope" value={summary.reviewCount} to="/performance" />
          </div>

          <Card title="Upcoming 7-Day Approved Leaves">
            <Table<TeamScheduleLeaveRow>
              rows={[...summary.upcomingLeaves]}
              keyOf={(r) => r.leaveRequestId}
              empty="No approved team leaves in the next 7 days."
              cols={[
                { h: 'Employee', f: (r) => <>{r.employeeName} <span className="sm muted">{r.employeeCode}</span></> },
                { h: 'Status', f: (r) => <Pill>{r.status}</Pill> },
                { h: 'Dates', f: (r) => `${fdate(r.fromDate)} – ${fdate(r.toDate)}` },
              ]}
            />
          </Card>

          <Card
            title="Member Breakdown"
            actions={
              <input
                type="search"
                aria-label="Filter team members"
                placeholder="Search member or ID…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ minWidth: 200 }}
              />
            }
          >
            <Table<TeamMemberSummaryRow>
              rows={filteredMembers}
              keyOf={(r) => r.employeeId}
              empty={term ? 'No matching team members.' : 'No direct-report team members found.'}
              cols={[
                { h: 'ID', f: (r) => <span className="mono">{r.code}</span> },
                { h: 'Name', f: (r) => <Link to={`/employees/profiles/${r.employeeId}`}><b>{r.name}</b></Link> },
                { h: 'Status', f: (r) => <Pill>{r.status}</Pill> },
                { h: 'Present', k: 'presentDays', num: true },
                { h: 'Half Days', k: 'halfDays', num: true },
                { h: 'Leave Days', k: 'leaveDays', num: true },
                { h: 'Reviews', k: 'reviewCount', num: true },
              ]}
            />
          </Card>
        </div>
      )}
    </>
  );
}
