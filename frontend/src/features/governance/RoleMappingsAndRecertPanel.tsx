import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  approveRoleMapping,
  createRoleMapping,
  decideRecertification,
  type RecertificationOut,
  type RoleMappingOut,
  type RoleMappingUnitType,
  type ScopeType,
  type SensitivityClass,
} from '../../services/api/governance';

type PanelDialog =
  | { readonly kind: 'proposeMapping' }
  | { readonly kind: 'revokeRecert'; readonly item: RecertificationOut };

export function RoleMappingsAndRecertPanel() {
  const mappingsQuery = useGet<RoleMappingOut[]>('/governance/role-mappings');
  const recertQuery = useGet<RecertificationOut[]>('/governance/recertifications');
  const runAction = useAction();
  const [dialog, openDialog, closeDialog] = useDialog<PanelDialog>();

  const [designationId, setDesignationId] = useState('');
  const [sharedRoleId, setSharedRoleId] = useState('');
  const [unitType, setUnitType] = useState<RoleMappingUnitType>('ANY');
  const [scopeCode, setScopeCode] = useState<ScopeType>('BRANCH');
  const [sensitivityClass, setSensitivityClass] = useState<SensitivityClass>('INTERNAL');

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

  const handleProposeMapping = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createRoleMapping({
            designation_id: designationId.trim(),
            shared_role_id: sharedRoleId.trim(),
            unit_type: unitType,
            scope_code: scopeCode,
            allowed_classes: [sensitivityClass],
          }),
        'Role mapping proposed',
      );
      setDesignationId('');
      setSharedRoleId('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not propose role mapping.');
    } finally {
      setBusy(false);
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
                { h: 'Unit Type', k: 'unit_type' },
                { h: 'Scope', f: (r) => <Pill>{r.scope_code}</Pill> },
                { h: 'Classes', f: (r) => r.allowed_classes.join(', ') },
                { h: 'Ver', f: (r) => `v${r.version_no}` },
                {
                  h: 'Approval',
                  f: (r) => (
                    <Pill kind={r.is_approved ? 'good' : 'warn'}>
                      {r.is_approved ? 'Approved' : 'Pending'}
                    </Pill>
                  ),
                },
                {
                  h: 'Actions',
                  f: (r) =>
                    !r.is_approved ? (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => void handleApproveMapping(r.role_mapping_id)}
                      >
                        Approve
                      </button>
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

      {dialog?.kind === 'proposeMapping' && (
        <Modal title="Propose designation role mapping" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleProposeMapping(e)}>
            <div className="fld full">
              <label htmlFor="gov-map-desig">Designation UUID</label>
              <input id="gov-map-desig" required value={designationId} onChange={(e) => setDesignationId(e.target.value)} />
            </div>
            <div className="fld full">
              <label htmlFor="gov-map-role">Shared Role UUID</label>
              <input id="gov-map-role" required value={sharedRoleId} onChange={(e) => setSharedRoleId(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="gov-map-unit">Unit type</label>
              <select id="gov-map-unit" value={unitType} onChange={(e) => setUnitType(e.target.value as RoleMappingUnitType)}>
                <option value="ANY">ANY</option>
                <option value="HEAD_OFFICE">HEAD_OFFICE</option>
                <option value="BRANCH">BRANCH</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="gov-map-scope">ABAC scope</label>
              <select id="gov-map-scope" value={scopeCode} onChange={(e) => setScopeCode(e.target.value as ScopeType)}>
                <option value="BRANCH">BRANCH</option>
                <option value="DEPARTMENT_SUBTREE">DEPARTMENT_SUBTREE</option>
                <option value="TEAM">TEAM</option>
                <option value="COMPANY">COMPANY</option>
                <option value="SELF">SELF</option>
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="gov-map-class">Allowed sensitivity class</label>
              <select
                id="gov-map-class"
                value={sensitivityClass}
                onChange={(e) => setSensitivityClass(e.target.value as SensitivityClass)}
              >
                <option value="INTERNAL">INTERNAL</option>
                <option value="CONFIDENTIAL">CONFIDENTIAL</option>
                <option value="RESTRICTED_PAYROLL">RESTRICTED_PAYROLL</option>
                <option value="RESTRICTED_MEDICAL">RESTRICTED_MEDICAL</option>
                <option value="BOARD">BOARD</option>
              </select>
            </div>
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Submit proposal</button>
            </div>
          </form>
        </Modal>
      )}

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
