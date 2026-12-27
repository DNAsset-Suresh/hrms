import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  approveRoleMapping,
  decideRecertification,
  rejectRoleMapping,
  type RecertificationOut,
  type RoleMappingOut,
} from '../../services/api/governance';
import { ProposeMappingModal } from './ProposeMappingModal';

const STATUS = {
  PENDING: { label: 'Pending', kind: 'warn' },
  APPROVED: { label: 'Approved', kind: 'good' },
  REJECTED: { label: 'Rejected', kind: 'bad' },
  CLOSED: { label: 'Closed', kind: 'warn' },
} as const;

type PanelDialog =
  | { readonly kind: 'proposeMapping' }
  | { readonly kind: 'revokeRecert'; readonly item: RecertificationOut };

export function RoleMappingsAndRecertPanel() {
  const mappingsQuery = useGet<RoleMappingOut[]>('/governance/role-mappings');
  const recertQuery = useGet<RecertificationOut[]>('/governance/recertifications');
  const runAction = useAction();
  const [dialog, openDialog, closeDialog] = useDialog<PanelDialog>();

  const [revokeReason, setRevokeReason] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const handleApproveMapping = async (mappingId: string) => {
    setErrorMessage('');
    try {
      await runAction(() => approveRoleMapping(mappingId), 'Role mapping approved');
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Approval denied by Separation of Duties.');
    }
  };

  const handleRejectMapping = async (mappingId: string) => {
    setErrorMessage('');
    try {
      await runAction(() => rejectRoleMapping(mappingId), 'Role mapping rejected');
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'The mapping could not be rejected.');
    }
  };

  const handleKeepRecert = async (item: RecertificationOut) => {
    setErrorMessage('');
    try {
      await runAction(
        () => decideRecertification(item.recertification_id, { decision: 'KEEP' }),
        'Access retained',
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Recertification update failed.');
    }
  };

  const handleRevokeRecert = async (e: FormEvent, item: RecertificationOut) => {
    e.preventDefault();
    if (!revokeReason.trim()) {
      setErrorMessage('Provide a revocation reason.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          decideRecertification(item.recertification_id, {
            decision: 'REVOKE',
            reason: revokeReason.trim(),
          }),
        'Access revocation requested',
      );
      setRevokeReason('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not revoke access.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {errorMessage && (
        <div className="alert bad" role="alert">
          {errorMessage}
        </div>
      )}

      <Card
        title="Designation -> Role Mappings (Dual Control)"
        actions={
          <button
            type="button"
            className="btn sm primary"
            onClick={() => {
              setErrorMessage('');
              openDialog({ kind: 'proposeMapping' });
            }}
          >
            Propose mapping
          </button>
        }
      >
        <Async q={mappingsQuery}>
          {(rows) => (
            <Table<RoleMappingOut>
              rows={rows}
              keyOf={(r) => r.role_mapping_id}
              empty="No designation role mappings configured."
              cols={[
                { h: 'Designation', k: 'designation_code' },
                { h: 'Access role', f: (r) => r.role_code ?? 'None (no effect)' },
                { h: 'Unit Type', k: 'unit_type' },
                { h: 'Scope', f: (r) => <Pill>{r.scope_code}</Pill> },
                { h: 'Classes', f: (r) => r.allowed_classes.join(', ') },
                { h: 'Ver', f: (r) => `v${r.version_no}` },
                {
                  h: 'Approval',
                  f: (r) => <Pill kind={STATUS[r.mapping_status].kind}>{STATUS[r.mapping_status].label}</Pill>,
                },
                {
                  h: 'Actions',
                  f: (r) =>
                    r.mapping_status === 'PENDING' ? (
                      <div className="inline" style={{ gap: 6 }}>
                        <button type="button" className="btn sm" onClick={() => void handleApproveMapping(r.role_mapping_id)}>
                          Approve
                        </button>
                        <button
                          type="button"
                          className="btn sm ghost"
                          aria-label={`Reject mapping for ${r.designation_code}`}
                          onClick={() => void handleRejectMapping(r.role_mapping_id)}
                        >
                          Reject
                        </button>
                      </div>
                    ) : null,
                },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card title="Quarterly Privileged Access Recertification (HR-FR-045)">
        <Async q={recertQuery}>
          {(rows) => (
            <Table<RecertificationOut>
              rows={rows}
              keyOf={(r) => r.recertification_id}
              empty="No pending recertification items."
              cols={[
                { h: 'Campaign', k: 'campaign_code' },
                { h: 'Employee UUID', k: 'subject_employee_id' },
                { h: 'Role UUID', k: 'shared_role_id' },
                {
                  h: 'Decision',
                  f: (r) => (
                    <Pill kind={r.decision === 'KEEP' ? 'good' : r.decision === 'REVOKE' ? 'bad' : 'warn'}>
                      {r.decision}
                    </Pill>
                  ),
                },
                {
                  h: 'Review',
                  f: (r) =>
                    r.decision === 'PENDING' ? (
                      <div className="inline" style={{ gap: 6 }}>
                        <button type="button" className="btn sm" onClick={() => void handleKeepRecert(r)}>
                          Keep
                        </button>
                        <button
                          type="button"
                          className="btn sm danger"
                          onClick={() => {
                            setRevokeReason('');
                            setErrorMessage('');
                            openDialog({ kind: 'revokeRecert', item: r });
                          }}
                        >
                          Revoke
                        </button>
                      </div>
                    ) : null,
                },
              ]}
            />
          )}
        </Async>
      </Card>

      {dialog?.kind === 'proposeMapping' && <ProposeMappingModal onClose={closeDialog} />}

      {dialog?.kind === 'revokeRecert' && (
        <Modal title="Revoke privileged access" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleRevokeRecert(e, dialog.item)}>
            <div className="fld full">
              <label htmlFor="gov-recert-reason">Revocation reason</label>
              <input
                id="gov-recert-reason"
                required
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
              />
            </div>
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn danger" disabled={busy}>Confirm revoke</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
