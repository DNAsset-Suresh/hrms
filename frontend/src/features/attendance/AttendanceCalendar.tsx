import { useMemo, useRef, useState } from 'react';
import {
  CalendarIcon,
  CheckCircle2Icon,
  ClockIcon,
  MapPinIcon,
  XIcon,
} from '../../components/Icons';
import { ErrorState, Pill } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { fdate, fmonth, shiftMonth, thisMonth, todayIST } from '../../services/format';
import type { GpsAttendanceDetail } from './AttendanceLocationModal';

type ViewMode = 'month' | 'week' | 'day';

export type CalVisualStatus =
  | 'present'
  | 'absent'
  | 'half'
  | 'late'
  | 'leave'
  | 'holiday'
  | 'off'
  | 'pending'
  | 'missing'
  | 'future';

const STATUS_META: Record<CalVisualStatus, { label: string; tone: string }> = {
  present: { label: 'Present', tone: 'green' },
  absent: { label: 'Absent', tone: 'red' },
  half: { label: 'Half Day', tone: 'orange' },
  late: { label: 'Late Arrival', tone: 'amber' },
  leave: { label: 'On Leave', tone: 'blue' },
  holiday: { label: 'Holiday', tone: 'purple' },
  off: { label: 'Weekly Off', tone: 'grey' },
  pending: { label: 'Pending Approval', tone: 'yellow' },
  missing: { label: 'Absent', tone: 'red' },
  future: { label: 'Upcoming', tone: 'plain' },
};

const LEGEND_ORDER: CalVisualStatus[] = [
  'present',
  'absent',
  'half',
  'late',
  'leave',
  'holiday',
  'off',
  'pending',
];

function fmt12h(hhmm?: string | null): string {
  if (!hhmm || !/^\d{2}:\d{2}/.test(hhmm)) return '—';
  const [hStr, mStr] = hhmm.slice(0, 5).split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${suffix}`;
}

function fmtHoursMinutes(minutes?: number | null): string {
  if (!minutes || minutes <= 0) return '—';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function deriveDayVisualStatus(d: any): CalVisualStatus {
  if (d.correction?.status === 'Pending' || d.leave?.status === 'Pending') return 'pending';
  if (d.holidayName) return 'holiday';
  if (d.kind === 'off') return 'off';
  if (d.kind === 'leave' || d.kind === 'leave-lop') return 'leave';
  if (d.kind === 'absent' || d.kind === 'missing') return 'absent';
  if (d.kind === 'half') return 'half';
  if (d.isLate) return 'late';
  if (d.kind === 'present') return 'present';
  return 'future';
}

function fullDayLabel(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function downloadRegisterCsv(employee: any, month: string, days: any[]) {
  const headers = ['Date', 'Status', 'Check In', 'Check Out', 'Working Hours', 'Mode / Shift', 'Leave / Holiday', 'GPS Status', 'Correction Status'];
  const rows = days.map((d) => {
    const st = STATUS_META[deriveDayVisualStatus(d)].label;
    return [
      d.date,
      st,
      d.record?.inTime ? fmt12h(d.record.inTime) : '',
      d.record?.outTime ? fmt12h(d.record.outTime) : '',
      d.record?.minutes ? fmtHoursMinutes(d.record.minutes) : '',
      d.record?.mode || '',
      d.holidayName || (d.leave ? `${d.leave.type} (${d.leave.status})` : ''),
      d.record?.gpsStatus || '',
      d.correction?.status || '',
    ];
  });
  const csv = [headers, ...rows]
    .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `attendance-${employee?.code || 'register'}-${month}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function AttendanceCalendar({
  employeeId,
  canRequestCorrection = false,
  onRequestCorrection,
  onSelectLocation,
}: {
  employeeId?: string;
  canRequestCorrection?: boolean;
  onRequestCorrection?: (date: string) => void;
  onSelectLocation: (detail: GpsAttendanceDetail) => void;
}) {
  const today = todayIST();
  const curMonth = thisMonth();
  const [month, setMonth] = useState(curMonth);
  const [view, setView] = useState<ViewMode>('month');
  const [showFilters, setShowFilters] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | CalVisualStatus>('all');
  const [selectedDate, setSelectedDate] = useState(today);

  const q = useGet<any>(`/attendance/register?month=${month}${employeeId ? `&employeeId=${employeeId}` : ''}`);

  const monthDaysCount = useMemo(() => {
    const y = +month.slice(0, 4);
    const m = +month.slice(5, 7);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }, [month]);

  // Monday-first leading empty slots: Mon=0 .. Sun=6
  const leadSlots = useMemo(() => {
    const y = +month.slice(0, 4);
    const m = +month.slice(5, 7);
    const utcDay = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return (utcDay + 6) % 7;
  }, [month]);

  const trailSlots = (7 - ((leadSlots + monthDaysCount) % 7)) % 7;

  const goMonth = (next: string) => {
    setMonth(next);
    setSelectedDate(next === curMonth ? today : `${next}-01`);
  };

  const dayMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const d of q.data?.days || []) map.set(d.date, d);
    return map;
  }, [q.data?.days]);

  const activeDate = selectedDate.startsWith(month + '-') ? selectedDate : month === curMonth ? today : `${month}-01`;

  // Week slice containing activeDate (Mon..Sun)
  const weekDates = useMemo(() => {
    const [y, m, d] = activeDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const offsetFromMon = (dt.getUTCDay() + 6) % 7;
    const mon = new Date(Date.UTC(y, m - 1, d - offsetFromMon));
    return Array.from({ length: 7 }, (_, i) => {
      const cur = new Date(mon.getTime() + i * 86400000);
      return cur.toISOString().slice(0, 10);
    });
  }, [activeDate]);

  const allDatesInMonth = useMemo(
    () => Array.from({ length: monthDaysCount }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
    [month, monthDaysCount],
  );

  const buildCellModel = (date: string) => {
    const raw = dayMap.get(date);
    if (raw) {
      const visual = deriveDayVisualStatus(raw);
      return { date, raw, visual, meta: STATUS_META[visual], inEmployment: true };
    }
    const [y, m, d] = date.split('-').map(Number);
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const isOff = wd === 0 || wd === 6;
    const visual: CalVisualStatus = date > today ? 'future' : isOff ? 'off' : 'future';
    return { date, raw: null, visual, meta: STATUS_META[visual], inEmployment: false };
  };

  const selectedModel = buildCellModel(activeDate);
  const summary = q.data?.summary || { present: 0, half: 0, absent: 0, leave: 0, lop: 0, missing: 0, late: 0 };
  const detailRef = useRef<HTMLElement | null>(null);

  const selectDate = (date: string) => {
    setSelectedDate(date);
    if (typeof window !== 'undefined' && window.innerWidth <= 900) {
      requestAnimationFrame(() => {
        detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
  };

  const renderGridCell = (date: string) => {
    const m = buildCellModel(date);
    const dayNum = +date.slice(8, 10);
    const isToday = date === today;
    const isSelected = date === activeDate;
    const dimmed = statusFilter !== 'all' && m.visual !== statusFilter;
    const rec = m.raw?.record;

    const tooltip = [
      fdate(date),
      m.meta.label,
      rec?.inTime ? `In: ${fmt12h(rec.inTime)}` : '',
      rec?.outTime ? `Out: ${fmt12h(rec.outTime)}` : '',
      rec?.minutes ? `Working: ${fmtHoursMinutes(rec.minutes)}` : '',
      m.raw?.holidayName ? `Holiday: ${m.raw.holidayName}` : '',
      m.raw?.leave ? `Leave: ${m.raw.leave.type} (${m.raw.leave.status})` : '',
      m.raw?.correction ? `Correction: ${m.raw.correction.status}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <button
        type="button"
        key={date}
        title={tooltip}
        onClick={() => selectDate(date)}
        aria-pressed={isSelected}
        aria-label={tooltip}
        className={`acal-cell tone-${m.meta.tone} ${isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''} ${dimmed ? 'is-dimmed' : ''} ${!m.inEmployment ? 'is-out-emp' : ''}`}
      >
        <div className="acal-cell-top">
          <span className="acal-num">{String(dayNum).padStart(2, '0')}</span>
          {isToday && <span className="acal-today-pill">Today</span>}
        </div>

        {m.inEmployment && m.visual !== 'future' ? (
          <>
            <div className={`acal-status tone-${m.meta.tone}`}>
              <span className="acal-dot" aria-hidden="true" />
              <span className="acal-status-txt">{m.meta.label}</span>
            </div>

            {rec && (rec.inTime || rec.outTime) ? (
              <div className="acal-times">
                <span>In: <b>{fmt12h(rec.inTime)}</b></span>
                {rec.outTime && <span>Out: <b>{fmt12h(rec.outTime)}</b></span>}
                {rec.minutes > 0 && <span className="acal-work">{fmtHoursMinutes(rec.minutes)}</span>}
              </div>
            ) : m.raw?.holidayName ? (
              <div className="acal-sub">{m.raw.holidayName}</div>
            ) : m.raw?.leave ? (
              <div className="acal-sub">{m.raw.leave.type}{m.raw.leave.halfDay ? ' (Half)' : ''}</div>
            ) : null}
          </>
        ) : null}
      </button>
    );
  };

  return (
    <section className="acal-shell" aria-label="Employee attendance calendar">
      {/* Summary cards */}
      <div className="acal-summary">
        <div className="acal-sum-card tone-green">
          <div className="acal-sum-ic"><CheckCircle2Icon size={18} /></div>
          <div>
            <span className="acal-sum-lbl">Present Days</span>
            <b className="acal-sum-val">{summary.present}</b>
          </div>
        </div>
        <div className="acal-sum-card tone-red">
          <div className="acal-sum-ic"><XIcon size={18} /></div>
          <div>
            <span className="acal-sum-lbl">Absent Days</span>
            <b className="acal-sum-val">{(summary.absent || 0) + (summary.missing || 0)}</b>
          </div>
        </div>
        <div className="acal-sum-card tone-blue">
          <div className="acal-sum-ic"><CalendarIcon size={18} /></div>
          <div>
            <span className="acal-sum-lbl">Leave Days</span>
            <b className="acal-sum-val">{summary.leave}</b>
          </div>
        </div>
        <div className="acal-sum-card tone-amber">
          <div className="acal-sum-ic"><ClockIcon size={18} /></div>
          <div>
            <span className="acal-sum-lbl">Late Arrivals</span>
            <b className="acal-sum-val">{summary.late ?? 0}</b>
          </div>
        </div>
      </div>

      {/* Main Calendar Card */}
      <div className="acal-card">
        <div className="acal-toolbar">
          <div className="acal-nav-group">
            <h2 className="acal-month-title">{fmonth(month)}</h2>
            <div className="acal-nav-btns">
              <button
                type="button"
                className="btn sm"
                onClick={() => goMonth(shiftMonth(month, -1))}
                aria-label="Previous month"
              >
                ‹
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => { setMonth(curMonth); setSelectedDate(today); }}
                disabled={month === curMonth && activeDate === today}
              >
                Today
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => goMonth(shiftMonth(month, 1))}
                disabled={month >= curMonth}
                aria-label="Next month"
              >
                ›
              </button>
            </div>
          </div>

          <div className="acal-actions-group">
            <div className="acal-seg" role="group" aria-label="Calendar view">
              {(['month', 'week', 'day'] as ViewMode[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`acal-seg-btn ${view === v ? 'on' : ''}`}
                  onClick={() => setView(v)}
                >
                  {v[0].toUpperCase() + v.slice(1)}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`btn sm ${showFilters || statusFilter !== 'all' ? 'primary' : ''}`}
              onClick={() => setShowFilters((s) => !s)}
            >
              Filter{statusFilter !== 'all' ? `: ${STATUS_META[statusFilter].label}` : ''}
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={!q.data?.days?.length}
              onClick={() => q.data && downloadRegisterCsv(q.data.employee, month, q.data.days)}
            >
              Export CSV
            </button>
          </div>
        </div>

        {showFilters && (
          <div className="acal-filter-bar" role="region" aria-label="Filter attendance status">
            <button
              type="button"
              className={`acal-fchip ${statusFilter === 'all' ? 'on' : ''}`}
              onClick={() => setStatusFilter('all')}
            >
              All days
            </button>
            {(['present', 'absent', 'half', 'late', 'leave', 'holiday', 'pending'] as CalVisualStatus[]).map((st) => (
              <button
                key={st}
                type="button"
                className={`acal-fchip tone-${STATUS_META[st].tone} ${statusFilter === st ? 'on' : ''}`}
                onClick={() => setStatusFilter(st)}
              >
                <span className="acal-dot" aria-hidden="true" />
                {STATUS_META[st].label}
              </button>
            ))}
          </div>
        )}

        {q.isLoading ? (
          <div className="acal-skeleton" aria-busy="true" aria-label="Loading attendance calendar">
            {Array.from({ length: 14 }).map((_, i) => (
              <div key={i} className="acal-skel-cell" />
            ))}
          </div>
        ) : q.error ? (
          <ErrorState error={q.error} retry={() => q.refetch()} />
        ) : !q.data?.days?.length ? (
          <div className="empty">No attendance records or employment days found for {fmonth(month)}.</div>
        ) : (
          <div className="acal-split">
            <div className="acal-board">
              {/* Desktop & Tablet Calendar Views */}
              <div className="acal-desktop-view">
                {view === 'month' && (
                  <div className="acal-grid" role="grid" aria-label={`Monthly attendance for ${fmonth(month)}`}>
                    {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
                      <div key={d} className="acal-dow" role="columnheader">{d}</div>
                    ))}
                    {Array.from({ length: leadSlots }).map((_, i) => (
                      <div key={`lead-${i}`} className="acal-cell-pad" aria-hidden="true" />
                    ))}
                    {allDatesInMonth.map((date) => renderGridCell(date))}
                    {Array.from({ length: trailSlots }).map((_, i) => (
                      <div key={`trail-${i}`} className="acal-cell-pad" aria-hidden="true" />
                    ))}
                  </div>
                )}

                {view === 'week' && (
                  <div className="acal-grid acal-week-grid" role="grid" aria-label="Weekly attendance">
                    {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
                      <div key={d} className="acal-dow" role="columnheader">{d}</div>
                    ))}
                    {weekDates.map((date) =>
                      date.startsWith(month + '-') ? (
                        renderGridCell(date)
                      ) : (
                        <div key={date} className="acal-cell-pad" aria-hidden="true">
                          <span className="sm muted">{fdate(date)}</span>
                        </div>
                      ),
                    )}
                  </div>
                )}

                {view === 'day' && (
                  <div className="acal-day-focus">
                    {renderGridCell(activeDate)}
                  </div>
                )}
              </div>

              {/* Legend */}
              <div className="acal-legend" aria-label="Attendance status legend">
                {LEGEND_ORDER.map((st) => (
                  <span key={st} className="acal-leg-item">
                    <span className={`acal-leg-swatch tone-${STATUS_META[st].tone}`} aria-hidden="true" />
                    {STATUS_META[st].label}
                  </span>
                ))}
              </div>
            </div>

            {/* Right-Side Selected Date Details Panel */}
            <aside ref={detailRef} className="acal-detail-panel" aria-live="polite" aria-label="Selected date details">
              <div className="acal-detail-head">
                <div>
                  <span className="sm muted">Selected date</span>
                  <h3>{fullDayLabel(activeDate)}</h3>
                </div>
                <span className={`acal-status tone-${selectedModel.meta.tone}`}>
                  <span className="acal-dot" aria-hidden="true" />
                  {selectedModel.meta.label}
                </span>
              </div>

              {selectedModel.visual === 'absent' && !selectedModel.raw?.record && (
                <div className="alert warn">
                  <b>Absent</b>
                  <span className="sm">No check-in or approved leave was recorded for this working day.</span>
                </div>
              )}

              <dl className="acal-detail-kv">
                <div>
                  <dt>Check in</dt>
                  <dd className="mono">{fmt12h(selectedModel.raw?.record?.inTime)}</dd>
                </div>
                <div>
                  <dt>Check out</dt>
                  <dd className="mono">{fmt12h(selectedModel.raw?.record?.outTime)}</dd>
                </div>
                <div>
                  <dt>Total working hours</dt>
                  <dd>{fmtHoursMinutes(selectedModel.raw?.record?.minutes)}</dd>
                </div>
                <div>
                  <dt>Shift / Work mode</dt>
                  <dd>{selectedModel.raw?.record?.mode ? `${selectedModel.raw.record.mode} · General (09:30 AM – 06:30 PM)` : 'General (09:30 AM – 06:30 PM)'}</dd>
                </div>
                <div>
                  <dt>Leave / Holiday</dt>
                  <dd>
                    {selectedModel.raw?.holidayName
                      ? `Holiday · ${selectedModel.raw.holidayName}`
                      : selectedModel.raw?.leave
                        ? `${selectedModel.raw.leave.type} (${selectedModel.raw.leave.status})${selectedModel.raw.leave.reason ? ` — ${selectedModel.raw.leave.reason}` : ''}`
                        : selectedModel.visual === 'off'
                          ? 'Weekly Off'
                          : 'None'}
                  </dd>
                </div>
                <div>
                  <dt>GPS verification</dt>
                  <dd>
                    {selectedModel.raw?.record?.gpsStatus ? (
                      <span className="row sm">
                        <Pill>{selectedModel.raw.record.gpsStatus}</Pill>
                        {typeof selectedModel.raw.record.distanceMeters === 'number' && (
                          <span className="muted">{selectedModel.raw.record.distanceMeters}m</span>
                        )}
                      </span>
                    ) : (
                      'Not captured'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Correction status</dt>
                  <dd>
                    {selectedModel.raw?.correction ? (
                      <span>
                        <Pill>{selectedModel.raw.correction.status}</Pill>{' '}
                        <span className="sm muted">
                          ({fmt12h(selectedModel.raw.correction.inTime)} – {fmt12h(selectedModel.raw.correction.outTime)})
                        </span>
                        {selectedModel.raw.correction.decisionReason && (
                          <div className="sm muted">{selectedModel.raw.correction.decisionReason}</div>
                        )}
                      </span>
                    ) : (
                      'No request'
                    )}
                  </dd>
                </div>
              </dl>

              <div className="row">
                {selectedModel.raw?.record &&
                  (selectedModel.raw.record.inLocation?.latitude != null ||
                    selectedModel.raw.record.outLocation?.latitude != null ||
                    selectedModel.raw.record.workLocationSnapshot?.name) && (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() =>
                        onSelectLocation({
                          ...selectedModel.raw.record,
                          date: activeDate,
                          employee: q.data.employee,
                        })
                      }
                    >
                      <MapPinIcon size={14} />
                      <span>Location details</span>
                    </button>
                  )}

                {canRequestCorrection &&
                  onRequestCorrection &&
                  activeDate <= today &&
                  !selectedModel.raw?.correction &&
                  selectedModel.visual !== 'off' &&
                  selectedModel.visual !== 'holiday' && (
                    <button
                      type="button"
                      className="btn sm primary"
                      onClick={() => onRequestCorrection(activeDate)}
                    >
                      Request correction
                    </button>
                  )}
              </div>
            </aside>
          </div>
        )}
      </div>
    </section>
  );
}
