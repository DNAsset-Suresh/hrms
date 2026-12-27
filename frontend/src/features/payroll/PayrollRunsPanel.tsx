import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Card, KV, Kpi, Pill, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createPayrollExport,
  createPayrollPeriod,
  executePayrollRun,
  finalisePayrollRun,
  getRunResultsForFms,
  submitPayrollRun,
  type ExportType,
  type PayrollExportOut,
  type PayrollPeriodOut,
  type PayrollResultFmsLineOut,
  type PayrollRunOut,
  type RunType,
} from '../../services/api/payroll';
import { fdate } from '../../services/format';

export function PayrollRunsPanel() {
  const toast = useToast();
  const queryClient = useQueryClient();

  const periodsQ = useGet<PayrollPeriodOut[]>('/payroll/periods');
  const runsQ = useGet<PayrollRunOut[]>('/payroll/runs', {
    headers: { 'X-Access-Purpose': 'Payroll run history & verification' },
  });

  const [periodStart, setPeriodStart] = useState('2026-12-01');
  const [periodEnd, setPeriodEnd] = useState('2026-12-31');
  const [payDate, setPayDate] = useState('2027-01-01');
  const [runType, setRunType] = useState<RunType>('REGULAR');
  const [stateCode, setStateCode] = useState('TN');
  const [requireLock, setRequireLock] = useState(true);

  const [selectedPeriod, setSelectedPeriod] = useState<PayrollPeriodOut | null>(null);
  const [selectedRun, setSelectedRun] = useState<PayrollRunOut | null>(null);
  const [varianceNote, setVarianceNote] = useState('');
  const [fmsLines, setFmsLines] = useState<PayrollResultFmsLineOut[]>([]);
  const [exportDocId, setExportDocId] = useState('');
  const [exportType, setExportType] = useState<ExportType>('BANK_FILE');
  const [lastExport, setLastExport] = useState<PayrollExportOut | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const periods = periodsQ.data ?? [];
  const runs = runsQ.data ?? [];
  const activeRun = selectedRun ?? runs[0] ?? null;
  const activePeriod =
    selectedPeriod ??
    (activeRun ? periods.find((p) => p.payroll_period_id === activeRun.payroll_period_id) ?? periods[0] : periods[0]) ??
    null;

  const invalidatePayrollLists = () => {
    void queryClient.invalidateQueries({ queryKey: ['api', '/payroll/periods'] });
    void queryClient.invalidateQueries({ queryKey: ['api', '/payroll/runs'] });
  };

  const handleExecute = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const matchingOpen =
        periods.find((p) => p.period_start === periodStart && p.period_end === periodEnd && p.period_status === 'OPEN') ??
        (selectedPeriod && selectedPeriod.period_start === periodStart && selectedPeriod.period_end === periodEnd
          ? selectedPeriod
          : null);
      const targetPeriod = matchingOpen ?? (await createPayrollPeriod({ period_start: periodStart, period_end: periodEnd, pay_date: payDate }));
      setSelectedPeriod(targetPeriod);
      const executed = await executePayrollRun({
        payroll_period_id: targetPeriod.payroll_period_id,
        run_type: runType,
        state_code: stateCode.trim().toUpperCase() || 'TN',
        require_attendance_locked: requireLock,
      });
      setSelectedRun(executed);
      invalidatePayrollLists();
      toast('Payroll run calculated');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Payroll calculation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async () => {
    if (!activeRun) return;
    if (activeRun.variance_note_required && !varianceNote.trim()) {
      setError('Variance exceeds threshold: enter a variance note before submitting.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await submitPayrollRun(activeRun.payroll_run_id, { variance_note: varianceNote.trim() || null });
      setSelectedRun(updated);
      invalidatePayrollLists();
      toast('Payroll run submitted for approval');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not submit payroll run.');
    } finally {
      setBusy(false);
    }
  };

  const handleFinalise = async () => {
    if (!activeRun) return;
    setBusy(true);
    setError('');
    try {
      const updated = await finalisePayrollRun(activeRun.payroll_run_id);
      setSelectedRun(updated);
      invalidatePayrollLists();
      toast('Payroll run finalised & PayrollFinalised queued');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not finalise payroll run (check SoD & MFA step-up).');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadFmsLines = async () => {
    if (!activeRun) return;
    setBusy(true);
    setError('');
    try {
      const lines = await getRunResultsForFms(activeRun.payroll_run_id);
      setFmsLines(lines);
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not load FMS disbursement lines.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordExport = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!activeRun || !exportDocId.trim()) return;
    setBusy(true);
    setError('');
    try {
      const res = await createPayrollExport(activeRun.payroll_run_id, {
        export_type: exportType,
        document_id: exportDocId.trim(),
        content_digest_input: `${activeRun.payroll_run_id}:${exportType}:${activeRun.net_total ?? 0}`,
      });
      setLastExport(res);
      toast('Payroll export registered with SHA-256 checksum');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not register payroll export.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <Card title="1. Create Period & Execute Run">
        <form className="grid-form" onSubmit={(e) => void handleExecute(e)}>
          <div className="fld">
            <label htmlFor="pp-start">Period start</label>
            <input id="pp-start" type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} required />
          </div>
          <div className="fld">
            <label htmlFor="pp-end">Period end</label>
            <input id="pp-end" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} required />
          </div>
          <div className="fld">
            <label htmlFor="pp-pay">Pay date</label>
            <input id="pp-pay" type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} required />
          </div>
          <div className="fld">
            <label htmlFor="pr-type">Run type</label>
            <select id="pr-type" value={runType} onChange={(e) => setRunType(e.target.value as RunType)}>
              <option value="REGULAR">REGULAR</option>
              <option value="OFF_CYCLE">OFF_CYCLE</option>
              <option value="FNF">FNF</option>
            </select>
          </div>
          <div className="fld">
            <label htmlFor="pr-state">PT State code</label>
            <input id="pr-state" value={stateCode} onChange={(e) => setStateCode(e.target.value)} maxLength={10} />
          </div>
          <div className="fld">
            <label className="chk" style={{ marginTop: 22 }}>
              <input type="checkbox" checked={requireLock} onChange={(e) => setRequireLock(e.target.checked)} />
              <span>Require locked attendance period</span>
            </label>
          </div>
          <div className="dlg-actions full">
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? 'Running…' : 'Create period & execute run'}
            </button>
          </div>
        </form>
      </Card>

      {error && <div className="alert bad" role="alert">{error}</div>}

      {runs.length > 0 && (
        <Card title="Recent Payroll Runs">
          <Table<PayrollRunOut>
            rows={runs}
            keyOf={(r) => r.payroll_run_id}
            cols={[
              { h: 'Type', f: (r) => r.run_type },
              { h: 'Status', f: (r) => <Pill kind={r.run_status === 'FINALISED' ? 'good' : 'warn'}>{r.run_status}</Pill> },
              { h: 'Gross', f: (r) => `${r.currency_code} ${r.gross_total ?? '0.00'}`, num: true },
              { h: 'Net', f: (r) => <b>{`${r.currency_code} ${r.net_total ?? '0.00'}`}</b>, num: true },
              {
                h: 'Select',
                f: (r) => (
                  <button type="button" className="btn sm" onClick={() => { setSelectedRun(r); setFmsLines([]); }}>
                    {activeRun?.payroll_run_id === r.payroll_run_id ? 'Selected' : 'Inspect'}
                  </button>
                ),
              },
            ]}
          />
        </Card>
      )}

      {activeRun && (
        <Card
          title="2. Verification, Variance Note & Dual-Control Finalise"
          actions={<Pill kind={activeRun.run_status === 'FINALISED' ? 'good' : 'warn'}>{activeRun.run_status}</Pill>}
        >
          <div className="stack">
            <div className="kpis">
              <Kpi label="Gross Total" value={`${activeRun.currency_code} ${activeRun.gross_total ?? '0.00'}`} />
              <Kpi label="Net Total" value={`${activeRun.currency_code} ${activeRun.net_total ?? '0.00'}`} />
              <Kpi label="Variance %" value={`${activeRun.variance_pct ?? '0.00'}%`} />
            </div>

            {activeRun.variance_note_required && (
              <div className="alert warn">Variance note required before submitting this run.</div>
            )}

            <KV
              rows={[
                ['Run ID', <span key="rid" className="mono sm">{activeRun.payroll_run_id}</span>],
                ['Pay Date', activePeriod ? fdate(activePeriod.pay_date) : '—'],
                ['Submitted At', activeRun.submitted_at ?? 'Not yet submitted'],
                ['Finalised By', activeRun.finalised_by_user_id ?? 'Pending CFO / Second Approver SoD'],
              ]}
            />

            <div className="fld">
              <label htmlFor="pr-variance">Variance note</label>
              <input
                id="pr-variance"
                value={varianceNote}
                onChange={(e) => setVarianceNote(e.target.value)}
                placeholder="Explain headcount / overtime / bonus variance"
              />
            </div>

            <div className="inline" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn"
                disabled={busy || activeRun.run_status !== 'CALCULATED'}
                onClick={() => void handleSubmit()}
              >
                Submit for approval
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy || activeRun.run_status === 'FINALISED'}
                onClick={() => void handleFinalise()}
              >
                Finalise run
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void handleLoadFmsLines()}>
                Load FMS disbursement lines
              </button>
            </div>
          </div>
        </Card>
      )}

      {fmsLines.length > 0 && (
        <Card title="3. BTP FMS Tokenised Disbursement Lines (Flow #19)">
          <Table<PayrollResultFmsLineOut>
            rows={fmsLines}
            keyOf={(l) => l.payroll_result_id}
            cols={[
              { h: 'Employee ID', f: (l) => <span className="mono sm">{l.employee_id}</span> },
              { h: 'Paid / LOP', f: (l) => `${l.paid_days} / ${l.lop_days}`, num: true },
              { h: 'Gross', f: (l) => `${l.currency_code} ${l.gross_pay}`, num: true },
              { h: 'Net Pay', f: (l) => <b>{`${l.currency_code} ${l.net_pay}`}</b>, num: true },
              { h: 'Bank Account', f: (l) => (l.account_last4 ? `••••${l.account_last4} (${l.ifsc_code ?? ''})` : '—') },
            ]}
          />
        </Card>
      )}

      {activeRun && (
        <Card title="4. Register Audited Payroll Export">
          <form className="filters" onSubmit={(e) => void handleRecordExport(e)}>
            <select aria-label="Export type" value={exportType} onChange={(e) => setExportType(e.target.value as ExportType)}>
              <option value="BANK_FILE">BANK_FILE</option>
              <option value="JOURNAL">JOURNAL</option>
              <option value="STATUTORY_RETURN">STATUTORY_RETURN</option>
            </select>
            <input
              aria-label="Export Document UUID"
              placeholder="Document UUID"
              value={exportDocId}
              onChange={(e) => setExportDocId(e.target.value)}
            />
            <button type="submit" className="btn sm" disabled={busy}>Register export</button>
          </form>
          {lastExport && (
            <div className="sm muted" style={{ marginTop: 8 }}>
              SHA-256: <span className="mono">{lastExport.checksum_sha256}</span>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
