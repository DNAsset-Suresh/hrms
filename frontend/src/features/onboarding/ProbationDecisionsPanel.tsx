import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Kpi, Modal, Pill, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  decideProbation,
  type ProbationAction,
  type ProbationAlertOut,
  type ProbationDecisionOut,
} from '../../services/api/talent';
import { fdate } from '../../services/format';

export function ProbationDecisionsPanel() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const alertsQ = useGet<ProbationAlertOut[]>('/onboarding/probation/alerts');

  const [target, setTarget] = useState<ProbationAlertOut | null>(null);
  const [action, setAction] = useState<ProbationAction>('CONFIRMATION');
  const [effectiveDate, setEffectiveDate] = useState('2027-07-15');
  const [newEndDate, setNewEndDate] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [decisionResult, setDecisionResult] = useState<ProbationDecisionOut | null>(null);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!target || !reason.trim()) {
      setError('Reason is required.');
      return;
    }
    if (action === 'PROBATION_EXTENSION' && !newEndDate) {
      setError('New probation end date is required for extensions.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await decideProbation(target.employee_id, {
        action,
        effective_date: effectiveDate,
        new_probation_end_date: action === 'PROBATION_EXTENSION' ? newEndDate : null,
        reason: reason.trim(),
      });
      setDecisionResult(res);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Probation decision recorded');
      setTarget(null);
      setReason('');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not record probation decision.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {decisionResult && (
        <div className="alert good" role="status">
          <b>Probation decision applied</b>
          <span>
            Event ID: <span className="mono">{decisionResult.lifecycle_event_id}</span> ({decisionResult.event_type} · {decisionResult.event_status})
          </span>
        </div>
      )}

      <Async q={alertsQ}>
        {(alerts) => (
          <>
            <div className="kpis">
              <Kpi label="Due / Escalated" value={alerts.length} />
              <Kpi label="Overdue" value={alerts.filter((a) => a.window_stage === 'OVERDUE_ESCALATE').length} />
              <Kpi label="T-7 alerts" value={alerts.filter((a) => a.window_stage === 'T_7').length} />
              <Kpi label="T-30 alerts" value={alerts.filter((a) => a.window_stage === 'T_30').length} />
            </div>

            <Card title="Probation Review Windows (T-30 / T-7 / Overdue)">
              <Table<ProbationAlertOut>
                rows={[...alerts]}
                keyOf={(a) => a.employee_id}
                empty="No employees currently within probation alert windows."
                cols={[
                  { h: 'Employee No.', f: (a) => <b className="mono">{a.employee_number}</b> },
                  { h: 'Probation End', f: (a) => fdate(a.probation_end_date) },
                  {
                    h: 'Window Stage',
                    f: (a) => (
                      <Pill kind={a.window_stage === 'OVERDUE_ESCALATE' ? 'bad' : 'warn'}>
                        {a.window_stage}
                      </Pill>
                    ),
                  },
                  {
                    h: 'Actions',
                    f: (a) => (
                      <button
                        type="button"
                        className="btn sm primary"
                        onClick={() => {
                          setError('');
                          setEffectiveDate(a.probation_end_date);
                          setTarget(a);
                        }}
                      >
                        Decide probation
                      </button>
                    ),
                  },
                ]}
              />
            </Card>
          </>
        )}
      </Async>

      {target && (
        <Modal title={`Probation Decision · ${target.employee_number}`} onClose={() => setTarget(null)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
            <div className="fld">
              <label htmlFor="prob-action">Action</label>
              <select id="prob-action" value={action} onChange={(e) => setAction(e.target.value as ProbationAction)}>
                <option value="CONFIRMATION">CONFIRMATION</option>
                <option value="PROBATION_EXTENSION">PROBATION_EXTENSION</option>
                <option value="SEPARATION">SEPARATION</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="prob-eff">Effective date</label>
              <input id="prob-eff" type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} required />
            </div>
            {action === 'PROBATION_EXTENSION' && (
              <div className="fld full">
                <label htmlFor="prob-new-end">New probation end date <span className="req">*</span></label>
                <input id="prob-new-end" type="date" value={newEndDate} onChange={(e) => setNewEndDate(e.target.value)} required />
              </div>
            )}
            <div className="fld full">
              <label htmlFor="prob-reason">Reason <span className="req">*</span></label>
              <textarea id="prob-reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
            </div>
            {error && <div className="form-err full" role="alert">{error}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setTarget(null)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>
                {busy ? 'Submitting…' : 'Submit decision'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
