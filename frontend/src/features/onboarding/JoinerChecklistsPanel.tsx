import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Empty, Modal, Pill, Progress, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError, uploadFile } from '../../services/api';
import type { EmployeeOptionOut } from '../../services/api/employees';
import { toQueryString } from '../../services/api/queryString';
import {
  activateJoiner,
  completeChecklistItem,
  type AccessProvisioningOut,
  type ChecklistItemOut,
  type ChecklistItemStatus,
  type ChecklistOut,
} from '../../services/api/talent';
import { fdate } from '../../services/format';

interface JoinerChecklistsPanelProps {
  readonly selectedEmployeeId?: string;
  readonly canManage: boolean;
}

export function JoinerChecklistsPanel({ selectedEmployeeId, canManage }: JoinerChecklistsPanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const checklistsQ = useGet<ChecklistOut[]>(
    `/onboarding/checklists${toQueryString({ employee_id: selectedEmployeeId, checklist_type: 'ONBOARDING' })}`,
  );
  const employeesQ = useGet<EmployeeOptionOut[]>(canManage ? '/employees?view=options' : null);

  const [itemTarget, setItemTarget] = useState<ChecklistItemOut | null>(null);
  const [itemStatus, setItemStatus] = useState<ChecklistItemStatus>('DONE');
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [itemBusy, setItemBusy] = useState(false);
  const [itemError, setItemError] = useState('');

  const [activateEmpId, setActivateEmpId] = useState<string | null>(null);
  const [sharedUserId, setSharedUserId] = useState('');
  const [sharedRolesText, setSharedRolesText] = useState('EMPLOYEE');
  const [privilegedReq, setPrivilegedReq] = useState(false);
  const [activateBusy, setActivateBusy] = useState(false);
  const [activateError, setActivateError] = useState('');
  const [provisionResult, setProvisionResult] = useState<AccessProvisioningOut | null>(null);

  const employees = employeesQ.data ?? [];
  const empLabelOf = (empId: string) => {
    const emp = employees.find((e) => e.employee_id === empId);
    return emp ? `${emp.display_name} (${emp.employee_number})` : empId;
  };

  const handleCompleteItem = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!itemTarget) return;
    setItemBusy(true);
    setItemError('');
    try {
      let evidenceDocId: string | null = itemTarget.evidence_document_id;
      if (evidenceFile) {
        evidenceDocId = await uploadFile(evidenceFile, 'document');
      }
      await completeChecklistItem(itemTarget.item_id, {
        item_status: itemStatus,
        evidence_document_id: evidenceDocId,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Checklist item updated');
      setItemTarget(null);
      setEvidenceFile(null);
    } catch (ex: unknown) {
      setItemError(ex instanceof ApiError ? ex.message : 'Could not update checklist item.');
    } finally {
      setItemBusy(false);
    }
  };

  const handleActivateJoiner = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!activateEmpId || !sharedUserId.trim()) {
      setActivateError('Shared Core User UUID is required.');
      return;
    }
    const roles = sharedRolesText
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean);
    if (roles.length === 0) {
      setActivateError('Specify at least one Shared Core role.');
      return;
    }
    setActivateBusy(true);
    setActivateError('');
    try {
      const res = await activateJoiner(activateEmpId, {
        user_id: sharedUserId.trim(),
        shared_roles_to_request: roles,
        privileged_role_requested: privilegedReq,
      });
      setProvisionResult(res);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Joiner provisioning requested');
      setActivateEmpId(null);
      setSharedUserId('');
    } catch (ex: unknown) {
      setActivateError(ex instanceof ApiError ? ex.message : 'Could not activate joiner.');
    } finally {
      setActivateBusy(false);
    }
  };

  return (
    <div className="stack">
      {provisionResult && (
        <div className="alert good" role="status">
          <b>AccessProvisioningRequested queued</b>
          <span>
            Request ID: <span className="mono">{provisionResult.provisioning_request_id}</span> ({provisionResult.request_type} · {provisionResult.request_status})
          </span>
        </div>
      )}

      <Async q={checklistsQ}>
        {(checklists) =>
          checklists.length === 0 ? (
            <Empty>No active onboarding checklists found.</Empty>
          ) : (
            <div className="stack">
              {checklists.map((cl) => {
                const doneCount = cl.items.filter((i) => i.item_status === 'DONE').length;
                return (
                  <Card
                    key={cl.checklist_id}
                    title={`Checklist · ${empLabelOf(cl.employee_id)}`}
                    actions={
                      <div className="inline">
                        <Pill kind={cl.checklist_status === 'COMPLETED' ? 'good' : 'warn'}>
                          {cl.checklist_status}
                        </Pill>
                        {canManage && (
                          <button
                            type="button"
                            className="btn sm primary"
                            onClick={() => {
                              setActivateError('');
                              setActivateEmpId(cl.employee_id);
                            }}
                          >
                            Activate joiner
                          </button>
                        )}
                      </div>
                    }
                  >
                    <div style={{ marginBottom: 12 }}>
                      <Progress done={doneCount} total={cl.items.length} />
                    </div>
                    <Table<ChecklistItemOut>
                      rows={[...cl.items]}
                      keyOf={(item) => item.item_id}
                      empty="No items on this checklist."
                      cols={[
                        { h: 'Item Code', f: (item) => <b className="mono">{item.item_code}</b> },
                        { h: 'Due Date', f: (item) => (item.due_date ? fdate(item.due_date) : '—') },
                        {
                          h: 'Status',
                          f: (item) => (
                            <Pill kind={item.item_status === 'DONE' ? 'good' : 'warn'}>
                              {item.item_status}
                            </Pill>
                          ),
                        },
                        {
                          h: 'Evidence Doc',
                          f: (item) => (item.evidence_document_id ? <span className="mono sm">{item.evidence_document_id}</span> : '—'),
                        },
                        {
                          h: 'Actions',
                          f: (item) =>
                            item.item_status === 'OPEN' ? (
                              <button
                                type="button"
                                className="btn sm"
                                onClick={() => {
                                  setItemError('');
                                  setItemStatus('DONE');
                                  setItemTarget(item);
                                }}
                              >
                                Complete item
                              </button>
                            ) : (
                              <span className="sm muted">Recorded</span>
                            ),
                        },
                      ]}
                    />
                  </Card>
                );
              })}
            </div>
          )
        }
      </Async>

      {itemTarget && (
        <Modal title={`Complete · ${itemTarget.item_code}`} onClose={() => setItemTarget(null)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleCompleteItem(e)}>
            <div className="fld full">
              <label htmlFor="item-status">Item status</label>
              <select
                id="item-status"
                value={itemStatus}
                onChange={(e) => setItemStatus(e.target.value as ChecklistItemStatus)}
              >
                <option value="DONE">DONE</option>
                <option value="NOT_APPLICABLE">NOT_APPLICABLE</option>
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="item-evidence">Evidence document</label>
              <input
                id="item-evidence"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg"
                onChange={(e) => setEvidenceFile(e.target.files?.[0] ?? null)}
              />
            </div>
            {itemError && <div className="form-err full" role="alert">{itemError}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setItemTarget(null)} disabled={itemBusy}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={itemBusy}>
                {itemBusy ? 'Saving…' : 'Mark item done'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {activateEmpId && (
        <Modal title="Activate Joiner in Shared Core" onClose={() => setActivateEmpId(null)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleActivateJoiner(e)}>
            <div className="fld full">
              <label htmlFor="joiner-uid">Shared Core User UUID <span className="req">*</span></label>
              <input id="joiner-uid" value={sharedUserId} onChange={(e) => setSharedUserId(e.target.value)} required />
            </div>
            <div className="fld full">
              <label htmlFor="joiner-roles">Shared Roles (comma-separated)</label>
              <input id="joiner-roles" value={sharedRolesText} onChange={(e) => setSharedRolesText(e.target.value)} />
            </div>
            <div className="fld full">
              <label className="chk">
                <input
                  type="checkbox"
                  checked={privilegedReq}
                  onChange={(e) => setPrivilegedReq(e.target.checked)}
                />
                <span>Privileged role requested (requires dual-control approval)</span>
              </label>
            </div>
            {activateError && <div className="form-err full" role="alert">{activateError}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setActivateEmpId(null)} disabled={activateBusy}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={activateBusy}>
                {activateBusy ? 'Submitting…' : 'Submit activation'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
