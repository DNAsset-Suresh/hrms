import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Modal, Pill, Table, useToast } from '../../components/ui';
import { useMe } from '../../hooks/auth';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import type { EmployeeOptionOut } from '../../services/api/employees';
import {
  createLeaveType,
  recordLeaveAccrual,
  type LeavePolicyOut,
  type LeaveTypeOut,
} from '../../services/api/time';
import { todayIST } from '../../services/format';

export function LeaveTypesAndPoliciesPanel({
  leaveTypes,
  employees,
}: {
  readonly leaveTypes: readonly LeaveTypeOut[];
  readonly employees: readonly EmployeeOptionOut[];
}) {
  const me = useMe();
  const toast = useToast();
  const queryClient = useQueryClient();

  const policiesQ = useGet<LeavePolicyOut[]>('/leave/policies');
  const [typeModalOpen, setTypeModalOpen] = useState(false);
  const [leaveCode, setLeaveCode] = useState('');
  const [leaveName, setLeaveName] = useState('');
  const [typeBusy, setTypeBusy] = useState(false);
  const [typeError, setTypeError] = useState('');

  const [accEmpId, setAccEmpId] = useState('');
  const [accTypeId, setAccTypeId] = useState('');
  const [accDays, setAccDays] = useState('1');
  const [accError, setAccError] = useState('');

  const handleCreateType = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!me.companyId || !leaveCode.trim() || !leaveName.trim()) {
      setTypeError('Leave code and name are required.');
      return;
    }
    setTypeBusy(true);
    setTypeError('');
    try {
      await createLeaveType({
        company_id: me.companyId,
        leave_code: leaveCode.trim().toUpperCase(),
        leave_name: leaveName.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Leave type created');
      setTypeModalOpen(false);
      setLeaveCode('');
      setLeaveName('');
    } catch (ex: unknown) {
      setTypeError(ex instanceof ApiError ? ex.message : 'Could not create leave type.');
    } finally {
      setTypeBusy(false);
    }
  };

  const handleAccrual = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!accEmpId || !accTypeId || Number(accDays) <= 0) {
      setAccError('Employee, leave type, and positive days are required.');
      return;
    }
    setAccError('');
    try {
      await recordLeaveAccrual({
        employee_id: accEmpId,
        leave_type_id: accTypeId,
        days: Number(accDays),
        effective_date: todayIST(),
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Leave ledger accrual posted');
    } catch (ex: unknown) {
      setAccError(ex instanceof ApiError ? ex.message : 'Could not record leave accrual.');
    }
  };

  return (
    <div className="stack">
      <Card
        title="Leave Types"
        actions={
          <button type="button" className="btn sm primary" onClick={() => { setTypeError(''); setTypeModalOpen(true); }}>
            New leave type
          </button>
        }
      >
        <Table<LeaveTypeOut>
          rows={[...leaveTypes]}
          keyOf={(lt) => lt.leave_type_id}
          empty="No leave types configured."
          cols={[
            { h: 'Code', f: (lt) => <b className="mono">{lt.leave_code}</b> },
            { h: 'Name', f: (lt) => lt.leave_name },
            { h: 'Paid', f: (lt) => <Pill kind={lt.is_paid ? 'good' : 'warn'}>{lt.is_paid ? 'Paid' : 'Unpaid'}</Pill> },
            { h: 'Half-day', f: (lt) => (lt.allows_half_day ? 'Allowed' : 'Full day') },
          ]}
        />
      </Card>

      <Card title="Post Append-Only Ledger Accrual">
        <form className="filters" onSubmit={(e) => void handleAccrual(e)}>
          <select aria-label="Accrual employee" value={accEmpId} onChange={(e) => setAccEmpId(e.target.value)}>
            <option value="">Select employee…</option>
            {employees.map((e) => (
              <option key={e.employee_id} value={e.employee_id}>
                {e.display_name} ({e.employee_number})
              </option>
            ))}
          </select>
          <select aria-label="Accrual leave type" value={accTypeId} onChange={(e) => setAccTypeId(e.target.value)}>
            <option value="">Select leave type…</option>
            {leaveTypes.map((lt) => (
              <option key={lt.leave_type_id} value={lt.leave_type_id}>{lt.leave_code}</option>
            ))}
          </select>
          <input type="number" step="0.5" min="0.5" aria-label="Accrual days" value={accDays} onChange={(e) => setAccDays(e.target.value)} />
          <button type="submit" className="btn sm">Post accrual</button>
        </form>
        {accError && <div className="form-err" role="alert">{accError}</div>}
      </Card>

      <Card title="Active Leave Policies">
        <Async q={policiesQ}>
          {(rows) => (
            <Table<LeavePolicyOut>
              rows={[...rows]}
              keyOf={(p) => p.leave_policy_id}
              empty="No leave policies configured."
              cols={[
                { h: 'Leave Type ID', f: (p) => <span className="mono sm">{p.leave_type_id}</span> },
                { h: 'Entitlement', f: (p) => String(p.annual_entitlement), num: true },
                { h: 'Frequency', f: (p) => <Pill>{p.accrual_frequency}</Pill> },
              ]}
            />
          )}
        </Async>
      </Card>

      {typeModalOpen && (
        <Modal title="Create Leave Type" onClose={() => setTypeModalOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleCreateType(e)}>
            <div className="fld">
              <label htmlFor="lt-code">Code <span className="req">*</span></label>
              <input id="lt-code" value={leaveCode} onChange={(e) => setLeaveCode(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="lt-name">Name <span className="req">*</span></label>
              <input id="lt-name" value={leaveName} onChange={(e) => setLeaveName(e.target.value)} required />
            </div>
            {typeError && <div className="form-err full" role="alert">{typeError}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setTypeModalOpen(false)} disabled={typeBusy}>Cancel</button>
              <button type="submit" className="btn primary" disabled={typeBusy}>Save type</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
