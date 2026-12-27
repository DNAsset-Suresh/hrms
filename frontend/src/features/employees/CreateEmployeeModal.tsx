import { useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { useAction } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createEmployee,
  type EmployeeStatus,
  type EmploymentType,
} from '../../services/api/employees';
import type { BranchOut, CompanyOut, DepartmentOut, DesignationOut } from '../../services/api/org';

export interface CreateEmployeeModalProps {
  readonly companies: readonly CompanyOut[];
  readonly branches: readonly BranchOut[];
  readonly departments: readonly DepartmentOut[];
  readonly designations: readonly DesignationOut[];
  readonly onClose: () => void;
}

export function CreateEmployeeModal({
  companies,
  branches,
  departments,
  designations,
  onClose,
}: CreateEmployeeModalProps) {
  const runAction = useAction();

  const [companyId, setCompanyId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [designationId, setDesignationId] = useState('');

  const [empNumber, setEmpNumber] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [workEmail, setWorkEmail] = useState('');
  const [dob, setDob] = useState('');
  const [joiningDate, setJoiningDate] = useState('2026-12-27');
  const [employmentType, setEmploymentType] = useState<EmploymentType>('PERMANENT');
  const [employeeStatus, setEmployeeStatus] = useState<EmployeeStatus>('ACTIVE');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const resolvedCompanyId = companyId || companies[0]?.company_id || branches[0]?.company_id || '';
  const resolvedBranchId = branchId || branches[0]?.branch_id || '';
  const resolvedDesigId = designationId || designations[0]?.designation_id || '';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!resolvedCompanyId || !resolvedBranchId || !resolvedDesigId) {
      setErrorMessage('Configure at least one company, branch, and designation first.');
      return;
    }
    if (dob && dob >= joiningDate) {
      setErrorMessage('Date of birth must precede joining date.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createEmployee({
            company_id: resolvedCompanyId,
            employee_number: empNumber.trim(),
            first_name: firstName.trim(),
            ...(lastName.trim() ? { last_name: lastName.trim() } : {}),
            ...(workEmail.trim() ? { work_email: workEmail.trim() } : {}),
            ...(dob ? { date_of_birth: dob } : {}),
            employment_type: employmentType,
            employee_status: employeeStatus,
            joining_date: joiningDate,
            branch_id: resolvedBranchId,
            ...(departmentId ? { department_id: departmentId } : {}),
            designation_id: resolvedDesigId,
          }),
        'Employee record created',
      );
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not create employee record.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Add employee" wide onClose={onClose}>
      <form className="grid-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld">
          <label htmlFor="emp-create-num">Employee number</label>
          <input id="emp-create-num" required value={empNumber} onChange={(e) => setEmpNumber(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="emp-create-email">Work email</label>
          <input id="emp-create-email" type="email" value={workEmail} onChange={(e) => setWorkEmail(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="emp-create-fn">First name</label>
          <input id="emp-create-fn" required value={firstName} onChange={(e) => setFirstName(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="emp-create-ln">Last name</label>
          <input id="emp-create-ln" value={lastName} onChange={(e) => setLastName(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="emp-create-dob">Date of birth</label>
          <input id="emp-create-dob" type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="emp-create-doj">Joining date</label>
          <input id="emp-create-doj" type="date" required value={joiningDate} onChange={(e) => setJoiningDate(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="emp-create-comp">Company</label>
          <select id="emp-create-comp" value={resolvedCompanyId} onChange={(e) => setCompanyId(e.target.value)}>
            {companies.map((c) => (
              <option key={c.company_id} value={c.company_id}>{c.legal_name}</option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="emp-create-branch">Branch</label>
          <select id="emp-create-branch" value={resolvedBranchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => (
              <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="emp-create-dept">Department</label>
          <select id="emp-create-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">Unassigned</option>
            {departments.map((d) => (
              <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="emp-create-desig">Designation</label>
          <select id="emp-create-desig" value={resolvedDesigId} onChange={(e) => setDesignationId(e.target.value)}>
            {designations.map((d) => (
              <option key={d.designation_id} value={d.designation_id}>{d.title}</option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="emp-create-type">Employment type</label>
          <select id="emp-create-type" value={employmentType} onChange={(e) => setEmploymentType(e.target.value as EmploymentType)}>
            <option value="PERMANENT">Permanent</option>
            <option value="CONTRACT">Contract</option>
            <option value="INTERN">Intern</option>
            <option value="CONSULTANT">Consultant</option>
            <option value="FRANCHISE_STAFF">Franchise Staff</option>
          </select>
        </div>
        <div className="fld">
          <label htmlFor="emp-create-status">Initial status</label>
          <select id="emp-create-status" value={employeeStatus} onChange={(e) => setEmployeeStatus(e.target.value as EmployeeStatus)}>
            <option value="ACTIVE">ACTIVE</option>
            <option value="PRE_JOINING">PRE_JOINING</option>
          </select>
        </div>
        {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create employee'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
