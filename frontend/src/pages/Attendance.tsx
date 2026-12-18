import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Async, Card, Confirm, FormModal, Kpi, PageHead, Pill, Table, Tabs } from '../components/ui';
import { AttendanceCalendar } from '../features/attendance/AttendanceCalendar';
import { AttendanceLocationModal, type GpsAttendanceDetail } from '../features/attendance/AttendanceLocationModal';
import { PunchCard } from '../features/attendance/PunchCard';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useEmployeeOptions, useSettings, useWorkLocationOptions } from '../hooks/options';
import { post, put } from '../services/api';
import { fdate, todayIST } from '../services/format';
import { formatCoords } from '../services/gps';

function MyGpsHistory({ onSelect }: { onSelect: (detail: GpsAttendanceDetail) => void }) {
  const q = useGet<any>('/attendance/my?limit=6');
  return (
    <Card title="Recent GPS check-ins">
      <Async q={q}>
        {(d) => (
          <>
            {d.assignedWorkLocation && (
              <p className="sm muted">
                Assigned work location: <b>{d.assignedWorkLocation.name}</b> ({d.assignedWorkLocation.radiusMeters}m radius) · {d.assignedWorkLocation.address}
              </p>
            )}
            <div className="gps-hist-tbl">
              <Table
                rows={d.items || []}
                keyOf={(r: any) => r.id}
                empty="No attendance records yet."
                cols={[
                  { h: 'Date', f: (r: any) => <span className="nowrap">{fdate(r.date)}</span> },
                  { h: 'Times', f: (r: any) => <span className="nowrap">{`${r.inTime || '—'} – ${r.outTime || '—'}`}</span> },
                  {
                    h: 'Office',
                    f: (r: any) => (
                      <span className="gps-office-name" title={r.workLocationSnapshot?.name || ''}>
                        {r.workLocationSnapshot?.name || '—'}
                      </span>
                    ),
                  },
                  { h: 'Distance', f: (r: any) => (typeof r.distanceMeters === 'number' ? `${r.distanceMeters} m` : '—'), num: true },
                  { h: 'GPS status', f: (r: any) => <Pill>{r.gpsStatus || 'Not Required'}</Pill> },
                  {
                    h: 'Review',
                    f: (r: any) =>
                      r.gpsReview?.status && r.gpsReview.status !== 'None' ? <Pill>{r.gpsReview.status}</Pill> : <span className="muted">—</span>,
                  },
                  {
                    h: '',
                    f: (r: any) => (
                      <button type="button" className="btn sm" onClick={() => onSelect({ ...r, employee: d.employee })}>
                        Details
                      </button>
                    ),
                  },
                ]}
              />
            </div>
          </>
        )}
      </Async>
    </Card>
  );
}

export function Attendance() {
  const me = useMe();
  const role = me.user.role;
  const [tab, setTab] = useState<'mine' | 'team' | 'gps' | 'register' | 'corrections'>(me.employee ? 'mine' : 'team');
  const [date, setDate] = useState(todayIST());
  const [teamDept, setTeamDept] = useState('');
  const [teamSearch, setTeamSearch] = useState('');
  const [empDept, setEmpDept] = useState('');
  const [emp, setEmp] = useState('');
  const [gpsDate, setGpsDate] = useState('');
  const [gpsStatus, setGpsStatus] = useState('All');
  const [reviewStatus, setReviewStatus] = useState('All');
  const [workLocId, setWorkLocId] = useState('');
  const [gpsSearch, setGpsSearch] = useState('');
  const [gpsPage, setGpsPage] = useState(1);

  const settings = useSettings();
  const { items: empItems } = useEmployeeOptions(role !== 'employee');
  const { opts: locOpts } = useWorkLocationOptions(role !== 'employee');

  const filteredEmpOpts = useMemo(() => {
    const list = empDept ? empItems.filter((e) => e.dept === empDept) : empItems;
    return [['', 'Choose employee…'] as [string, string], ...list.map((e) => [e.id, `${e.name} (${e.code})`] as [string, string])];
  }, [empItems, empDept]);

  const daily = useGet<any>(tab === 'team' ? `/attendance/daily?date=${date}` : null);
  const corr = useGet<any>(tab === 'corrections' ? `/attendance/corrections${role === 'employee' ? '?mine=1' : ''}` : null);

  const gpsParams = new URLSearchParams({
    page: String(gpsPage),
    limit: '25',
    ...(gpsDate ? { date: gpsDate } : {}),
    ...(gpsStatus !== 'All' ? { gpsStatus } : {}),
    ...(reviewStatus !== 'All' ? { reviewStatus } : {}),
    ...(workLocId ? { workLocationId: workLocId } : {}),
    ...(gpsSearch.trim() ? { q: gpsSearch.trim() } : {}),
  });
  const gpsList = useGet<any>(tab === 'gps' && role !== 'employee' ? `/attendance/locations?${gpsParams.toString()}` : null);

  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const tabs: ['mine' | 'team' | 'gps' | 'register' | 'corrections', string][] = [];
  if (me.employee) tabs.push(['mine', 'My attendance']);
  if (role !== 'employee') tabs.push(['team', 'Daily register'], ['gps', 'GPS monitoring'], ['register', 'Employee calendar']);
  tabs.push(['corrections', 'Corrections']);

  return (
    <>
      <PageHead
        title="Employee Attendance"
        actions={
          <>
            {role === 'hr' && <Link className="btn" to="/work-locations">Work locations</Link>}
            {me.employee && <button className="btn" onClick={() => open({ kind: 'correction' })}>Request correction</button>}
          </>
        }
      />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />

      {tab === 'mine' && (
        <>
          <div className="att-top-grid">
            <PunchCard />
            <MyGpsHistory onSelect={(detail) => open({ kind: 'location', detail })} />
          </div>
          <AttendanceCalendar
            canRequestCorrection
            onRequestCorrection={(d) => open({ kind: 'correction', date: d })}
            onSelectLocation={(detail) => open({ kind: 'location', detail })}
          />
        </>
      )}

      {tab === 'team' && (
        <Card
          title="Daily register"
          actions={
            <div className="inline">
              <select aria-label="Department" value={teamDept} onChange={(e) => setTeamDept(e.target.value)}>
                <option value="">All departments</option>
                {(settings.data?.departments || []).map((d: string) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
              <input
                type="search"
                placeholder="Search employee…"
                aria-label="Search daily register"
                value={teamSearch}
                onChange={(e) => setTeamSearch(e.target.value)}
              />
              <input type="date" aria-label="Date" value={date} max={todayIST()} onChange={(e) => setDate(e.target.value)} />
            </div>
          }
        >
          <Async q={daily}>
            {(d) => {
              const allRows = (d.rows || []) as any[];
              const rows = allRows.filter((r) => {
                if (teamDept && r.dept !== teamDept) return false;
                if (teamSearch.trim()) {
                  const q = teamSearch.trim().toLowerCase();
                  if (!r.name.toLowerCase().includes(q) && !r.code.toLowerCase().includes(q)) return false;
                }
                return true;
              });
              const presentCnt = rows.filter((r) => r.status === 'Present' || r.status === 'Half-day').length;
              const absentCnt = rows.filter((r) => r.status === 'Absent' || r.status === 'Missing').length;
              const lateCnt = rows.filter((r) => r.inTime && r.inTime > '09:30').length;
              const gpsExCnt = rows.filter((r) => r.gpsStatus === 'Outside Radius' || r.gpsStatus === 'Flagged').length;

              return (
                <>
                  {(d.holiday || d.weekend) && <div className="alert info">{d.holiday ? `Holiday: ${d.holiday}` : 'Weekend'}</div>}
                  <div className="kpis">
                    <Kpi label="Present / Half" value={presentCnt} />
                    <Kpi label="Absent" value={absentCnt} />
                    <Kpi label="Late arrivals" value={lateCnt} sub="after 09:30" />
                    <Kpi label="GPS exceptions" value={gpsExCnt} />
                  </div>
                  <Table
                    cols={[
                      { h: 'Employee', f: (r: any) => <>{r.name} <span className="muted sm">{r.code}</span></> },
                      { h: 'Department', k: 'dept' },
                      { h: 'Status', f: (r: any) => <Pill>{r.status === 'Missing' ? 'Absent' : r.status}</Pill> },
                      { h: 'Check in', k: 'inTime' },
                      { h: 'Check out', k: 'outTime' },
                      { h: 'Mode', k: 'mode' },
                      {
                        h: 'GPS',
                        f: (r: any) =>
                          r.gpsStatus ? (
                            <span className="row sm">
                              <Pill>{r.gpsStatus}</Pill>
                              {typeof r.distanceMeters === 'number' && <span className="muted">{r.distanceMeters}m</span>}
                            </span>
                          ) : (
                            ''
                          ),
                      },
                      ...(role === 'hr' ? [{ h: '', f: (r: any) => <button className="btn sm" onClick={() => open({ kind: 'hr', row: r, date: d.date })}>Set</button> }] : []),
                    ]}
                    rows={rows}
                    keyOf={(r: any) => r.employeeId}
                  />
                </>
              );
            }}
          </Async>
        </Card>
      )}

      {tab === 'gps' && role !== 'employee' && (
        <>
          <div className="filters">
            <input
              type="search"
              placeholder="Search employee name, code, dept"
              aria-label="Search GPS attendance"
              value={gpsSearch}
              onChange={(e) => { setGpsSearch(e.target.value); setGpsPage(1); }}
            />
            <input
              type="date"
              aria-label="Filter by date"
              value={gpsDate}
              max={todayIST()}
              onChange={(e) => { setGpsDate(e.target.value); setGpsPage(1); }}
            />
            <select aria-label="GPS verification status" value={gpsStatus} onChange={(e) => { setGpsStatus(e.target.value); setGpsPage(1); }}>
              <option value="All">All GPS statuses</option>
              <option value="Outside Radius">Outside Radius</option>
              <option value="Flagged">Flagged</option>
              <option value="Verified">Verified</option>
              <option value="Unavailable">Unavailable</option>
              <option value="Not Required">Not Required</option>
            </select>
            <select aria-label="HR review status" value={reviewStatus} onChange={(e) => { setReviewStatus(e.target.value); setGpsPage(1); }}>
              <option value="All">All review states</option>
              <option value="Pending">Pending review</option>
              <option value="Approved">Approved</option>
              <option value="Rejected">Rejected</option>
              <option value="None">No exception</option>
            </select>
            <select aria-label="Work location" value={workLocId} onChange={(e) => { setWorkLocId(e.target.value); setGpsPage(1); }}>
              {locOpts('All locations').map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {(gpsDate || gpsStatus !== 'All' || reviewStatus !== 'All' || workLocId || gpsSearch) && (
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => {
                  setGpsDate('');
                  setGpsStatus('All');
                  setReviewStatus('All');
                  setWorkLocId('');
                  setGpsSearch('');
                  setGpsPage(1);
                }}
              >
                Reset
              </button>
            )}
          </div>

          <Async q={gpsList}>
            {(d) => (
              <>
                <div className="kpis">
                  <Kpi label="Total records" value={d.summary?.total ?? 0} />
                  <Kpi label="Verified" value={d.summary?.verified ?? 0} />
                  <Kpi label="Outside radius" value={d.summary?.outsideRadius ?? 0} />
                  <Kpi label="Flagged" value={d.summary?.flagged ?? 0} />
                  <Kpi label="Pending HR review" value={d.summary?.pendingReview ?? 0} />
                </div>
                <Card
                  title="GPS attendance monitoring"
                  actions={role === 'hr' && <Link className="btn sm" to="/work-locations">Manage offices</Link>}
                >
                  <Table
                    rows={d.items || []}
                    keyOf={(r: any) => r.id}
                    empty="No GPS attendance records match these filters."
                    cols={[
                      {
                        h: 'Employee',
                        f: (r: any) => (
                          <>
                            <b>{r.employee?.name || 'Employee'}</b>
                            <div className="sm muted">{r.employee?.code} · {r.employee?.dept}</div>
                          </>
                        ),
                      },
                      { h: 'Date', f: (r: any) => <span className="nowrap">{fdate(r.date)}</span> },
                      { h: 'Times', f: (r: any) => <span className="nowrap">{`${r.inTime || '—'} – ${r.outTime || '—'}`}</span> },
                      { h: 'Work location', f: (r: any) => r.workLocationSnapshot?.name || <span className="muted">—</span> },
                      {
                        h: 'In coordinates',
                        f: (r: any) => (
                          <span className="mono sm">
                            {formatCoords(r.inLocation?.latitude, r.inLocation?.longitude)}
                          </span>
                        ),
                      },
                      {
                        h: 'Distance',
                        f: (r: any) =>
                          typeof r.distanceMeters === 'number'
                            ? `${r.distanceMeters} m${r.workLocationSnapshot?.radiusMeters ? ` / ${r.workLocationSnapshot.radiusMeters}m` : ''}`
                            : '—',
                        num: true,
                      },
                      { h: 'Accuracy', f: (r: any) => (typeof r.gpsAccuracyMeters === 'number' ? `±${Math.round(r.gpsAccuracyMeters)}m` : '—'), num: true },
                      { h: 'GPS status', f: (r: any) => <Pill>{r.gpsStatus}</Pill> },
                      {
                        h: 'Review',
                        f: (r: any) =>
                          r.gpsReview?.status && r.gpsReview.status !== 'None' ? (
                            <Pill kind={r.gpsReview.status === 'Approved' ? 'good' : r.gpsReview.status === 'Rejected' ? 'bad' : 'warn'}>
                              {r.gpsReview.status}
                            </Pill>
                          ) : (
                            <span className="muted">—</span>
                          ),
                      },
                      {
                        h: '',
                        f: (r: any) => (
                          <button type="button" className="btn sm" onClick={() => open({ kind: 'location', detail: r })}>
                            Details
                          </button>
                        ),
                      },
                    ]}
                  />
                  <div className="pager">
                    <span className="sm muted">{d.total} total</span>
                    <button className="btn sm" disabled={gpsPage <= 1} onClick={() => setGpsPage(gpsPage - 1)}>Previous</button>
                    <span className="sm">Page {gpsPage} of {Math.max(1, Math.ceil((d.total || 0) / (d.limit || 25)))}</span>
                    <button className="btn sm" disabled={gpsPage * (d.limit || 25) >= (d.total || 0)} onClick={() => setGpsPage(gpsPage + 1)}>Next</button>
                  </div>
                </Card>
              </>
            )}
          </Async>
        </>
      )}

      {tab === 'register' && role !== 'employee' && (
        <>
          <div className="filters">
            <label className="inline">
              Department
              <select
                value={empDept}
                onChange={(e) => { setEmpDept(e.target.value); setEmp(''); }}
              >
                <option value="">All departments</option>
                {(settings.data?.departments || []).map((d: string) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </label>
            <label className="inline">
              Employee
              <select value={emp} onChange={(e) => setEmp(e.target.value)}>
                {filteredEmpOpts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          </div>
          {emp ? (
            <AttendanceCalendar
              employeeId={emp}
              onSelectLocation={(detail) => open({ kind: 'location', detail })}
            />
          ) : (
            <div className="empty">Choose an employee above to view their monthly attendance calendar and date details.</div>
          )}
        </>
      )}

      {tab === 'corrections' && (
        <Card title="Attendance corrections">
          <Async q={corr}>
            {(d) => (
              <Table
                cols={[
                  { h: 'Employee', f: (r: any) => r.employeeId?.name },
                  { h: 'Date', f: (r: any) => fdate(r.date) },
                  { h: 'Times', f: (r: any) => `${r.inTime}–${r.outTime}` },
                  { h: 'Mode', k: 'mode' },
                  { h: 'Reason', k: 'reason' },
                  { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
                  {
                    h: '', f: (r: any) => r.status === 'Pending' && (String(r.employeeId?._id) === me.employee?.id
                      ? <button className="btn sm" onClick={() => act(() => post(`/attendance/corrections/${r._id}/cancel`), 'Correction withdrawn')}>Withdraw</button>
                      : <><button className="btn sm" onClick={() => act(() => post(`/attendance/corrections/${r._id}/approve`), 'Approved; attendance updated')}>Approve</button><button className="btn sm" onClick={() => open({ kind: 'reject', id: r._id })}>Reject</button></>)
                  },
                ]}
                rows={d.items}
                empty="No correction requests."
              />
            )}
          </Async>
        </Card>
      )}

      {dlg?.kind === 'location' && (
        <AttendanceLocationModal
          record={dlg.detail}
          onClose={close}
          onReview={
            role === 'hr' && dlg.detail?.id && String(dlg.detail?.employee?.id) !== me.employee?.id
              ? (decision, note) =>
                  act(() => post(`/attendance/locations/${dlg.detail.id}/review`, { decision, note }), `GPS exception ${decision.toLowerCase()}`)
              : undefined
          }
        />
      )}

      {dlg?.kind === 'correction' && (
        <FormModal title="Request attendance correction" onClose={close} ok="Submit"
          initial={dlg.date ? { date: dlg.date } : {}}
          fields={[{ n: 'date', l: 'Date', t: 'date', req: true, max: todayIST() }, { n: 'mode', l: 'Mode', t: 'select', o: ['Office', 'WFH', 'Client site'] }, { n: 'inTime', l: 'Check in time', t: 'time', req: true }, { n: 'outTime', l: 'Check out time', t: 'time', req: true }, { n: 'reason', l: 'Reason', t: 'textarea', req: true }]}
          onSubmit={(v) => act(() => post('/attendance/corrections', v), 'Correction submitted for approval')} />
      )}
      {dlg?.kind === 'reject' && <Confirm title="Reject correction" message="The employee will see your reason." ok="Reject" danger reason="required" onClose={close} onConfirm={(reason) => act(() => post(`/attendance/corrections/${dlg.id}/reject`, { reason }), 'Correction rejected')} />}
      {dlg?.kind === 'hr' && (
        <FormModal title={`Set attendance · ${dlg.row.name} · ${fdate(dlg.date)}`} onClose={close}
          fields={[{ n: 'status', l: 'Status', t: 'select', o: ['Present', 'Half-day', 'Absent'] }, { n: 'mode', l: 'Mode', t: 'select', o: ['Office', 'WFH', 'Client site'] }, { n: 'inTime', l: 'Check in', t: 'time' }, { n: 'outTime', l: 'Check out', t: 'time' }, { n: 'reason', l: 'Reason (audited)', t: 'textarea', req: true }]}
          onSubmit={(v) => act(() => put(`/attendance/${dlg.row.employeeId}/${dlg.date}`, v), 'Attendance saved')} />
      )}
    </>
  );
}
