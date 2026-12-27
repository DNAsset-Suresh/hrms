import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Modal, Pill, Table, useToast } from '../../components/ui';
import { useMe } from '../../hooks/auth';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createAttendancePeriod,
  createHolidayCalendar,
  createShift,
  lockAttendancePeriod,
  type AttendancePeriodOut,
  type HolidayCalendarOut,
  type ShiftOut,
} from '../../services/api/time';
import { fdate } from '../../services/format';

export function ShiftsCalendarsPeriodsPanel() {
  const me = useMe();
  const toast = useToast();
  const queryClient = useQueryClient();

  const shiftsQ = useGet<ShiftOut[]>('/attendance/shifts');
  const calendarsQ = useGet<HolidayCalendarOut[]>('/attendance/holiday-calendars');
  const periodsQ = useGet<AttendancePeriodOut[]>('/attendance/periods');

  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [shiftCode, setShiftCode] = useState('');
  const [startTime, setStartTime] = useState('09:30');
  const [endTime, setEndTime] = useState('18:30');
  const [shiftBusy, setShiftBusy] = useState(false);
  const [shiftError, setShiftError] = useState('');

  const [periodStart, setPeriodStart] = useState('2027-01-01');
  const [periodEnd, setPeriodEnd] = useState('2027-01-31');
  const [calName, setCalName] = useState('');
  const [actionError, setActionError] = useState('');

  const handleSaveShift = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = shiftCode.trim().toUpperCase();
    if (code.length < 2) {
      setShiftError('Shift code must be at least 2 characters.');
      return;
    }
    if (!me.companyId) {
      setShiftError('Company ID missing in active session.');
      return;
    }
    setShiftBusy(true);
    setShiftError('');
    try {
      await createShift({
        company_id: me.companyId,
        shift_code: code,
        start_time: `${startTime}:00`,
        end_time: `${endTime}:00`,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Shift created');
      setShiftModalOpen(false);
      setShiftCode('');
    } catch (ex: unknown) {
      setShiftError(ex instanceof ApiError ? ex.message : 'Could not create shift.');
    } finally {
      setShiftBusy(false);
    }
  };

  const handleCreatePeriod = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!me.companyId) {
      setActionError('Company ID missing in active session.');
      return;
    }
    setActionError('');
    try {
      await createAttendancePeriod({
        company_id: me.companyId,
        period_start: periodStart,
        period_end: periodEnd,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Attendance period created');
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not create period.');
    }
  };

  const handleLockPeriod = async (periodId: string) => {
    setActionError('');
    try {
      await lockAttendancePeriod(periodId);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Attendance period locked for payroll');
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not lock period.');
    }
  };

  const handleCreateCalendar = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (calName.trim().length < 2 || !me.companyId) return;
    setActionError('');
    try {
      await createHolidayCalendar({
        company_id: me.companyId,
        calendar_name: calName.trim(),
        calendar_year: 2026,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Holiday calendar created');
      setCalName('');
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not create calendar.');
    }
  };

  return (
    <div className="stack">
      {actionError && <div className="form-err" role="alert">{actionError}</div>}

      <Card
        title="Shifts"
        actions={
          <button type="button" className="btn sm primary" onClick={() => { setShiftError(''); setShiftModalOpen(true); }}>
            New shift
          </button>
        }
      >
        <Async q={shiftsQ}>
          {(rows) => (
            <Table<ShiftOut>
              rows={[...rows]}
              keyOf={(s) => s.shift_id}
              empty="No shifts configured."
              cols={[
                { h: 'Code', f: (s) => <b className="mono">{s.shift_code}</b> },
                { h: 'Timing', f: (s) => `${s.start_time} – ${s.end_time}` },
                { h: 'Grace', f: (s) => `${s.grace_minutes}m`, num: true },
                { h: 'Break', f: (s) => `${s.break_minutes}m`, num: true },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card title="Attendance Periods & Payroll Cut-Off Lock">
        <form className="filters" onSubmit={(e) => void handleCreatePeriod(e)}>
          <input type="date" aria-label="Period start" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
          <input type="date" aria-label="Period end" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
          <button type="submit" className="btn sm">Add period</button>
        </form>
        <Async q={periodsQ}>
          {(rows) => (
            <Table<AttendancePeriodOut>
              rows={[...rows]}
              keyOf={(p) => p.attendance_period_id}
              empty="No attendance periods configured."
              cols={[
                { h: 'Period', f: (p) => `${fdate(p.period_start)} – ${fdate(p.period_end)}` },
                {
                  h: 'Status',
                  f: (p) => (p.locked_at ? <Pill kind="good">Locked</Pill> : <Pill kind="warn">Open</Pill>),
                },
                {
                  h: 'Actions',
                  f: (p) =>
                    !p.locked_at ? (
                      <button type="button" className="btn sm primary" onClick={() => void handleLockPeriod(p.attendance_period_id)}>
                        Lock period
                      </button>
                    ) : (
                      <span className="sm muted">{fdate(p.locked_at)}</span>
                    ),
                },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card title="Holiday Calendars">
        <form className="filters" onSubmit={(e) => void handleCreateCalendar(e)}>
          <input
            aria-label="Calendar name"
            placeholder="e.g. Tamil Nadu 2026"
            value={calName}
            onChange={(e) => setCalName(e.target.value)}
          />
          <button type="submit" className="btn sm">Create calendar</button>
        </form>
        <Async q={calendarsQ}>
          {(rows) => (
            <Table<HolidayCalendarOut>
              rows={[...rows]}
              keyOf={(c) => c.holiday_calendar_id}
              empty="No holiday calendars configured."
              cols={[
                { h: 'Name', f: (c) => <b>{c.calendar_name}</b> },
                { h: 'Year', f: (c) => c.calendar_year, num: true },
              ]}
            />
          )}
        </Async>
      </Card>

      {shiftModalOpen && (
        <Modal title="Create Shift" onClose={() => setShiftModalOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleSaveShift(e)}>
            <div className="fld full">
              <label htmlFor="sh-code">Shift code <span className="req">*</span></label>
              <input id="sh-code" value={shiftCode} onChange={(e) => setShiftCode(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="sh-start">Start time</label>
              <input id="sh-start" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="sh-end">End time</label>
              <input id="sh-end" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} required />
            </div>
            {shiftError && <div className="form-err full" role="alert">{shiftError}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setShiftModalOpen(false)} disabled={shiftBusy}>Cancel</button>
              <button type="submit" className="btn primary" disabled={shiftBusy}>
                {shiftBusy ? 'Saving…' : 'Save shift'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
