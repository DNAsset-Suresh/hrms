import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Async, Card, Confirm, FormModal, KV, Kpi, Modal, PageHead, Pill, Table, Tabs } from '../components/ui';
import { PayslipView } from '../features/payroll/PayslipView';
import { PayrollHistoryTab, SpecialPayrollTab } from '../features/payroll/SpecialPayrollTabs';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useEmployeeOptions } from '../hooks/options';
import { del, download, patch, post, saveBlob } from '../services/api';
import { fdate, fdt, fmonth, inr, shiftMonth, thisMonth, todayIST } from '../services/format';

function downloadSlip(line: any) {
  const el = document.getElementById('payslip');
  const css = Array.from(document.styleSheets).map((s) => { try { return Array.from(s.cssRules).map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Payslip ${line.snapshot.code} ${line.period}</title><style>${css} body{padding:24px;background:#fff}</style></head><body>${el?.outerHTML || ''}</body></html>`;
  saveBlob(new Blob([html], { type: 'text/html' }), `payslip-${line.snapshot.code}-${line.period}.html`);
}

export function PayslipPage() {
  const { id } = useParams();
  const q = useGet<any>(`/payroll/payslips/${id}`);
  const s = useGet<any>('/admin/settings');
  return (
    <>
      <PageHead title="Payslip" actions={<><Link className="btn" to="/payroll">Back</Link><button className="btn" onClick={() => window.print()}>Print / Save PDF</button>{q.data && <button className="btn primary" onClick={() => downloadSlip(q.data)}>Download</button>}</>} />
      <Card><Async q={q}>{(l) => <PayslipView line={l} company={s.data?.company} />}</Async></Card>
    </>
  );
}

function MyPayslips() {
  const q = useGet<any>('/payroll/payslips');
  return (
    <Card title="My payslips">
      <Async q={q}>{(d) => <Table rows={d.items} empty="No locked or paid payslips yet." cols={[{ h: 'Period', f: (r: any) => fmonth(r.period) }, { h: 'Type', f: (r: any) => <Pill kind="info">{r.kind || 'Regular'}</Pill> }, { h: 'Ref / Payment', f: (r: any) => r.runCode || r.paymentType || 'Monthly' }, { h: 'Paid days', f: (r: any) => r.paidDays || '—', num: true }, { h: 'Gross', f: (r: any) => inr(r.grossPaise), num: true }, { h: 'Net', f: (r: any) => inr(r.netPaise), num: true }, { h: '', f: (r: any) => <Link className="btn sm" to={`/payroll/payslip/${r._id}`}>View</Link> }]} />}</Async>
    </Card>
  );
}

function isPayrollWindowOpenClient() {
  const day = Number(todayIST().slice(8, 10));
  return day >= 30 || day <= 2;
}

function RunDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useGet<any>(`/payroll/runs/${id}`);
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  return (
    <Modal title="Payroll run" onClose={onClose} wide>
      <Async q={q}>
        {({ run, lines, processingWindow }) => {
          const windowOpen = processingWindow?.open ?? isPayrollWindowOpenClient();
          return (
            <>
              <div className="row"><h2>{fmonth(run.period)}</h2><Pill>{run.status}</Pill><span className="sm muted">Calculated {fdt(run.calculatedAt)}{run.lockedAt ? ` · locked ${fdt(run.lockedAt)}` : ''}</span></div>
              {run.status === 'Draft' && !windowOpen && (
                <div className="alert warn">
                  <b>Payroll processing closed</b>
                  <span>Payroll locking and processing are allowed only from the 30th to the 2nd of the month (IST). Today is {fdate(processingWindow?.today || todayIST())}.</span>
                </div>
              )}
              {!run.ruleSnapshot?.verified && <div className="alert warn"><b>Statutory rules not verified</b><span>{run.ruleSnapshot?.source}</span></div>}
              <div className="kpis">
                <Kpi label="Employees" value={run.totals?.employees ?? 0} />
                <Kpi label="Gross" value={inr(run.totals?.gross)} />
                <Kpi label="Reimbursements" value={inr(run.totals?.reimbursements)} />
                <Kpi label="Net pay" value={inr(run.totals?.net)} />
                <Kpi label="PF / ESI / PT / TDS" value={<span style={{ fontSize: '.9rem' }}>{inr(run.totals?.pf)} / {inr(run.totals?.esi)} / {inr(run.totals?.pt)} / {inr(run.totals?.tds)}</span>} />
              </div>
              <Table
                rows={lines}
                cols={[
                  { h: 'Employee', f: (l: any) => <>{l.snapshot.name} <span className="muted sm">{l.snapshot.code}</span>{l.warnings?.map((w: string) => <div className="sm" key={w} style={{ color: 'var(--warn)' }}>⚠ {w}</div>)}</> },
                  { h: 'Paid / LOP', f: (l: any) => `${l.paidDays} / ${l.lopDays}`, num: true },
                  { h: 'Gross', f: (l: any) => inr(l.grossPaise), num: true },
                  { h: 'Reimb.', f: (l: any) => inr(l.reimbursementPaise), num: true },
                  { h: 'Adj.', f: (l: any) => inr(l.earnings.adjustment || 0), num: true },
                  { h: 'PF', f: (l: any) => inr(l.deductions.pf), num: true },
                  { h: 'ESI', f: (l: any) => inr(l.deductions.esi), num: true },
                  { h: 'PT', f: (l: any) => inr(l.deductions.pt), num: true },
                  { h: 'TDS', f: (l: any) => inr(l.deductions.tds), num: true },
                  { h: 'Net', f: (l: any) => <b>{inr(l.netPaise)}</b>, num: true },
                  ...(run.status === 'Locked' ? [{ h: '', f: (l: any) => <Link className="btn sm" to={`/payroll/payslip/${l._id}`}>Payslip</Link> }] : []),
                ]}
                empty="No eligible employees in this period."
              />
              <div className="dlg-actions">
                {run.status === 'Draft' && <>
                  <button className="btn ghost" onClick={() => open('discard')}>Discard draft</button>
                  <button className="btn primary" disabled={!windowOpen} title={!windowOpen ? 'Allowed only from the 30th to 2nd of the month' : undefined} onClick={() => open('lock')}>Review and lock</button>
                </>}
                {run.status === 'Locked' && <button className="btn" onClick={() => download(`/payroll/compliance/${run.period}/export/register`, `payroll-register-${run.period}.csv`)}>Download register (CSV)</button>}
              </div>
              {dlg === 'lock' && <Confirm title={`Lock payroll ${fmonth(run.period)}`} message="Locking publishes payslips, marks included reimbursements as paid, applies pending adjustments and makes this run permanent. It cannot be edited or recalculated afterwards." ok="Lock payroll" onClose={close} onConfirm={() => act(() => post(`/payroll/runs/${id}/lock`), 'Payroll locked')} />}
              {dlg === 'discard' && <Confirm title="Discard draft" message="Removes this draft and releases reserved reimbursements." danger ok="Discard" onClose={close} onConfirm={async () => { await act(() => del(`/payroll/runs/${id}`), 'Draft discarded'); onClose(); }} />}
            </>
          );
        }}
      </Async>
    </Modal>
  );
}

const RULE_STATUS_OPTIONS = [
  'Verified',
  'Pending Verification',
  'Not Applicable',
  'Registration Required',
  'Registration Completed',
] as const;

function Rules() {
  const q = useGet<any>('/payroll/rules');
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const [form, setForm] = useState<any>(null);
  const [openRule, setOpenRule] = useState<'pt' | 'tds' | 'pf' | 'esi' | null>(null);

  const openAddModal = (d: any) => {
    const meta = structuredClone(d.current.ruleMeta || d.defaults.ruleMeta || {});
    setForm({
      effectiveFrom: new Date().toISOString().slice(0, 10),
      effectiveTo: '',
      source: d.current.source || '',
      notes: '',
      ruleMeta: meta,
      rulesJson: JSON.stringify(d.current.rules, null, 2),
    });
    open(true);
  };

  const updateMetaField = (key: 'pf' | 'esi' | 'pt' | 'tds', field: string, value: any) => {
    setForm((prev: any) => ({
      ...prev,
      ruleMeta: {
        ...prev.ruleMeta,
        [key]: { ...prev.ruleMeta[key], [field]: value },
      },
    }));
  };

  return (
    <Async q={q}>
      {(d) => {
        const meta = d.current.ruleMeta || {};
        const pendingNames = (['pf', 'esi', 'pt', 'tds'] as const)
          .filter((k) => {
            const m = meta[k];
            if (!m) return true;
            return m.applicable ? m.verificationStatus !== 'Verified' && m.verificationStatus !== 'Registration Completed' : m.verificationStatus !== 'Not Applicable';
          })
          .map((k) => meta[k]?.ruleName || k.toUpperCase());

        return (
          <>
            <div className={`alert ${d.current.verified ? 'good' : 'warn'}`}>
              <b>
                {d.current.verified
                  ? 'All applicable statutory rules verified'
                  : `Statutory verification pending (${pendingNames.join(', ') || 'check rules'})`}
              </b>
              <span>Effective from {fdate(d.current.effectiveFrom)}. Source: {d.current.source}</span>
              <span className="sm">
                Active employees: {d.thresholdStatus?.activeEmployeeCount ?? '—'}. Unverified or unregistered EPF/ESI deductions remain disabled (`₹0`) to protect payroll.
              </span>
            </div>

            {(d.thresholdStatus?.epfReviewTriggered || d.thresholdStatus?.esiReviewTriggered) && (
              <div className="alert warn" role="alert">
                <b>Employee Threshold Review Required</b>
                <span>
                  {d.thresholdStatus?.esiReviewTriggered && 'Active employee count reached 10+ (ESIC applicability review required). '}
                  {d.thresholdStatus?.epfReviewTriggered && 'Active employee count reached 20+ (EPFO applicability review required).'}
                </span>
              </div>
            )}

            <Card title="Statutory Rule Verification & Applicability">
              <div className="stack">
                {(['pt', 'tds', 'pf', 'esi'] as const).map((k) => {
                  const m = meta[k];
                  if (!m) return null;
                  const isOpen = openRule === k;
                  return (
                    <div key={k} className="card" style={{ padding: 0, overflow: 'hidden' }}>
                      <button
                        type="button"
                        onClick={() => setOpenRule(isOpen ? null : k)}
                        aria-expanded={isOpen}
                        style={{
                          width: '100%',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 12,
                          padding: '12px 14px',
                          background: 'transparent',
                          border: 0,
                          textAlign: 'left',
                          cursor: 'pointer',
                          color: 'inherit',
                          font: 'inherit',
                        }}
                      >
                        <div>
                          <strong>{m.ruleName}</strong>
                          <div className="sm muted">
                            {m.registrationStatus} · Payroll Deduction: {m.applicable ? 'Active' : 'Disabled (₹0)'}
                          </div>
                        </div>
                        <div className="inline" style={{ flexWrap: 'nowrap', flexShrink: 0 }}>
                          <Pill>{m.verificationStatus}</Pill>
                          <span className="sm muted">{isOpen ? '▾' : '▸'}</span>
                        </div>
                      </button>
                      {isOpen && (
                        <div style={{ padding: '0 14px 14px', borderTop: '1px solid var(--line)', display: 'grid', gap: 8, paddingTop: 12 }}>
                          <KV
                            rows={[
                              ['Registration', m.registrationStatus],
                              ['Payroll Deduction', m.applicable ? 'Active' : 'Disabled (₹0)'],
                              ['Effective From', fdate(m.effectiveFrom)],
                              ...(m.effectiveTo ? ([['Effective To', fdate(m.effectiveTo)]] as [string, any][]) : []),
                              ['Official Source', m.sourceUrl ? <a key="u" href={m.sourceUrl} target="_blank" rel="noreferrer">{m.sourceName || m.sourceUrl}</a> : (m.sourceName || '—')],
                              ...(m.verifiedBy ? ([['Verified By', `${m.verifiedBy}${m.verifiedAt ? ` (${fdate(m.verifiedAt)})` : ''}`]] as [string, any][]) : []),
                            ]}
                          />
                          <p className="sm muted" style={{ margin: 0 }}>{m.reason}</p>
                          {m.notes && <p className="sm muted" style={{ margin: 0 }}>{m.notes}</p>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>

            <Card title="Rule sets" actions={<button className="btn sm" onClick={() => openAddModal(d)}>Add effective-dated rule set</button>}>
              <Table
                rows={d.items}
                empty="No custom rule sets stored; built-in DNAsset Chennai defaults apply."
                cols={[
                  { h: 'Effective from', f: (r: any) => fdate(r.effectiveFrom) },
                  { h: 'Overall status', f: (r: any) => <Pill>{r.verified ? 'Verified' : 'Pending / Partial'}</Pill> },
                  { h: 'Source', k: 'source' },
                  { h: 'Notes', k: 'notes' },
                ]}
              />
            </Card>

            {dlg && form && (
              <Modal title="New statutory rule set" wide onClose={close}>
                <form
                  className="form"
                  onSubmit={async (ev) => {
                    ev.preventDefault();
                    let rules: any;
                    try {
                      rules = JSON.parse(form.rulesJson);
                    } catch {
                      throw new Error('Rules must be valid JSON.');
                    }
                    await act(
                      () =>
                        post('/payroll/rules', {
                          effectiveFrom: form.effectiveFrom,
                          effectiveTo: form.effectiveTo,
                          source: form.source,
                          notes: form.notes,
                          ruleMeta: form.ruleMeta,
                          rules,
                        }),
                      'Rule set added',
                    );
                    close();
                  }}
                >
                  <label>
                    <span>Effective from</span>
                    <input type="date" required value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} />
                    <small className="muted">Must be after the latest locked payroll month.</small>
                  </label>
                  <label>
                    <span>Effective to (optional)</span>
                    <input type="date" value={form.effectiveTo} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} />
                  </label>
                  <label className="full">
                    <span>Summary of official source(s)</span>
                    <textarea required value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} />
                  </label>
                  <label className="full">
                    <span>Notes</span>
                    <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
                  </label>

                  {(['pf', 'esi', 'pt', 'tds'] as const).map((k) => {
                    const m = form.ruleMeta[k];
                    if (!m) return null;
                    return (
                      <div key={k} className="card full" style={{ padding: 12, display: 'grid', gap: 8 }}>
                        <strong>{m.ruleName}</strong>
                        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                          <label style={{ flex: '1 1 180px' }}>
                            <span>Verification status</span>
                            <select value={m.verificationStatus} onChange={(e) => updateMetaField(k, 'verificationStatus', e.target.value)}>
                              {RULE_STATUS_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                            </select>
                          </label>
                          <label style={{ flex: '1 1 180px' }}>
                            <span>Registration status</span>
                            <input type="text" required value={m.registrationStatus} onChange={(e) => updateMetaField(k, 'registrationStatus', e.target.value)} />
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 20 }}>
                            <input type="checkbox" checked={!!m.applicable} onChange={(e) => updateMetaField(k, 'applicable', e.target.checked)} />
                            <span>Applicable &amp; Deduct</span>
                          </label>
                        </div>
                        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                          <label style={{ flex: '1 1 220px' }}>
                            <span>Official source name</span>
                            <input type="text" value={m.sourceName || ''} onChange={(e) => updateMetaField(k, 'sourceName', e.target.value)} />
                          </label>
                          <label style={{ flex: '1 1 220px' }}>
                            <span>Official source URL</span>
                            <input type="url" value={m.sourceUrl || ''} onChange={(e) => updateMetaField(k, 'sourceUrl', e.target.value)} />
                          </label>
                        </div>
                        <label>
                          <span>Applicability reason / verification notes</span>
                          <input type="text" value={m.reason || ''} onChange={(e) => updateMetaField(k, 'reason', e.target.value)} />
                        </label>
                      </div>
                    );
                  })}

                  <label className="full">
                    <span>Rules (JSON, paise)</span>
                    <textarea className="letter" required value={form.rulesJson} onChange={(e) => setForm({ ...form, rulesJson: e.target.value })} />
                  </label>

                  <div className="dlg-actions full">
                    <button type="button" className="btn ghost" onClick={close}>Cancel</button>
                    <button type="submit" className="btn primary">Save rule set</button>
                  </div>
                </form>
              </Modal>
            )}
          </>
        );
      }}
    </Async>
  );
}

function Adjustments() {
  const q = useGet<any>('/payroll/adjustments');
  const act = useAction();
  const { opts } = useEmployeeOptions();
  const [dlg, open, close] = useDialog<any>();
  return (
    <Card title="Payroll adjustments" actions={<button className="btn sm" onClick={() => open({ kind: 'new' })}>New adjustment</button>}>
      <p className="sm muted"></p>
      <Async q={q}>{(d) => <Table rows={d.items} empty="No adjustments." cols={[{ h: 'Employee', f: (r: any) => r.employeeId?.name }, { h: 'For period', f: (r: any) => fmonth(r.sourcePeriod) }, { h: 'Amount', f: (r: any) => inr(r.amountPaise), num: true }, { h: 'Reason', k: 'reason' }, { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> }, { h: '', f: (r: any) => <div className="inline"><button type="button" className="btn sm" onClick={() => open({ kind: 'view', r })}>View</button>{r.status !== 'Applied' && <button type="button" className="btn sm" onClick={() => open({ kind: 'edit', r })}>Edit</button>}{r.status === 'Pending' && <button type="button" className="btn sm ghost" onClick={() => act(() => post(`/payroll/adjustments/${r._id}/cancel`), 'Adjustment cancelled')}>Cancel</button>}{r.status === 'Cancelled' && <button type="button" className="btn sm danger" onClick={() => open({ kind: 'delete', r })}>Delete</button>}</div> }]} />}</Async>
      {dlg?.kind === 'view' && (
        <Modal title="Payroll adjustment details" onClose={close}>
          <KV
            rows={[
              ['Employee', dlg.r.employeeId?.name ? `${dlg.r.employeeId.name}${dlg.r.employeeId.code ? ` (${dlg.r.employeeId.code})` : ''}` : '—'],
              ['For period', fmonth(dlg.r.sourcePeriod)],
              ['Type', dlg.r.amountPaise < 0 ? 'Recovery' : 'Arrears / Addition'],
              ['Amount', inr(dlg.r.amountPaise)],
              ['Reason', dlg.r.reason || '—'],
              ['Status', <Pill key="st">{dlg.r.status}</Pill>],
              ...(dlg.r.createdAt ? [['Created at', fdt(dlg.r.createdAt)] as [string, string]] : []),
              ...(dlg.r.appliedPeriod ? [['Applied in period', fmonth(dlg.r.appliedPeriod)] as [string, string]] : []),
            ]}
          />
          {dlg.r.status !== 'Applied' && (
            <div className="dlg-actions">
              <button type="button" className="btn primary" onClick={() => open({ kind: 'edit', r: dlg.r })}>
                Edit adjustment
              </button>
            </div>
          )}
        </Modal>
      )}
      {dlg?.kind === 'new' && <FormModal title="New payroll adjustment" onClose={close} fields={[{ n: 'employeeId', l: 'Employee', t: 'select', o: opts('Choose…'), req: true }, { n: 'sourcePeriod', l: 'Locked period being corrected', t: 'month', req: true }, { n: 'amount', l: 'Amount (₹; negative = recovery)', t: 'number', req: true, step: 1 }, { n: 'reason', l: 'Reason', t: 'textarea', req: true }]} onSubmit={(v) => act(() => post('/payroll/adjustments', v), 'Adjustment recorded')} />}
      {dlg?.kind === 'edit' && (
        <FormModal
          title={`Edit adjustment · ${dlg.r.employeeId?.name || ''}`}
          onClose={close}
          initial={{
            sourcePeriod: dlg.r.sourcePeriod,
            amount: Math.round((dlg.r.amountPaise || 0) / 100),
            reason: dlg.r.reason,
            status: dlg.r.status,
          }}
          fields={[
            { n: 'sourcePeriod', l: 'Locked period being corrected', t: 'month', req: true },
            { n: 'amount', l: 'Amount (₹; negative = recovery)', t: 'number', req: true, step: 1 },
            { n: 'status', l: 'Status', t: 'select', o: ['Pending', 'Cancelled'], req: true },
            { n: 'reason', l: 'Reason', t: 'textarea', req: true },
          ]}
          onSubmit={(v) => act(() => patch(`/payroll/adjustments/${dlg.r._id}`, v), 'Adjustment updated')}
        />
      )}
      {dlg?.kind === 'delete' && <Confirm title="Delete cancelled adjustment?" danger ok="Delete" message={`Remove cancelled adjustment for ${dlg.r.employeeId?.name || 'employee'} (${inr(dlg.r.amountPaise)})?`} onClose={close} onConfirm={() => act(() => del(`/payroll/adjustments/${dlg.r._id}`), 'Adjustment deleted')} />}
    </Card>
  );
}

export function Payroll() {
  const me = useMe();
  const hr = me.user.role === 'hr';
  const [tab, setTab] = useState<'runs' | 'offcycle' | 'supplemental' | 'history' | 'adjustments' | 'rules' | 'mine'>(hr ? 'runs' : 'mine');
  const runs = useGet<any>(hr && tab === 'runs' ? '/payroll/runs' : null);
  const act = useAction();
  const [period, setPeriod] = useState(shiftMonth(thisMonth(), -1));
  const [view, setView] = useState<string | null>(null);
  const tabs: ['runs' | 'offcycle' | 'supplemental' | 'adjustments' | 'rules' | 'history' | 'mine', string][] = hr
    ? [
        ['runs', 'Regular Payroll'],
        ['offcycle', 'Off-cycle Payroll'],
        ['supplemental', 'Supplemental Payroll'],
        ['adjustments', 'Adjustments'],
        ['rules', 'Statutory rules'],
        ['history', 'Payroll History'],
      ]
    : [];
  if (me.employee) tabs.push(['mine', 'My payslips']);
  return (
    <>
      <PageHead title="Payroll" desc={hr ? '' : ''} />
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'runs' && hr && (() => {
        const windowOpen = runs.data?.processingWindow?.open ?? isPayrollWindowOpenClient();
        return (
          <>
            <Card title="Calculate payroll">
              {!windowOpen && (
                <div className="alert warn" style={{ marginBottom: 12 }}>
                  <b>Payroll processing blocked</b>
                  <span>
                    Payroll processing is restricted exclusively to the <b>30th to 2nd</b> of the month (IST). Today is <b>{fdate(runs.data?.processingWindow?.today || todayIST())}</b>.
                  </span>
                </div>
              )}
              <div className="row">
                <label className="inline" htmlFor="period">Period <input id="period" type="month" value={period} max={thisMonth()} onChange={(e) => setPeriod(e.target.value)} /></label>
                <button
                  className="btn primary"
                  disabled={!windowOpen}
                  title={!windowOpen ? 'Payroll processing is allowed only from the 30th to 2nd of the month' : undefined}
                  onClick={async () => { const r: any = await act(() => post('/payroll/runs', { period }), 'Draft calculated'); setView(r._id); }}
                >
                  Calculate draft
                </button>
              </div>
            </Card>
            <Async q={runs}>
              {(d) => <Table rows={d.items} empty="No payroll runs yet." cols={[{ h: 'Period', f: (r: any) => fmonth(r.period) }, { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> }, { h: 'Employees', f: (r: any) => r.totals?.employees ?? 0, num: true }, { h: 'Gross', f: (r: any) => inr(r.totals?.gross), num: true }, { h: 'Net', f: (r: any) => inr(r.totals?.net), num: true }, { h: '', f: (r: any) => <button className="btn sm" onClick={() => setView(r._id)}>Open</button> }]} />}
            </Async>
          </>
        );
      })()}
      {tab === 'offcycle' && hr && <SpecialPayrollTab kind="Off-cycle" />}
      {tab === 'supplemental' && hr && <SpecialPayrollTab kind="Supplemental" />}
      {tab === 'history' && hr && <PayrollHistoryTab />}
      {tab === 'adjustments' && hr && <Adjustments />}
      {tab === 'rules' && hr && <Rules />}
      {tab === 'mine' && me.employee && <MyPayslips />}
      {view && <RunDetail id={view} onClose={() => setView(null)} />}
    </>
  );
}
