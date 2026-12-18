import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Async, Card, ClampText, Confirm, FormModal, Modal, PageHead, Pill, Table, Tabs } from '../components/ui';
import { Balances, LEAVE_TYPES } from '../features/leave/LeaveBalances';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useSettings } from '../hooks/options';
import { del, post } from '../services/api';
import { fdate, fdt, fmonth, shiftMonth, thisMonth, todayIST } from '../services/format';


function ApplyLeaveModal({
  initialDate,
  onClose,
  onSubmit,
}: {
  initialDate?: string;
  onClose: () => void;
  onSubmit: (body: { type: string; from: string; to: string; halfDay: boolean; reason: string }) => Promise<void>;
}) {
  const [type, setType] = useState('CL');
  const [mode, setMode] = useState<'one' | 'multi' | 'half'>('one');
  const [date, setDate] = useState(initialDate || '');
  const [from, setFrom] = useState(initialDate || '');
  const [to, setTo] = useState(initialDate || '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  return (
    <Modal title="Apply for leave" onClose={onClose}>
      <Balances compact />
      <form
        className="grid-form"
        style={{ marginTop: 12 }}
        onSubmit={async (e) => {
          e.preventDefault();
          setErr('');
          const payload =
            mode === 'multi'
              ? { type, from, to, halfDay: false, reason }
              : { type, from: date, to: date, halfDay: mode === 'half', reason };
          setBusy(true);
          try {
            await onSubmit(payload);
          } catch (ex: any) {
            setErr(ex?.message || 'Could not submit leave request.');
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="fld">
          <label htmlFor="lv-type">Leave type *</label>
          <select id="lv-type" value={type} onChange={(e) => setType(e.target.value)} required>
            {Object.entries(LEAVE_TYPES).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="lv-mode">Leave duration *</label>
          <select
            id="lv-mode"
            value={mode}
            onChange={(e) => {
              const next = e.target.value as 'one' | 'multi' | 'half';
              setMode(next);
              if (next === 'multi' && date && !from) {
                setFrom(date);
                setTo(date);
              } else if (next !== 'multi' && from && !date) {
                setDate(from);
              }
            }}
          >
            <option value="one">One day</option>
            <option value="multi">Multiple days</option>
            <option value="half">Half day</option>
          </select>
        </div>

        {mode === 'multi' ? (
          <>
            <div className="fld">
              <label htmlFor="lv-from">From *</label>
              <input id="lv-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="lv-to">To *</label>
              <input id="lv-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} required />
            </div>
          </>
        ) : (
          <div className="fld full">
            <label htmlFor="lv-date">Date *</label>
            <input id="lv-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            {mode === 'half' && <small>Counts as 0.5 working day on the selected date.</small>}
          </div>
        )}

        <div className="fld full">
          <label htmlFor="lv-reason">Reason <span className="req">*</span></label>
          <textarea id="lv-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required />
        </div>

        {err && <div className="form-err full" role="alert">{err}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit request'}</button>
        </div>
      </form>
    </Modal>
  );
}

function Calendar({
  canApply,
  isHr,
  onApplyDate,
  onAddHoliday,
}: {
  canApply: boolean;
  isHr: boolean;
  onApplyDate: (date: string) => void;
  onAddHoliday: (date: string) => void;
}) {
  const today = todayIST();
  const [m, setM] = useState(thisMonth());
  const [selected, setSelected] = useState(today);
  const year = m.slice(0, 4);
  const q = useGet<any>(`/leave/calendar?month=${m}`);
  const yearHols = useGet<any>(`/holidays?year=${year}`);
  const settings = useSettings();
  const weekendDays: number[] = settings.data?.weekendDays ?? [0, 6];
  const first = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, 1));
  const days = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
  const lead = first.getUTCDay();
  const trail = (7 - ((lead + days) % 7)) % 7;

  const goMonth = (next: string) => {
    setM(next);
    setSelected(next === today.slice(0, 7) ? today : `${next}-01`);
  };

  const activeDate = selected.startsWith(m) ? selected : (m === today.slice(0, 7) ? today : `${m}-01`);
  const activeWeekday = new Date(activeDate + 'T00:00:00Z').getUTCDay();
  const isActiveWeekend = weekendDays.includes(activeWeekday);
  const activeLabel = new Date(activeDate + 'T00:00:00Z').toLocaleDateString('en-IN', {
    weekday: 'long',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

  return (
    <Card
      title="Leave calendar"
      actions={
        <div className="cal-nav">
          <button
            type="button"
            className="btn sm"
            onClick={() => goMonth(thisMonth())}
            disabled={m === thisMonth() && activeDate === today}
          >
            Today
          </button>
          <button type="button" className="btn sm" onClick={() => goMonth(shiftMonth(m, -1))} aria-label="Previous month">‹</button>
          <span className="cal-month">{fmonth(m)}</span>
          <button type="button" className="btn sm" onClick={() => goMonth(shiftMonth(m, 1))} aria-label="Next month">›</button>
        </div>
      }
    >
      <Async q={q}>
        {(d) => {
          const monthHolidays: any[] = d.holidays || [];
          const allYearHolidays: any[] = yearHols.data?.items || monthHolidays;
          const activeHoliday = monthHolidays.find((h: any) => h.date === activeDate);
          const activeLeaves = d.leaves.filter((l: any) => l.from <= activeDate && l.to >= activeDate);
          return (
            <div className="cal-split">
              <div className="cal-main">
                <div className="cal-wrap">
                  <div className="cal">
                    {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((x) => (
                      <div className="h" key={x}>{x}</div>
                    ))}
                    {Array.from({ length: lead }).map((_, i) => (
                      <div className="d-empty" key={'x' + i} aria-hidden="true" />
                    ))}
                    {Array.from({ length: days }).map((_, i) => {
                      const date = `${m}-${String(i + 1).padStart(2, '0')}`;
                      const wd = new Date(date + 'T00:00:00Z').getUTCDay();
                      const hol = monthHolidays.find((h: any) => h.date === date);
                      const ls = d.leaves.filter((l: any) => l.from <= date && l.to >= date);
                      const isWeekend = weekendDays.includes(wd);
                      const isToday = date === today;
                      const isSelected = date === activeDate;
                      return (
                        <button
                          type="button"
                          key={date}
                          onClick={() => setSelected(date)}
                          aria-pressed={isSelected}
                          aria-label={`${fdate(date)}${hol ? `, Holiday: ${hol.name}` : isWeekend ? ', Weekend' : ', Working day'}${ls.length ? `, ${ls.length} leave entries` : ''}`}
                          className={`d ${hol ? 'holiday' : isWeekend ? 'off' : ''} ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''}`}
                        >
                          <div className="cal-d-head">
                            <b>{i + 1}</b>
                            {isToday && <span className="cal-today-tag">Today</span>}
                          </div>
                          <div className="cal-chips">
                            {hol && <span className="chip info" title={`Holiday: ${hol.name}`}>{hol.name}</span>}
                            {ls.slice(0, hol ? 1 : 2).map((l: any) => (
                              <span
                                key={l._id}
                                className={`chip ${l.status === 'Approved' ? 'good' : 'warn'}`}
                                title={`${l.employeeId?.name} · ${l.type} · ${l.status}`}
                              >
                                {l.employeeId?.name?.split(' ')[0]} {l.type}
                              </span>
                            ))}
                            {ls.length > (hol ? 1 : 2) && <span className="cal-more">+{ls.length - (hol ? 1 : 2)} more</span>}
                          </div>
                        </button>
                      );
                    })}
                    {Array.from({ length: trail }).map((_, i) => (
                      <div className="d-empty" key={'t' + i} aria-hidden="true" />
                    ))}
                  </div>
                </div>

                <div className="cal-legend">
                  <span className="cal-legend-work"><i /> Working day</span>
                  <span><i className="chip info">Holiday</i> Scheduled holiday</span>
                  <span className="cal-legend-off"><i /> Weekend / Off</span>
                  <span><i className="chip good">Approved</i> Approved leave</span>
                  <span><i className="chip warn">Pending</i> Pending leave</span>
                </div>
              </div>

              <div className="cal-detail" aria-live="polite">
                <div className="cal-detail-h">
                  <div>
                    <strong>{activeLabel}</strong>
                    <div className="cal-detail-meta">
                      {activeHoliday ? (
                        <Pill kind="info">Holiday · {activeHoliday.name}</Pill>
                      ) : isActiveWeekend ? (
                        <Pill>Weekend</Pill>
                      ) : (
                        <Pill kind="good">Working day</Pill>
                      )}
                    </div>
                  </div>
                  <div className="row">
                    {canApply && (
                      <button type="button" className="btn sm primary" onClick={() => onApplyDate(activeDate)}>
                        Apply leave
                      </button>
                    )}
                    {isHr && !activeHoliday && (
                      <button type="button" className="btn sm" onClick={() => onAddHoliday(activeDate)}>
                        Add holiday
                      </button>
                    )}
                  </div>
                </div>

                {activeLeaves.length > 0 ? (
                  <div className="cal-detail-list">
                    {activeLeaves.map((l: any) => (
                      <div key={l._id} className="cal-detail-item">
                        <div>
                          <b>{l.employeeId?.name || 'Employee'}</b>{' '}
                          <span className="muted sm">{l.employeeId?.code}</span>
                          <div className="muted sm">
                            {LEAVE_TYPES[l.type] || l.type} · {fdate(l.from)}{l.to !== l.from ? ` – ${fdate(l.to)}` : ''}{l.halfDay ? ' (half day)' : ''} · {l.days} {l.days === 1 ? 'day' : 'days'}
                          </div>
                          {l.reason && <div className="sm">{l.reason}</div>}
                        </div>
                        <Pill>{l.status}</Pill>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="muted sm">No leave requests scheduled for this date.</p>
                )}

                <div className="cal-hol-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <b className="sm">Scheduled holidays ({year})</b>
                    <span className="sm muted">{monthHolidays.length} in {fmonth(m)}</span>
                  </div>
                  {allYearHolidays.length > 0 ? (
                    <div className="cal-hol-list">
                      {allYearHolidays.map((h: any) => (
                        <button
                          key={h._id || h.date}
                          type="button"
                          className={`cal-hol-btn ${h.date === activeDate ? 'on' : ''}`}
                          onClick={() => {
                            setM(h.date.slice(0, 7));
                            setSelected(h.date);
                          }}
                        >
                          <span>
                            <b>{h.name}</b>
                            <span className="sm muted" style={{ marginLeft: 8 }}>{fdate(h.date)}</span>
                          </span>
                          <Pill kind="info">{h.date.startsWith(m) ? 'This month' : 'Holiday'}</Pill>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="muted sm" style={{ margin: 0 }}>No holidays scheduled for {year}.</p>
                  )}
                </div>
              </div>
            </div>
          );
        }}
      </Async>
    </Card>
  );
}

export function Leave() {
  const me = useMe();
  const role = me.user.role;
  const [tab, setTab] = useState<'mine' | 'team' | 'calendar' | 'holidays'>(me.employee ? 'mine' : 'team');
  const mine = useGet<any>(tab === 'mine' && me.employee ? '/leave?mine=1' : null);
  const team = useGet<any>(tab === 'team' ? '/leave' : null);
  const year = +todayIST().slice(0, 4);
  const hols = useGet<any>(tab === 'holidays' ? `/holidays?year=${year}` : null);
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const [sp, setSp] = useSearchParams();
  useEffect(() => {
    if (sp.get('apply') === '1' && me.employee) {
      open({ kind: 'apply' });
      setSp({}, { replace: true });
    }
  }, [sp, setSp, me.employee, open]);
  const tabs: ['mine' | 'team' | 'calendar' | 'holidays', string][] = [];
  if (me.employee) tabs.push(['mine', 'My leave']);
  if (role !== 'employee') tabs.push(['team', role === 'hr' ? 'All requests' : 'Team requests']);
  tabs.push(['calendar', 'Calendar'], ['holidays', 'Holidays']);
  const cols = (showWho: boolean) => [
    ...(showWho ? [{ h: 'Employee', f: (r: any) => <span className="nowrap">{r.employeeId?.name} <span className="muted sm">{r.employeeId?.code}</span></span> }] : []),
    { h: 'Type', f: (r: any) => <span className="nowrap">{r.type}</span> },
    { h: 'Dates', f: (r: any) => <span className="nowrap">{`${fdate(r.from)}${r.to !== r.from ? ' – ' + fdate(r.to) : ''}${r.halfDay ? ' (half)' : ''}`}</span> },
    { h: 'Working days', k: 'days', num: true },
    { h: 'Reason', f: (r: any) => <><ClampText text={r.reason} title="Leave reason" />{r.overlappingPeers?.length > 0 && <div className="sm" style={{ color: 'var(--warn)' }}>⚠ Overlaps with {r.overlappingPeers.join(', ')}</div>}</> },
    { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
    {
      h: '',
      f: (r: any) => {
        const own = String(r.employeeId?._id || r.employeeId) === me.employee?.id;
        return (
          <div className="inline" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
            {r.status === 'Pending' && !own && <><button className="btn sm" onClick={() => (role === 'hr' ? open({ kind: 'approve', r }) : act(() => post(`/leave/${r._id}/approve`), 'Leave approved'))}>Approve</button><button className="btn sm" onClick={() => open({ kind: 'reject', id: r._id })}>Reject</button></>}
            {r.status === 'Rejected' && !own && role === 'hr' && <button className="btn sm" onClick={() => open({ kind: 'reconsider', id: r._id })}>Reconsider</button>}
            {(r.status === 'Pending' || r.status === 'Approved') && (own || role === 'hr') && <button className="btn sm ghost" onClick={() => open({ kind: 'cancel', id: r._id })}>Cancel</button>}
            {r.history?.length > 0 && <button className="btn sm ghost" onClick={() => open({ kind: 'history', r })}>History</button>}
          </div>
        );
      },
    },
  ];
  return (
    <>
      <PageHead title="Leave" actions={me.employee && <button className="btn primary" onClick={() => open({ kind: 'apply' })}>Apply for leave</button>} />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'mine' && (
        <>
          <Balances />
          <Card title="My requests"><Async q={mine}>{(d) => <TableWrap rows={d.items} cols={cols(false)} />}</Async></Card>
        </>
      )}
      {tab === 'team' && <Card title="Requests"><Async q={team}>{(d) => <TableWrap rows={d.items} cols={cols(true)} />}</Async></Card>}
      {tab === 'calendar' && (
        <Calendar
          canApply={!!me.employee}
          isHr={role === 'hr'}
          onApplyDate={(date) => open({ kind: 'apply', from: date, to: date })}
          onAddHoliday={(date) => open({ kind: 'holiday', date })}
        />
      )}
      {tab === 'holidays' && (
        <Card title={`Holidays ${year}`} actions={role === 'hr' && <button className="btn sm" onClick={() => open({ kind: 'holiday' })}>Add holiday</button>}>
          <Async q={hols}>
            {(d) => <TableWrap rows={d.items} cols={[{ h: 'Date', f: (r: any) => <span className="nowrap">{fdate(r.date)}</span> }, { h: 'Holiday', k: 'name' }, { h: 'Day', f: (r: any) => new Date(r.date + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' }) }, ...(role === 'hr' ? [{ h: '', f: (r: any) => <button className="btn sm ghost" onClick={() => act(() => del(`/holidays/${r._id}`), 'Holiday removed')}>Remove</button> }] : [])]} />}
          </Async>
        </Card>
      )}
      {dlg?.kind === 'apply' && (
        <ApplyLeaveModal
          initialDate={dlg.from}
          onClose={close}
          onSubmit={async (body) => {
            await act(() => post('/leave', body), 'Leave request submitted');
            close();
          }}
        />
      )}
      {dlg?.kind === 'approve' && <Confirm title="Approve leave request?" message={`Approve ${dlg.r.employeeId?.name ? `${dlg.r.employeeId.name}'s ` : ''}${dlg.r.type} leave (${fdate(dlg.r.from)}${dlg.r.to !== dlg.r.from ? ' – ' + fdate(dlg.r.to) : ''})?`} ok="Approve" onClose={close} onConfirm={() => act(() => post(`/leave/${dlg.r._id}/approve`), 'Leave approved')} />}
      {dlg?.kind === 'reject' && <Confirm title="Reject leave" message="The reason is shown to the employee." ok="Reject" danger reason="required" onClose={close} onConfirm={(reason) => act(() => post(`/leave/${dlg.id}/reject`, { reason }), 'Leave rejected')} />}
      {dlg?.kind === 'reconsider' && <Confirm title="Reconsider leave request?" message="This moves the rejected leave request back to Pending Approval while preserving the rejection history." ok="Reconsider" reason="optional" onClose={close} onConfirm={(reason) => act(() => post(`/leave/${dlg.id}/reconsider`, { reason }), 'Leave reopened for review')} />}
      {dlg?.kind === 'history' && (
        <Modal title="Leave decision history" wide onClose={close}>
          <Table
            rows={[...(dlg.r.history || [])].reverse()}
            empty="No decision history recorded."
            cols={[
              { h: 'When', f: (h: any) => fdt(h.at) },
              { h: 'Action', f: (h: any) => <Pill>{h.action}</Pill> },
              { h: 'By', f: (h: any) => `${h.byName || '—'} (${h.role || '—'})` },
              { h: 'Note', f: (h: any) => h.note || '—' },
            ]}
          />
        </Modal>
      )}
      {dlg?.kind === 'cancel' && <Confirm title="Cancel leave" message="Cancelling releases the reserved balance." ok="Cancel leave" danger onClose={close} onConfirm={() => act(() => post(`/leave/${dlg.id}/cancel`), 'Leave cancelled')} />}
      {dlg?.kind === 'holiday' && <FormModal title="Add holiday" onClose={close} initial={dlg.date ? { date: dlg.date } : undefined} fields={[{ n: 'date', l: 'Date', t: 'date', req: true }, { n: 'name', l: 'Name', req: true }]} onSubmit={(v) => act(() => post('/holidays', v), 'Holiday added')} />}
    </>
  );
}
const TableWrap = ({ rows, cols }: { rows: any[]; cols: any[] }) => <Table rows={rows} cols={cols} empty="Nothing here yet." />;
