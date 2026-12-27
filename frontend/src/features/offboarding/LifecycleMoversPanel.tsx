import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Modal, Pill, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import type { EmployeeOptionOut } from '../../services/api/employees';
import {
  applyLifecycleEvent,
  createLifecycleEvent,
  decideLifecycleStep,
  type LifecycleEventOut,
  type MoverEventType,
} from '../../services/api/lifecycle';
import type { BranchOut, DepartmentOut, DesignationOut } from '../../services/api/org';
import { fdate } from '../../services/format';

interface LifecycleMoversPanelProps {
  readonly employees: readonly EmployeeOptionOut[];
  readonly branches: readonly BranchOut[];
  readonly departments: readonly DepartmentOut[];
  readonly designations: readonly DesignationOut[];
}

export function LifecycleMoversPanel({
  employees,
  branches,
  departments,
  designations,
}: LifecycleMoversPanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const eventsQ = useGet<LifecycleEventOut[]>('/lifecycle/events');

  const [modalOpen, setModalOpen] = useState(false);
  const [employeeId, setEmployeeId] = useState('');
  const [eventType, setEventType] = useState<MoverEventType>('TRANSFER');
  const [effectiveDate, setEffectiveDate] = useState('2026-12-01');
  const [branchId, setBranchId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const empLabelOf = (id: string) => {
    const emp = employees.find((e) => e.employee_id === id);
    return emp ? `${emp.display_name} (${emp.employee_number})` : id;
  };

  const handleCreate = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!employeeId || reason.trim().length < 3) {
      setError('Select an employee and enter a reason (min 3 chars).');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await createLifecycleEvent({
        employee_id: employeeId,
        event_type: eventType,
        effective_date: effectiveDate,
        to_values: {
          branch_id: branchId || null,
          department_id: departmentId || null,
          designation_id: designationId || null,
        },
        reason: reason.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Lifecycle mover event created');
      setModalOpen(false);
      setReason('');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not create lifecycle event.');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveStep = async (eventId: string) => {
    setActionError('');
    try {
      await decideLifecycleStep(eventId, 1, { decision: 'APPROVED', reason: 'Approved by HR' });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Lifecycle approval recorded');
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not approve lifecycle step.');
    }
  };

  const handleApply = async (eventId: string) => {
    setActionError('');
    try {
      await applyLifecycleEvent(eventId);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Lifecycle event applied');
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not apply lifecycle event.');
    }
  };

  return (
    <Card
      title="Effective-Dated Lifecycle Movers"
      actions={
        <button type="button" className="btn sm primary" onClick={() => { setError(''); setModalOpen(true); }}>
          Create mover event
        </button>
      }
    >
      {actionError && <div className="form-err" role="alert">{actionError}</div>}

      <Async q={eventsQ}>
        {(rows) => (
          <Table<LifecycleEventOut>
            rows={[...rows]}
            keyOf={(ev) => ev.lifecycle_event_id}
            empty="No lifecycle mover events recorded."
            cols={[
              { h: 'Event Type', f: (ev) => <b>{ev.event_type}</b> },
              { h: 'Employee', f: (ev) => empLabelOf(ev.employee_id) },
              { h: 'Effective Date', f: (ev) => fdate(ev.effective_date) },
              {
                h: 'Payroll Arrears',
                f: (ev) => (ev.arrears_required ? <Pill kind="warn">Arrears flagged</Pill> : <span className="sm muted">—</span>),
              },
              {
                h: 'Status',
                f: (ev) => (
                  <Pill kind={ev.event_status === 'APPLIED' ? 'good' : 'warn'}>{ev.event_status}</Pill>
                ),
              },
              {
                h: 'Actions',
                f: (ev) => (
                  <div className="inline">
                    {ev.event_status === 'PENDING_APPROVAL' && (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => void handleApproveStep(ev.lifecycle_event_id)}
                      >
                        Approve step 1
                      </button>
                    )}
                    {ev.event_status === 'APPROVED' && (
                      <button
                        type="button"
                        className="btn sm primary"
                        onClick={() => void handleApply(ev.lifecycle_event_id)}
                      >
                        Apply event
                      </button>
                    )}
                    {ev.event_status === 'APPLIED' && <span className="sm muted">Applied</span>}
                  </div>
                ),
              },
            ]}
          />
        )}
      </Async>

      {modalOpen && (
        <Modal title="Create Lifecycle Mover Event" onClose={() => setModalOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleCreate(e)}>
            <div className="fld full">
              <label htmlFor="mv-emp">Employee <span className="req">*</span></label>
              <select id="mv-emp" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} required>
                <option value="">Select employee…</option>
                {employees.map((emp) => (
                  <option key={emp.employee_id} value={emp.employee_id}>
                    {emp.display_name} ({emp.employee_number})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="mv-type">Event type</label>
              <select id="mv-type" value={eventType} onChange={(e) => setEventType(e.target.value as MoverEventType)}>
                <option value="TRANSFER">TRANSFER</option>
                <option value="PROMOTION">PROMOTION</option>
                <option value="DESIGNATION_CHANGE">DESIGNATION_CHANGE</option>
                <option value="GRADE_CHANGE">GRADE_CHANGE</option>
                <option value="MANAGER_CHANGE">MANAGER_CHANGE</option>
                <option value="CONFIRMATION">CONFIRMATION</option>
                <option value="PROBATION_EXTENSION">PROBATION_EXTENSION</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="mv-date">Effective date</label>
              <input id="mv-date" type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="mv-branch">Target branch</label>
              <select id="mv-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">Unchanged</option>
                {branches.map((b) => (
                  <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="mv-dept">Target department</label>
              <select id="mv-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                <option value="">Unchanged</option>
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                ))}
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="mv-desig">Target designation</label>
              <select id="mv-desig" value={designationId} onChange={(e) => setDesignationId(e.target.value)}>
                <option value="">Unchanged</option>
                {designations.map((d) => (
                  <option key={d.designation_id} value={d.designation_id}>{d.title}</option>
                ))}
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="mv-reason">Reason <span className="req">*</span></label>
              <textarea id="mv-reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
            </div>
            {error && <div className="form-err full" role="alert">{error}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setModalOpen(false)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save lifecycle event'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </Card>
  );
}
