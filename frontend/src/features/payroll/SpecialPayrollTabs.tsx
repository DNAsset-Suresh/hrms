import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Async, Card, Confirm, FormModal, KV, Kpi, Modal, Pill, Table } from '../../components/ui';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { useEmployeeOptions } from '../../hooks/options';
import { del, patch, post } from '../../services/api';
import { fdt, fmonth, inr, shiftMonth, thisMonth, todayIST } from '../../services/format';

function SpecialRunDetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useGet<any>(`/payroll/special/${id}`);
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();

  return (
    <Modal title="Special payroll run" wide onClose={onClose}>
      <Async q={q}>
        {({ run, lines }) => (
          <>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div>
                <b className="mono">{run.runCode}</b> · <b>{run.title || run.paymentType}</b>{' '}
                <Pill>{run.status}</Pill>
              </div>
              <span className="sm muted">{run.kind} · {fmonth(run.period)}</span>
            </div>
            {run.rejectionReason && (
              <div className="alert bad">
                <b>Rejected</b>
                <span>{run.rejectionReason}</span>
              </div>
            )}
            {run.failureReason && (
              <div className="alert warn">
                <b>Payment failed</b>
                <span>{run.failureReason}</span>
              </div>
            )}
            <div className="kpis">
              <Kpi label="Employees" value={run.totals?.employees ?? lines.length} />
              <Kpi label="Gross" value={inr(run.totals?.gross)} />
              <Kpi label="Deductions" value={inr(run.totals?.deductions)} />
              <Kpi label="Net pay" value={inr(run.totals?.net)} />
            </div>
            <KV
              rows={[
                ['Payment type', run.paymentType || '—'],
                ['Payment date', run.paymentDate || '—'],
                ['Payment reference', run.paymentRef || '—'],
                ['Reason', run.reason || '—'],
                ...(run.hrNotes ? ([['HR notes', run.hrNotes]] as [string, string][]) : []),
              ]}
            />
            <Table
              rows={lines}
              cols={[
                { h: 'Employee', f: (l: any) => <>{l.snapshot.name} <span className="sm muted">{l.snapshot.code}</span></> },
                { h: 'Dept', f: (l: any) => l.snapshot.dept },
                { h: 'Gross', f: (l: any) => inr(l.grossPaise), num: true },
                { h: 'Deductions', f: (l: any) => inr(l.totalDeductionsPaise), num: true },
                { h: 'Net pay', f: (l: any) => inr(l.netPaise), num: true },
                ...(run.status === 'Paid'
                  ? [{ h: 'Payslip', f: (l: any) => <Link className="btn sm" to={`/payroll/payslip/${l._id}`}>View payslip</Link> }]
                  : []),
              ]}
            />
            {run.approvalHistory?.length > 0 && (
              <div className="card" style={{ padding: 12 }}>
                <b className="sm">Approval &amp; processing history</b>
                <div className="list" style={{ marginTop: 6 }}>
                  {[...run.approvalHistory].reverse().map((h: any, i: number) => (
                    <div key={i}>
                      <span><Pill>{h.action}</Pill> · {h.byName}{h.note ? ` — ${h.note}` : ''}</span>
                      <span className="sm muted">{fdt(h.at)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="dlg-actions">
              {(run.status === 'Draft' || run.status === 'Rejected') && (
                <>
                  <button type="button" className="btn" onClick={() => open({ kind: 'edit' })}>Edit</button>
                  <button type="button" className="btn danger" onClick={() => open({ kind: 'discard' })}>Discard</button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => act(() => post(`/payroll/special/${run._id}/submit`), 'Submitted for approval')}
                  >
                    Submit for approval
                  </button>
                </>
              )}
              {run.status === 'Pending Approval' && (
                <>
                  <button type="button" className="btn danger" onClick={() => open({ kind: 'reject' })}>Reject</button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => act(() => post(`/payroll/special/${run._id}/approve`), 'Approved')}
                  >
                    Approve
                  </button>
                </>
              )}
              {(run.status === 'Approved' || run.status === 'Failed') && (
                <button type="button" className="btn primary" onClick={() => open({ kind: 'process' })}>
                  {run.status === 'Failed' ? 'Retry payment' : 'Process payment'}
                </button>
              )}
            </div>

            {dlg?.kind === 'edit' && (
              <FormModal
                title={`Edit ${run.runCode}`}
                ok="Save changes"
                onClose={close}
                initial={{
                  title: run.title || '',
                  paymentDate: run.paymentDate || todayIST(),
                  reason: run.reason || '',
                  hrNotes: run.hrNotes || '',
                }}
                fields={[
                  { n: 'title', l: 'Title', req: true },
                  { n: 'paymentDate', l: 'Payment date', t: 'date', req: true },
                  { n: 'reason', l: 'Reason', t: 'textarea', req: true },
                  { n: 'hrNotes', l: 'HR notes' },
                ]}
                onSubmit={(v) => act(() => patch(`/payroll/special/${run._id}`, v), 'Run updated')}
              />
            )}
            {dlg?.kind === 'reject' && (
              <Confirm
                title="Reject payroll run?"
                message="Provide a reason. The run can be edited and resubmitted."
                ok="Reject"
                danger
                reason="required"
                onClose={close}
                onConfirm={(note) => act(() => post(`/payroll/special/${run._id}/reject`, { note }), 'Run rejected')}
              />
            )}
            {dlg?.kind === 'process' && (
              <FormModal
                title="Process payment"
                ok="Mark as paid"
                onClose={close}
                initial={{ paymentDate: run.paymentDate || todayIST() }}
                fields={[
                  { n: 'paymentRef', l: 'Payment reference (UTR / Batch ID)', req: true },
                  { n: 'paymentDate', l: 'Payment date', t: 'date', req: true },
                ]}
                onSubmit={(v) => act(() => post(`/payroll/special/${run._id}/process`, v), 'Payment recorded & payslips issued')}
              />
            )}
            {dlg?.kind === 'discard' && (
              <Confirm
                title="Discard payroll run?"
                message={`Delete ${run.runCode}?`}
                ok="Discard"
                danger
                onClose={close}
                onConfirm={async () => {
                  await act(() => del(`/payroll/special/${run._id}`), 'Run discarded');
                  onClose();
                }}
              />
            )}
          </>
        )}
      </Async>
    </Modal>
  );
}

function CreateOffcycleModal({ types, onClose }: { types: string[]; onClose: () => void }) {
  const act = useAction();
  const { opts } = useEmployeeOptions();
  const [employeeId, setEmployeeId] = useState('');
  const [period, setPeriod] = useState(shiftMonth(thisMonth(), -1));
  const [paymentType, setPaymentType] = useState(types[0] || 'Missed Salary');
  const [paymentDate, setPaymentDate] = useState(todayIST());
  const [basic, setBasic] = useState('');
  const [allowances, setAllowances] = useState('');
  const [extraDeductions, setExtraDeductions] = useState('0');
  const [applyStatutory, setApplyStatutory] = useState(true);
  const [reason, setReason] = useState('');
  const [hrNotes, setHrNotes] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const runPreview = async () => {
    setErr('');
    if (!employeeId) { setErr('Select an employee first.'); return; }
    setBusy(true);
    try {
      const p = await post<any>('/payroll/special/preview-offcycle', {
        employeeId,
        period,
        paymentType,
        ...(basic !== '' ? { basic: Number(basic) } : {}),
        ...(allowances !== '' ? { allowances: Number(allowances) } : {}),
        extraDeductions: Number(extraDeductions || 0),
        applyStatutory,
      });
      setPreview(p);
    } catch (e: any) {
      setErr(e?.message || 'Could not calculate preview.');
    } finally {
      setBusy(false);
    }
  };

  const submit = async (submitForApproval: boolean) => {
    setErr('');
    if (!employeeId || !reason.trim()) { setErr('Employee and reason are required.'); return; }
    setBusy(true);
    try {
      await act(
        () =>
          post('/payroll/special/offcycle', {
            employeeId,
            period,
            paymentType,
            paymentDate,
            ...(basic !== '' ? { basic: Number(basic) } : {}),
            ...(allowances !== '' ? { allowances: Number(allowances) } : {}),
            extraDeductions: Number(extraDeductions || 0),
            applyStatutory,
            reason,
            hrNotes,
            submitForApproval,
          }),
        submitForApproval ? 'Off-cycle payroll submitted for approval' : 'Off-cycle draft saved',
      );
      onClose();
    } catch (e: any) {
      setErr(e?.message || 'Could not create off-cycle payroll.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="New Off-cycle Payroll" wide onClose={onClose}>
      <div className="grid-form">
        <div className="fld">
          <label htmlFor="oc-emp">Employee *</label>
          <select id="oc-emp" value={employeeId} onChange={(e) => { setEmployeeId(e.target.value); setPreview(null); }}>
            {opts('Select employee…').map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="oc-period">Original salary period *</label>
          <input id="oc-period" type="month" value={period} onChange={(e) => { setPeriod(e.target.value); setPreview(null); }} />
        </div>
        <div className="fld">
          <label htmlFor="oc-type">Payment type *</label>
          <select id="oc-type" value={paymentType} onChange={(e) => { setPaymentType(e.target.value); setPreview(null); }}>
            {types.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="oc-date">Payment date *</label>
          <input id="oc-date" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="oc-basic">Basic salary override (₹, optional)</label>
          <input id="oc-basic" type="number" min={0} placeholder="Auto from salary structure" value={basic} onChange={(e) => setBasic(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="oc-allow">Allowances override (₹, optional)</label>
          <input id="oc-allow" type="number" min={0} placeholder="Auto (HRA + Special)" value={allowances} onChange={(e) => setAllowances(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="oc-ded">Additional deductions (₹)</label>
          <input id="oc-ded" type="number" min={0} value={extraDeductions} onChange={(e) => setExtraDeductions(e.target.value)} />
        </div>
        <div className="fld" style={{ justifyContent: 'end' }}>
          <label className="chk">
            <input type="checkbox" checked={applyStatutory} onChange={(e) => setApplyStatutory(e.target.checked)} />
            Apply statutory deductions (PF / ESI / PT / TDS)
          </label>
        </div>
        <div className="fld full">
          <label htmlFor="oc-reason">Reason for off-cycle payment *</label>
          <textarea id="oc-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <div className="fld full">
          <label htmlFor="oc-notes">HR notes (optional)</label>
          <input id="oc-notes" type="text" value={hrNotes} onChange={(e) => setHrNotes(e.target.value)} />
        </div>
      </div>

      <div className="row">
        <button type="button" className="btn" disabled={busy} onClick={runPreview}>
          {busy ? 'Calculating…' : 'Calculate preview'}
        </button>
      </div>

      {preview && (
        <div className="card" style={{ padding: 14 }}>
          {preview.warnings?.map((w: string) => (
            <div key={w} className="alert warn"><span>{w}</span></div>
          ))}
          <div className="kpis">
            <Kpi label="Gross earnings" value={inr(preview.grossPaise)} />
            <Kpi label="Deductions" value={inr(preview.totalDeductionsPaise)} />
            <Kpi label="Net payable" value={inr(preview.netPaise)} />
            <Kpi label="Remaining balance" value={inr(preview.remainingBalancePaise)} />
          </div>
        </div>
      )}

      {err && <div className="form-err" role="alert">{err}</div>}
      <div className="dlg-actions">
        <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn" disabled={busy} onClick={() => submit(false)}>Save draft</button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => submit(true)}>Submit for approval</button>
      </div>
    </Modal>
  );
}

function CreateSupplementalModal({ types, onClose }: { types: string[]; onClose: () => void }) {
  const act = useAction();
  const { items: empItems } = useEmployeeOptions();
  const [title, setTitle] = useState('');
  const [earningType, setEarningType] = useState(types[0] || 'Performance Bonus');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [period, setPeriod] = useState(thisMonth());
  const [paymentDate, setPaymentDate] = useState(todayIST());
  const [amountType, setAmountType] = useState<'Fixed' | 'Percentage'>('Fixed');
  const [amountValue, setAmountValue] = useState('');
  const [extraDeductions, setExtraDeductions] = useState('0');
  const [applyTds, setApplyTds] = useState(true);
  const [reason, setReason] = useState('');
  const [hrNotes, setHrNotes] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const toggleEmp = (id: string) => {
    setPreview(null);
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runPreview = async () => {
    setErr('');
    if (!selectedIds.length || !amountValue || Number(amountValue) <= 0) {
      setErr('Select at least one employee and enter a positive amount.');
      return;
    }
    setBusy(true);
    try {
      const p = await post<any>('/payroll/special/preview-supplemental', {
        employeeIds: selectedIds,
        period,
        earningType,
        amountType,
        amountValue: Number(amountValue),
        extraDeductions: Number(extraDeductions || 0),
        applyTds,
      });
      setPreview(p);
    } catch (e: any) {
      setErr(e?.message || 'Could not calculate preview.');
    } finally {
      setBusy(false);
    }
  };

  const submit = async (submitForApproval: boolean) => {
    setErr('');
    if (!title.trim() || !selectedIds.length || !amountValue || !reason.trim()) {
      setErr('Title, employees, amount, and reason are required.');
      return;
    }
    setBusy(true);
    try {
      await act(
        () =>
          post('/payroll/special/supplemental', {
            title: title.trim(),
            earningType,
            employeeIds: selectedIds,
            period,
            paymentDate,
            amountType,
            amountValue: Number(amountValue),
            extraDeductions: Number(extraDeductions || 0),
            applyTds,
            reason,
            hrNotes,
            submitForApproval,
          }),
        submitForApproval ? 'Supplemental payroll submitted for approval' : 'Supplemental draft saved',
      );
      onClose();
    } catch (e: any) {
      setErr(e?.message || 'Could not create supplemental payroll.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="New Supplemental Payroll" wide onClose={onClose}>
      <div className="grid-form">
        <div className="fld">
          <label htmlFor="sp-title">Supplemental payroll name *</label>
          <input id="sp-title" type="text" placeholder="e.g. Q4 Performance Bonus" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="sp-type">Earning type *</label>
          <select id="sp-type" value={earningType} onChange={(e) => setEarningType(e.target.value)}>
            {types.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="sp-period">Salary period *</label>
          <input id="sp-period" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="sp-date">Payment date *</label>
          <input id="sp-date" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="sp-amttype">Amount type *</label>
          <select id="sp-amttype" value={amountType} onChange={(e) => { setAmountType(e.target.value as any); setPreview(null); }}>
            <option value="Fixed">Fixed amount (₹)</option>
            <option value="Percentage">Percentage of monthly gross (%)</option>
          </select>
        </div>
        <div className="fld">
          <label htmlFor="sp-amt">{amountType === 'Percentage' ? 'Percentage (%) *' : 'Amount (₹) *'}</label>
          <input id="sp-amt" type="number" min={1} step="0.01" value={amountValue} onChange={(e) => { setAmountValue(e.target.value); setPreview(null); }} />
        </div>
        <div className="fld">
          <label htmlFor="sp-ded">Additional deductions per employee (₹)</label>
          <input id="sp-ded" type="number" min={0} value={extraDeductions} onChange={(e) => setExtraDeductions(e.target.value)} />
        </div>
        <div className="fld" style={{ justifyContent: 'end' }}>
          <label className="chk" style={{ minHeight: 38 }}>
            <input type="checkbox" checked={applyTds} onChange={(e) => setApplyTds(e.target.checked)} />
            <span>Apply TDS tax rule projection</span>
          </label>
        </div>
        <div className="fld full">
          <label>Select employees ({selectedIds.length} selected) *</label>
          <div style={{ maxHeight: 150, overflowY: 'auto', border: '1px solid var(--line-2)', borderRadius: 8, padding: 8, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 4 }}>
            {empItems.map((e: any) => (
              <label key={e.id} className="chk sm">
                <input type="checkbox" checked={selectedIds.includes(e.id)} onChange={() => toggleEmp(e.id)} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name} ({e.code})</span>
              </label>
            ))}
          </div>
        </div>
        <div className="fld full">
          <label htmlFor="sp-reason">Reason / description *</label>
          <textarea id="sp-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <div className="fld full">
          <label htmlFor="sp-notes">HR notes (optional)</label>
          <input id="sp-notes" type="text" value={hrNotes} onChange={(e) => setHrNotes(e.target.value)} />
        </div>
      </div>

      <div className="row">
        <button type="button" className="btn" disabled={busy} onClick={runPreview}>
          {busy ? 'Calculating…' : 'Preview calculations'}
        </button>
      </div>

      {preview && (
        <div className="card" style={{ padding: 14 }}>
          <div className="kpis">
            <Kpi label="Employees" value={preview.totals.employees} />
            <Kpi label="Total gross" value={inr(preview.totals.gross)} />
            <Kpi label="Total deductions" value={inr(preview.totals.deductions)} />
            <Kpi label="Total net pay" value={inr(preview.totals.net)} />
          </div>
          <Table
            rows={preview.lines}
            cols={[
              { h: 'Employee', f: (l: any) => `${l.name} (${l.code})` },
              { h: 'Gross', f: (l: any) => inr(l.grossPaise), num: true },
              { h: 'TDS + Ded', f: (l: any) => inr(l.totalDeductionsPaise), num: true },
              { h: 'Net pay', f: (l: any) => inr(l.netPaise), num: true },
            ]}
          />
        </div>
      )}

      {err && <div className="form-err" role="alert">{err}</div>}
      <div className="dlg-actions">
        <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn" disabled={busy} onClick={() => submit(false)}>Save draft</button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => submit(true)}>Submit for approval</button>
      </div>
    </Modal>
  );
}

export function SpecialPayrollTab({ kind }: { kind: 'Off-cycle' | 'Supplemental' }) {
  const { items: empItems } = useEmployeeOptions();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [paymentType, setPaymentType] = useState('');
  const [period, setPeriod] = useState('');
  const [viewId, setViewId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const params = new URLSearchParams({
    kind,
    ...(status ? { status } : {}),
    ...(paymentType ? { paymentType } : {}),
    ...(period ? { period } : {}),
    ...(search.trim() ? { q: search.trim() } : {}),
  });
  const q = useGet<any>(`/payroll/special?${params.toString()}`);

  return (
    <>
      <Async q={q}>
        {(d) => {
          const types: string[] = kind === 'Off-cycle' ? d.offcycleTypes : d.supplementalTypes;
          const s = d.summary || {};
          return (
            <div className="stack">
              <div className="kpis">
                <Kpi label={`Total ${kind} Runs`} value={s.totalRuns ?? 0} />
                {kind === 'Supplemental' && <Kpi label="Total Employees" value={s.totalEmployees ?? 0} />}
                {kind === 'Supplemental' && <Kpi label="Total Earnings" value={inr(s.totalGrossPaise ?? 0)} />}
                <Kpi label="Pending Approval" value={s.pendingApproval ?? 0} />
                {kind === 'Off-cycle' && <Kpi label="Approved" value={s.approved ?? 0} />}
                {kind === 'Off-cycle' && <Kpi label="Processing" value={s.processing ?? 0} />}
                <Kpi label="Paid" value={s.paid ?? 0} />
                <Kpi label="Failed" value={s.failed ?? 0} />
              </div>

              <Card
                title={`${kind} Payroll`}
                actions={
                  <button type="button" className="btn primary sm" onClick={() => setCreateOpen(true)}>
                    New {kind} Payroll
                  </button>
                }
              >
                <div className="filters">
                  <input
                    type="search"
                    list={`sp-emp-suggest-${kind}`}
                    placeholder="Search ID, employee, or type…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <datalist id={`sp-emp-suggest-${kind}`}>
                    {empItems.map((e: any) => (
                      <option key={`${e.id}-name`} value={e.name}>{`${e.name} (${e.code})`}</option>
                    ))}
                    {empItems.map((e: any) => (
                      <option key={`${e.id}-code`} value={e.code}>{`${e.code} · ${e.name}`}</option>
                    ))}
                  </datalist>
                  <input type="month" aria-label="Filter by period" value={period} onChange={(e) => setPeriod(e.target.value)} />
                  <select aria-label="Filter by payment type" value={paymentType} onChange={(e) => setPaymentType(e.target.value)}>
                    <option value="">All types</option>
                    {types.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
                    <option value="">All statuses</option>
                    {['Draft', 'Pending Approval', 'Approved', 'Processing', 'Paid', 'Rejected', 'Failed'].map((st) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                </div>

                <div className="tbl-compact">
                  <Table
                    rows={d.items || []}
                    empty={`No ${kind.toLowerCase()} payroll runs yet.`}
                    cols={[
                      { h: 'Run ID', f: (r: any) => <span className="mono sm nowrap">{r.runCode || '—'}</span> },
                      { h: 'Employee', f: (r: any) => <span className="nowrap">{r.employeeLabel}</span> },
                      { h: 'Period', f: (r: any) => <span className="nowrap">{r.period}</span> },
                      { h: kind === 'Off-cycle' ? 'Type' : 'Earning', f: (r: any) => <span className="nowrap">{r.paymentType}</span> },
                      { h: 'Gross', f: (r: any) => inr(r.totals?.gross), num: true },
                      { h: 'Deductions', f: (r: any) => inr(r.totals?.deductions), num: true },
                      { h: 'Net Pay', f: (r: any) => inr(r.totals?.net), num: true },
                      { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
                      { h: '', f: (r: any) => <button type="button" className="btn sm" onClick={() => setViewId(r._id)}>View</button> },
                    ]}
                  />
                </div>
              </Card>

              {createOpen && kind === 'Off-cycle' && (
                <CreateOffcycleModal types={types} onClose={() => setCreateOpen(false)} />
              )}
              {createOpen && kind === 'Supplemental' && (
                <CreateSupplementalModal types={types} onClose={() => setCreateOpen(false)} />
              )}
              {viewId && <SpecialRunDetailModal id={viewId} onClose={() => setViewId(null)} />}
            </div>
          );
        }}
      </Async>
    </>
  );
}

export function PayrollHistoryTab() {
  const [kindFilter, setKindFilter] = useState('');
  const q = useGet<any>(`/payroll/history${kindFilter ? `?kind=${encodeURIComponent(kindFilter)}` : ''}`);
  const [viewSpecialId, setViewSpecialId] = useState<string | null>(null);

  return (
    <Card
      title="Payroll History"
      actions={
        <select aria-label="Filter payroll history by type" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
          <option value="">All types</option>
          <option value="Regular">Regular</option>
          <option value="Off-cycle">Off-cycle</option>
          <option value="Supplemental">Supplemental</option>
        </select>
      }
    >
      <Async q={q}>
        {(d) => (
          <>
            <Table
              rows={d.items || []}
              empty="No payroll history recorded yet."
              cols={[
                { h: 'Reference', f: (r: any) => <span className="mono sm">{r.runCode || r.period}</span> },
                { h: 'Category', f: (r: any) => <Pill kind="info">{r.kind}</Pill> },
                { h: 'Title / Period', f: (r: any) => r.title || fmonth(r.period) },
                { h: 'Employees', f: (r: any) => r.totals?.employees ?? '—', num: true },
                { h: 'Gross', f: (r: any) => inr(r.totals?.gross), num: true },
                { h: 'Net Pay', f: (r: any) => inr(r.totals?.net), num: true },
                { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
                { h: 'Payment Ref', f: (r: any) => <span className="mono sm">{r.paymentRef || '—'}</span> },
                {
                  h: '',
                  f: (r: any) =>
                    r.kind === 'Off-cycle' || r.kind === 'Supplemental' ? (
                      <button type="button" className="btn sm" onClick={() => setViewSpecialId(r._id)}>View</button>
                    ) : null,
                },
              ]}
            />
            {viewSpecialId && <SpecialRunDetailModal id={viewSpecialId} onClose={() => setViewSpecialId(null)} />}
          </>
        )}
      </Async>
    </Card>
  );
}
