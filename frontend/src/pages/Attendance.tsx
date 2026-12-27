import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Async, Card, PageHead, Pill, Table, Tabs } from '../components/ui';
import { AttendanceCalendar } from '../features/attendance/AttendanceCalendar';
import { AttendanceLocationModal } from '../features/attendance/AttendanceLocationModal';
import { ExceptionsAndRegularisationsPanel } from '../features/attendance/ExceptionsAndRegularisationsPanel';
import { PunchCard } from '../features/attendance/PunchCard';
import { ShiftsCalendarsPeriodsPanel } from '../features/attendance/ShiftsCalendarsPeriodsPanel';
import { useMe } from '../hooks/auth';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { EmployeeOptionOut } from '../services/api/employees';
import { toQueryString } from '../services/api/queryString';
import type { AttendanceRecordOut } from '../services/api/time';
import { fdate, fdt } from '../services/format';

type AttendanceTab = 'mine' | 'team' | 'exceptions' | 'admin';

export function Attendance() {
  const me = useMe();
  const { t } = useI18n();
  const canManage =
    me.user.role === 'hr' ||
    me.user.permissions.some((p) => p === 'attendance.manage' || p === 'attendance.exception.review');
  const canViewTeam = me.user.role !== 'employee' || canManage;

  const [tab, setTab] = useState<AttendanceTab>(me.employee ? 'mine' : 'team');
  const [selectedEmpId, setSelectedEmpId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [detailRecord, setDetailRecord] = useState<AttendanceRecordOut | null>(null);

  const employeesQ = useGet<EmployeeOptionOut[]>(canViewTeam ? '/employees?view=options' : null);
  const myRecordsQ = useGet<AttendanceRecordOut[]>(
    me.employee?.id ? `/attendance/records${toQueryString({ employee_id: me.employee.id, limit: 31 })}` : null,
  );
  const teamRecordsQ = useGet<AttendanceRecordOut[]>(
    canViewTeam && tab === 'team'
      ? `/attendance/records${toQueryString({
          employee_id: selectedEmpId || undefined,
          from_date: fromDate || undefined,
          to_date: toDate || undefined,
          limit: 100,
        })}`
      : null,
  );

  const employees = employeesQ.data ?? [];
  const empLabelOf = (empId: string) => {
    const emp = employees.find((e) => e.employee_id === empId);
    return emp ? `${emp.display_name} (${emp.employee_number})` : empId;
  };

  const tabItems: [AttendanceTab, string][] = [
    ...(me.employee ? ([['mine', 'My attendance']] as [AttendanceTab, string][]) : []),
    ...(canViewTeam ? ([['team', 'Records & Team']] as [AttendanceTab, string][]) : []),
    ['exceptions', 'Exceptions & Regularisations'],
    ...(canManage ? ([['admin', 'Shifts & Periods']] as [AttendanceTab, string][]) : []),
  ];

  return (
    <>
      <PageHead
        title={t('att.title', 'Attendance')}
        desc={t('att.desc', 'HR-SCR-09 · Consented web/GPS punches, exceptions review, regularisations, and shift cut-offs.')}
        actions={
          canManage ? (
            <Link className="btn" to="/work-locations">
              Field & Branch Locations
            </Link>
          ) : undefined
        }
      />

      <Tabs<AttendanceTab> tabs={tabItems} value={tab} onChange={setTab} />

      {tab === 'mine' && me.employee && (
        <div className="stack">
          <PunchCard />
          <AttendanceCalendar employeeId={me.employee.id} />
        </div>
      )}

      {tab === 'team' && canViewTeam && (
        <Card title="Attendance Records Register">
          <div className="filters">
            <select
              aria-label="Filter employee"
              value={selectedEmpId}
              onChange={(e) => setSelectedEmpId(e.target.value)}
            >
              <option value="">All visible employees</option>
              {employees.map((e) => (
                <option key={e.employee_id} value={e.employee_id}>
                  {e.display_name} ({e.employee_number})
                </option>
              ))}
            </select>
            <input type="date" aria-label="From date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            <input type="date" aria-label="To date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          </div>

          <Async q={teamRecordsQ}>
            {(rows) => (
              <Table<AttendanceRecordOut>
                rows={[...rows]}
                keyOf={(r) => r.attendance_record_id}
                empty="No attendance records match the current filters."
                cols={[
                  { h: 'Employee', f: (r) => <b>{empLabelOf(r.employee_id)}</b> },
                  { h: 'Work Date', f: (r) => fdate(r.work_date) },
                  { h: 'Source', f: (r) => <span className="mono sm">{r.source}</span> },
                  { h: 'In', f: (r) => (r.check_in_at ? fdt(r.check_in_at) : '—') },
                  { h: 'Out', f: (r) => (r.check_out_at ? fdt(r.check_out_at) : '—') },
                  { h: 'Status', f: (r) => <Pill>{r.day_status}</Pill> },
                  {
                    h: 'Details',
                    f: (r) => (
                      <button type="button" className="btn sm" onClick={() => setDetailRecord(r)}>
                        Inspect
                      </button>
                    ),
                  },
                ]}
              />
            )}
          </Async>
        </Card>
      )}

      {tab === 'exceptions' && (
        <ExceptionsAndRegularisationsPanel canReview={canManage} records={myRecordsQ.data ?? []} />
      )}

      {tab === 'admin' && canManage && <ShiftsCalendarsPeriodsPanel />}

      {detailRecord && (
        <AttendanceLocationModal record={detailRecord} onClose={() => setDetailRecord(null)} />
      )}
    </>
  );
}
