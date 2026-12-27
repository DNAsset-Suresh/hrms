import { useMemo, useState } from 'react';
import { Async, Card, Kpi, Pill, Table } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { toQueryString } from '../../services/api/queryString';
import type { AttendanceRecordOut } from '../../services/api/time';
import { fdate, fdt, todayIST } from '../../services/format';
import { AttendanceLocationModal } from './AttendanceLocationModal';

interface AttendanceCalendarProps {
  readonly employeeId?: string;
}

function monthRange(ym: string): { readonly fromDate: string; readonly toDate: string } {
  const [y, m] = ym.split('-').map(Number);
  const year = y || new Date().getFullYear();
  const month = m || new Date().getMonth() + 1;
  const lastDay = new Date(year, month, 0).getDate();
  const mm = String(month).padStart(2, '0');
  return {
    fromDate: `${year}-${mm}-01`,
    toDate: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
  };
}

export function AttendanceCalendar({ employeeId }: AttendanceCalendarProps) {
  const initialMonth = todayIST().slice(0, 7);
  const [month, setMonth] = useState(initialMonth);
  const [selected, setSelected] = useState<AttendanceRecordOut | null>(null);

  const range = useMemo(() => monthRange(month), [month]);
  const recordsQ = useGet<AttendanceRecordOut[]>(
    employeeId
      ? `/attendance/records${toQueryString({
          employee_id: employeeId,
          from_date: range.fromDate,
          to_date: range.toDate,
          limit: 100,
        })}`
      : null,
  );

  if (!employeeId) {
    return null;
  }

  return (
    <Card
      title="Monthly Attendance Register"
      actions={
        <input
          type="month"
          aria-label="Attendance month"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
        />
      }
    >
      <Async q={recordsQ}>
        {(rows) => {
          const present = rows.filter((r) => r.day_status === 'PRESENT').length;
          const leave = rows.filter((r) => r.day_status === 'LEAVE').length;
          const absent = rows.filter((r) => r.day_status === 'ABSENT').length;

          return (
            <div className="stack">
              <div className="kpis">
                <Kpi label="Recorded Days" value={rows.length} />
                <Kpi label="Present" value={present} />
                <Kpi label="Leave" value={leave} />
                <Kpi label="Absent" value={absent} />
              </div>

              <Table<AttendanceRecordOut>
                rows={[...rows]}
                keyOf={(r) => r.attendance_record_id}
                empty="No attendance punches recorded in this month."
                cols={[
                  { h: 'Date', f: (r) => <b>{fdate(r.work_date)}</b> },
                  { h: 'Source', f: (r) => <span className="mono sm">{r.source}</span> },
                  { h: 'Check-In', f: (r) => (r.check_in_at ? fdt(r.check_in_at) : '—') },
                  { h: 'Check-Out', f: (r) => (r.check_out_at ? fdt(r.check_out_at) : '—') },
                  { h: 'Status', f: (r) => <Pill>{r.day_status}</Pill> },
                  {
                    h: 'Details',
                    f: (r) => (
                      <button type="button" className="btn sm" onClick={() => setSelected(r)}>
                        Inspect
                      </button>
                    ),
                  },
                ]}
              />
            </div>
          );
        }}
      </Async>

      {selected && <AttendanceLocationModal record={selected} onClose={() => setSelected(null)} />}
    </Card>
  );
}
