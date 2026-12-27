import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, KV, Modal, Pill, Table, Tabs, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  executeLeaverExit,
  updateFnfStatus,
  type FnfStatus,
  type SeparationOut,
} from '../../services/api/lifecycle';
import { toQueryString } from '../../services/api/queryString';
import { completeChecklistItem, type ChecklistItemOut, type ChecklistOut } from '../../services/api/talent';
import { fdate, fdt } from '../../services/format';

type ExitTab = 'clearance' | 'fnf';

interface ExitDetailModalProps {
  readonly separationId: string;
  readonly onClose: () => void;
  readonly onUpdated?: (sep: SeparationOut) => void;
}

export function ExitDetailModal({ separationId, onClose, onUpdated }: ExitDetailModalProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<ExitTab>('clearance');
  const [requireClearance, setRequireClearance] = useState(true);
  const [overrideReason, setOverrideReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  const sepQ = useGet<SeparationOut>(`/lifecycle/separations/${separationId}`);
  const sep = sepQ.data;
  const checklistsQ = useGet<ChecklistOut[]>(
    sep ? `/onboarding/checklists${toQueryString({ employee_id: sep.employee_id, checklist_type: 'OFFBOARDING' })}` : null,
  );

  const handleMarkCleared = async (itemId: string) => {
    setActionError('');
    setBusy(true);
    try {
      await completeChecklistItem(itemId, { item_status: 'DONE' });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Clearance item completed');
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not update clearance item.');
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteExit = async () => {
    setActionError('');
    setBusy(true);
    try {
      const updated = await executeLeaverExit(separationId, {
        require_clearance_complete: requireClearance,
        hr_override_reason: overrideReason.trim() || null,
      });
      onUpdated?.(updated);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Leaver exit executed & access revocation queued');
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not execute leaver exit.');
    } finally {
      setBusy(false);
    }
  };

  const handleFnfTransition = async (status: FnfStatus) => {
    setActionError('');
    setBusy(true);
    try {
      const updated = await updateFnfStatus(separationId, { fnf_status: status });
      onUpdated?.(updated);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast(`F&F status updated to ${status}`);
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not update F&F status.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Separation & Leaver Execution" onClose={onClose} wide>
      <Async q={sepQ}>
        {(data) => (
          <div className="stack">
            <KV
              rows={[
                ['Separation ID', <span key="id" className="mono sm">{data.separation_id}</span>],
                ['Separation Type', data.separation_type],
                ['Notice / LWD', `${fdate(data.notice_date)} -> ${fdate(data.last_working_day)}`],
                ['Status', <Pill key="st" kind={data.separation_status === 'EXITED' ? 'good' : 'warn'}>{data.separation_status}</Pill>],
                ['F&F Status', <Pill key="fnf">{data.fnf_status}</Pill>],
                [
                  'LEAVER Revocation SLA',
                  data.leaver_sla_within_1h === true ? (
                    <Pill kind="good">&lt;= 1h SLA met</Pill>
                  ) : data.leaver_sla_within_1h === false ? (
                    <Pill kind="bad">SLA breached</Pill>
                  ) : (
                    'Pending exit execution'
                  ),
                ],
                ['Exit Time', data.exit_time ? fdt(data.exit_time) : 'Pending'],
                ['Provisioning Req', data.provisioning_request_id ? <span key="pr" className="mono sm">{data.provisioning_request_id}</span> : '—'],
              ]}
            />

            <Tabs<ExitTab>
              tabs={[
                ['clearance', 'Clearance & Leaver Exit'],
                ['fnf', 'F&F Settlement'],
              ]}
              value={tab}
              onChange={setTab}
            />

            {actionError && <div className="form-err" role="alert">{actionError}</div>}

            {tab === 'clearance' && (
              <div className="stack">
                <Card title="Offboarding Clearance Checklist">
                  <Async q={checklistsQ}>
                    {(cls) => {
                      const items = cls.flatMap((c) => c.items);
                      return (
                        <Table<ChecklistItemOut>
                          rows={items}
                          keyOf={(item) => item.item_id}
                          empty="No offboarding checklist items present."
                          cols={[
                            { h: 'Item Code', f: (item) => <b className="mono">{item.item_code}</b> },
                            { h: 'Due Date', f: (item) => (item.due_date ? fdate(item.due_date) : '—') },
                            {
                              h: 'Status',
                              f: (item) => (
                                <Pill kind={item.item_status === 'DONE' ? 'good' : 'warn'}>{item.item_status}</Pill>
                              ),
                            },
                            {
                              h: 'Action',
                              f: (item) =>
                                item.item_status === 'OPEN' ? (
                                  <button
                                    type="button"
                                    className="btn sm"
                                    disabled={busy}
                                    onClick={() => void handleMarkCleared(item.item_id)}
                                  >
                                    Mark cleared
                                  </button>
                                ) : (
                                  <span className="sm muted">Cleared</span>
                                ),
                            },
                          ]}
                        />
                      );
                    }}
                  </Async>
                </Card>

                {data.separation_status !== 'EXITED' && (
                  <Card title="Leaver Access Revocation & Exit Execution">
                    <div className="stack">
                      <label className="chk">
                        <input
                          type="checkbox"
                          checked={requireClearance}
                          onChange={(e) => setRequireClearance(e.target.checked)}
                        />
                        <span>Require all offboarding clearance items to be DONE</span>
                      </label>
                      {!requireClearance && (
                        <div className="fld">
                          <label htmlFor="exit-override">HR override justification</label>
                          <input
                            id="exit-override"
                            value={overrideReason}
                            onChange={(e) => setOverrideReason(e.target.value)}
                          />
                        </div>
                      )}
                      <div>
                        <button
                          type="button"
                          className="btn danger"
                          disabled={busy}
                          onClick={() => void handleExecuteExit()}
                        >
                          {busy ? 'Executing…' : 'Execute leaver exit'}
                        </button>
                      </div>
                    </div>
                  </Card>
                )}
              </div>
            )}

            {tab === 'fnf' && (
              <Card title="Full & Final (F&F) Settlement Status">
                <div className="row" style={{ gap: 12 }}>
                  <span>
                    Current status: <Pill>{data.fnf_status}</Pill>
                  </span>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busy || data.fnf_status === 'CALCULATED'}
                    onClick={() => void handleFnfTransition('CALCULATED')}
                  >
                    Mark CALCULATED
                  </button>
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={busy || data.fnf_status === 'PAID'}
                    onClick={() => void handleFnfTransition('PAID')}
                  >
                    Mark PAID
                  </button>
                </div>
              </Card>
            )}
          </div>
        )}
      </Async>
      <div className="dlg-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
