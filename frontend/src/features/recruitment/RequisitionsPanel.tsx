import { useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Modal, Pill, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import type { EmployeeOptionOut } from '../../services/api/employees';
import type { BranchOut, DepartmentOut, DesignationOut, PositionOut } from '../../services/api/org';
import {
  createRequisition,
  decideRequisitionStep,
  type RequisitionOut,
  type RequisitionReason,
} from '../../services/api/talent';

interface RequisitionsPanelProps {
  readonly branches: readonly BranchOut[];
  readonly departments: readonly DepartmentOut[];
  readonly designations: readonly DesignationOut[];
  readonly positions: readonly PositionOut[];
  readonly employees: readonly EmployeeOptionOut[];
}

export function RequisitionsPanel({
  branches,
  departments,
  designations,
  positions,
  employees,
}: RequisitionsPanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const reqsQ = useGet<RequisitionOut[]>('/talent/requisitions');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [modalOpen, setModalOpen] = useState(false);

  const [reference, setReference] = useState('');
  const [branchId, setBranchId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [positionId, setPositionId] = useState('');
  const [hiringManagerId, setHiringManagerId] = useState('');
  const [headcount, setHeadcount] = useState('1');
  const [reason, setReason] = useState<RequisitionReason>('NEW');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const filtered = useMemo(() => {
    const items = reqsQ.data ?? [];
    const term = search.trim().toLowerCase();
    return items.filter((r) => {
      if (statusFilter && r.requisition_status !== statusFilter) return false;
      if (!term) return true;
      return r.requisition_reference.toLowerCase().includes(term) || r.reason.toLowerCase().includes(term);
    });
  }, [reqsQ.data, search, statusFilter]);

  const branchNameOf = (id: string) => branches.find((b) => b.branch_id === id)?.branch_name ?? id;
  const desigTitleOf = (id: string | null) =>
    id ? (designations.find((d) => d.designation_id === id)?.title ?? id) : '—';

  const handleOpenCreate = () => {
    setReference('');
    setBranchId(branches[0]?.branch_id ?? '');
    setDepartmentId('');
    setDesignationId('');
    setPositionId('');
    setHiringManagerId(employees[0]?.employee_id ?? '');
    setHeadcount('1');
    setReason('NEW');
    setError('');
    setModalOpen(true);
  };

  const handleCreate = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const hc = Number(headcount);
    if (reference.trim().length < 3 || !branchId || !hiringManagerId) {
      setError('Reference, branch, and hiring manager are required.');
      return;
    }
    if (!positionId && !designationId) {
      setError('Select either a vacant position or a proposed designation.');
      return;
    }
    if (!Number.isInteger(hc) || hc < 1 || hc > 50) {
      setError('Headcount must be an integer between 1 and 50.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await createRequisition({
        requisition_reference: reference.trim(),
        branch_id: branchId,
        department_id: departmentId || null,
        position_id: positionId || null,
        proposed_designation_id: designationId || null,
        headcount: hc,
        reason,
        hiring_manager_employee_id: hiringManagerId,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Requisition created');
      setModalOpen(false);
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not create requisition.');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveStep = async (requisitionId: string) => {
    setActionError('');
    try {
      await decideRequisitionStep(requisitionId, 1, { decision: 'APPROVED' });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Requisition approval step recorded');
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not record requisition approval.');
    }
  };

  return (
    <Card
      title="Job Requisitions"
      actions={
        <button type="button" className="btn sm primary" onClick={handleOpenCreate}>
          New requisition
        </button>
      }
    >
      <div className="filters">
        <input
          type="search"
          aria-label="Search requisitions"
          placeholder="Search reference or reason…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Filter requisition status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">All statuses</option>
          <option value="PENDING_APPROVAL">PENDING_APPROVAL</option>
          <option value="OPEN">OPEN</option>
          <option value="FILLED">FILLED</option>
          <option value="CANCELLED">CANCELLED</option>
        </select>
      </div>

      {actionError && <div className="alert bad" role="alert">{actionError}</div>}

      <Async q={reqsQ}>
        {() => (
          <Table<RequisitionOut>
            rows={filtered}
            keyOf={(r) => r.requisition_id}
            empty="No job requisitions found."
            cols={[
              { h: 'Reference', f: (r) => <b className="mono">{r.requisition_reference}</b> },
              { h: 'Branch', f: (r) => branchNameOf(r.branch_id) },
              { h: 'Designation', f: (r) => desigTitleOf(r.proposed_designation_id) },
              { h: 'Headcount', f: (r) => r.headcount, num: true },
              { h: 'Reason', f: (r) => r.reason },
              { h: 'Status', f: (r) => <Pill>{r.requisition_status}</Pill> },
              {
                h: 'Actions',
                f: (r) =>
                  r.requisition_status === 'PENDING_APPROVAL' ? (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void handleApproveStep(r.requisition_id)}
                    >
                      Approve step 1
                    </button>
                  ) : (
                    <span className="sm muted">—</span>
                  ),
              },
            ]}
          />
        )}
      </Async>

      {modalOpen && (
        <Modal title="Open Job Requisition" onClose={() => setModalOpen(false)} wide>
          <form className="grid-form" noValidate onSubmit={(e) => void handleCreate(e)}>
            <div className="fld">
              <label htmlFor="req-ref">Requisition reference <span className="req">*</span></label>
              <input id="req-ref" value={reference} onChange={(e) => setReference(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="req-reason">Reason</label>
              <select id="req-reason" value={reason} onChange={(e) => setReason(e.target.value as RequisitionReason)}>
                <option value="NEW">NEW</option>
                <option value="REPLACEMENT">REPLACEMENT</option>
                <option value="EXPANSION">EXPANSION</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="req-branch">Branch <span className="req">*</span></label>
              <select id="req-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} required>
                <option value="">Select branch…</option>
                {branches.map((b) => (
                  <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="req-dept">Department</label>
              <select id="req-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                <option value="">Any / Optional</option>
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="req-desig">Designation</label>
              <select id="req-desig" value={designationId} onChange={(e) => setDesignationId(e.target.value)}>
                <option value="">Select designation…</option>
                {designations.map((d) => (
                  <option key={d.designation_id} value={d.designation_id}>{d.title}</option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="req-pos">Position</label>
              <select id="req-pos" value={positionId} onChange={(e) => setPositionId(e.target.value)}>
                <option value="">None (proposed designation)</option>
                {positions.filter((p) => p.position_status === 'VACANT' && !p.reserved).map((p) => (
                  <option key={p.position_id} value={p.position_id}>{p.position_code}</option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="req-mgr">Hiring manager <span className="req">*</span></label>
              <select id="req-mgr" value={hiringManagerId} onChange={(e) => setHiringManagerId(e.target.value)} required>
                <option value="">Select hiring manager…</option>
                {employees.map((emp) => (
                  <option key={emp.employee_id} value={emp.employee_id}>
                    {emp.display_name} ({emp.employee_number})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="req-hc">Headcount</label>
              <input id="req-hc" type="number" min={1} max={50} value={headcount} onChange={(e) => setHeadcount(e.target.value)} />
            </div>
            {error && <div className="form-err full" role="alert">{error}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setModalOpen(false)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>
                {busy ? 'Creating…' : 'Create requisition'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </Card>
  );
}
