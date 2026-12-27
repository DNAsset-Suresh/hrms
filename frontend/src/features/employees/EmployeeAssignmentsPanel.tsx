import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useAction, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import { createAssignment, type AssignmentOut } from '../../services/api/employees';
import type { BranchOut, DesignationOut } from '../../services/api/org';

export interface EmployeeAssignmentsPanelProps {
  readonly employeeId: string;
  readonly branches: readonly BranchOut[];
  readonly designations: readonly DesignationOut[];
}

export function EmployeeAssignmentsPanel({
  employeeId,
  branches,
  designations,
}: EmployeeAssignmentsPanelProps) {
  const assignmentsQuery = useGet<AssignmentOut[]>(`/employees/${employeeId}/assignments`);
  const runAction = useAction();

  const [modalOpen, setModalOpen] = useState(false);
  const [branchId, setBranchId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [isPrimary, setIsPrimary] = useState(true);
  const [validFrom, setValidFrom] = useState('2026-12-27');
  const [errorMessage, setErrorMessage] = useState('');
  const [saving, setSaving] = useState(false);

  const branchById = new Map(branches.map((b) => [b.branch_id, b.branch_name]));
  const desigById = new Map(designations.map((d) => [d.designation_id, d.title]));
  const resolvedBranchId = branchId || branches[0]?.branch_id || '';
  const resolvedDesigId = designationId || designations[0]?.designation_id || '';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!resolvedBranchId || !resolvedDesigId) {
      setErrorMessage('Select valid branch and designation.');
      return;
    }
    setErrorMessage('');
    setSaving(true);
    try {
      await runAction(
        () =>
          createAssignment(employeeId, {
            branch_id: resolvedBranchId,
            designation_id: resolvedDesigId,
            is_primary: isPrimary,
            valid_from: validFrom,
          }),
        'Assignment recorded',
      );
      setModalOpen(false);
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not save assignment.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      title="Branch & Designation Assignments"
      actions={
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            setErrorMessage('');
            setModalOpen(true);
          }}
        >
          Add assignment
        </button>
      }
    >
      <Async q={assignmentsQuery}>
        {(rows) => (
          <Table<AssignmentOut>
            rows={rows}
            keyOf={(r) => r.assignment_id}
            empty="No assignments recorded."
            cols={[
              {
                h: 'Branch',
                f: (r) => branchById.get(r.branch_id) ?? r.branch_id,
              },
              {
                h: 'Designation',
                f: (r) => desigById.get(r.designation_id) ?? r.designation_id,
              },
              {
                h: 'Primary',
                f: (r) => (r.is_primary ? <Pill kind="good">Primary</Pill> : 'Secondary'),
              },
              { h: 'Valid From', k: 'valid_from' },
              { h: 'Valid Until', f: (r) => r.valid_until ?? 'Active' },
            ]}
          />
        )}
      </Async>

      {modalOpen && (
        <Modal title="Add employee assignment" onClose={() => setModalOpen(false)}>
          <form className="grid-form" onSubmit={(e) => void handleSubmit(e)}>
            <div className="fld full">
              <label htmlFor="assign-branch">Branch</label>
              <select id="assign-branch" value={resolvedBranchId} onChange={(e) => setBranchId(e.target.value)}>
                {branches.map((b) => (
                  <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
                ))}
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="assign-desig">Designation</label>
              <select id="assign-desig" value={resolvedDesigId} onChange={(e) => setDesignationId(e.target.value)}>
                {designations.map((d) => (
                  <option key={d.designation_id} value={d.designation_id}>{d.title}</option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="assign-from">Effective from</label>
              <input id="assign-from" type="date" required value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
            </div>
            <div className="fld">
              <label className="chk" htmlFor="assign-primary">
                <input
                  id="assign-primary"
                  type="checkbox"
                  checked={isPrimary}
                  onChange={(e) => setIsPrimary(e.target.checked)}
                />
                <span>Primary assignment</span>
              </label>
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setModalOpen(false)}>Cancel</button>
              <button type="submit" className="btn primary" disabled={saving}>Save assignment</button>
            </div>
          </form>
        </Modal>
      )}
    </Card>
  );
}
