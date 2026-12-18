import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Async, Card, Kpi, PageHead, Pill, Table } from '../components/ui';
import { useGet } from '../hooks/data';
import { saveBlob } from '../services/api';
import { fdate, todayIST } from '../services/format';

function shiftDays(isoDate: string, delta: number) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function exportTeamCsv(d: any) {
  const headers = ['Code', 'Name', 'Department', 'Designation', 'Status', 'Present Days', 'Half Days', 'Leave Days', 'Open Tasks', 'Completed Tasks', 'Work Reports'];
  const rows = (d.members || []).map((m: any) => [
    m.code,
    m.name,
    m.dept,
    m.designation,
    m.status,
    m.presentDays,
    m.halfDays,
    m.leaveDays,
    m.openTasks,
    m.completedTasks,
    m.workReports,
  ]);
  const csv = [headers, ...rows]
    .map((r) => r.map((v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  saveBlob(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }), `team-report-${d.from}-to-${d.to}.csv`);
}

export function TeamReports() {
  const today = todayIST();
  const monthStart = `${today.slice(0, 7)}-01`;
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [search, setSearch] = useState('');
  const q = useGet<any>(`/team/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);

  return (
    <>
      <PageHead
        title="Team Reports & Schedule"
        actions={q.data && <button type="button" className="btn sm" onClick={() => exportTeamCsv(q.data)}>Export CSV</button>}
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
      <Async q={q}>
        {(d) => {
          const term = search.trim().toLowerCase();
          const filteredMembers = (d.members || []).filter((m: any) =>
            !term ||
            String(m.name || '').toLowerCase().includes(term) ||
            String(m.code || '').toLowerCase().includes(term) ||
            String(m.designation || '').toLowerCase().includes(term),
          );
          return (
            <div style={{ display: 'grid', gap: 14 }}>
              <div className="kpis">
                <Kpi label="Team Members" value={d.teamSize} to="/employees/profiles" />
                <Kpi label="Present Records" value={d.attendance.present} sub={`${d.attendance.correctionsPending} pending corrections`} to="/attendance" />
                <Kpi label="Approved Leave Days" value={d.leave.totalDays} sub={`${d.leave.pending} pending requests`} to="/leave" />
                <Kpi label="Tasks Completed" value={d.tasks.completed} sub={`${d.tasks.open + d.tasks.inProgress} active · ${d.tasks.overdue} overdue`} to="/tasks" />
                <Kpi label="Work Reports" value={d.workReports.progressCount + d.workReports.issueCount} sub={`${d.workReports.openBlockers} open blockers`} to="/work-reports" />
              </div>

              <div className="grid">
                <Card title="Upcoming 7-Day Team Leaves">
                  <Table
                    rows={d.schedule.leaves || []}
                    empty="No approved team leaves in the next 7 days."
                    cols={[
                      { h: 'Employee', f: (r: any) => <>{r.employeeName} <span className="sm muted">{r.employeeCode}</span></> },
                      { h: 'Type', k: 'type' },
                      { h: 'Dates', f: (r: any) => `${fdate(r.from)} – ${fdate(r.to)}` },
                    ]}
                  />
                </Card>
                <Card title="Upcoming Holidays (7 Days)">
                  <Table
                    rows={d.schedule.holidays || []}
                    empty="No holidays in the next 7 days."
                    cols={[
                      { h: 'Date', f: (r: any) => fdate(r.date) },
                      { h: 'Holiday', k: 'name' },
                    ]}
                  />
                </Card>
              </div>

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
                <Table
                  rows={filteredMembers}
                  empty={term ? 'No matching team members.' : 'No direct-report team members found.'}
                  cols={[
                    { h: 'ID', f: (r: any) => <span className="mono">{r.code}</span> },
                    { h: 'Name', f: (r: any) => (r.id ? <Link to={`/employees/profiles/${r.id}`}><b>{r.name}</b></Link> : r.name) },
                    { h: 'Designation', k: 'designation' },
                    { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
                    { h: 'Present', k: 'presentDays', num: true },
                    { h: 'Half Days', k: 'halfDays', num: true },
                    { h: 'Leave Days', k: 'leaveDays', num: true },
                    { h: 'Open Tasks', k: 'openTasks', num: true },
                    { h: 'Completed', k: 'completedTasks', num: true },
                    { h: 'Reports', k: 'workReports', num: true },
                  ]}
                />
              </Card>
            </div>
          );
        }}
      </Async>
    </>
  );
}
