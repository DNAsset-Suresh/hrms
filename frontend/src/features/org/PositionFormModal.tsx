import { useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { useAction } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createPosition,
  type BranchOut,
  type DepartmentOut,
  type DesignationOut,
  type GradeOut,
  type PositionOut,
  type TeamOut,
} from '../../services/api/org';

export interface PositionFormOptions {
  readonly branches: readonly BranchOut[];
  readonly departments: readonly DepartmentOut[];
  readonly teams: readonly TeamOut[];
  readonly designations: readonly DesignationOut[];
  readonly grades: readonly GradeOut[];
  readonly positions: readonly PositionOut[];
}

interface Choice {
  readonly value: string;
  readonly label: string;
}

interface SelectProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly choices: readonly Choice[];
  readonly none?: string;
  readonly onChange: (value: string) => void;
}

function Select({ id, label, value, choices, none, onChange }: SelectProps) {
  return (
    <div className="fld">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {none !== undefined && <option value="">{none}</option>}
        {choices.map((c) => (
          <option key={c.value} value={c.value}>{c.label}</option>
        ))}
      </select>
    </div>
  );
}

interface PositionFormModalProps {
  readonly companyId: string;
  readonly options: PositionFormOptions;
  readonly onClose: () => void;
}

export function PositionFormModal({ companyId, options, onClose }: PositionFormModalProps) {
  const runAction = useAction();
  const [code, setCode] = useState('');
  const [validFrom, setValidFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [designation, setDesignation] = useState('');
  const [branch, setBranch] = useState('');
  const [department, setDepartment] = useState('');
  const [team, setTeam] = useState('');
  const [grade, setGrade] = useState('');
  const [reportsTo, setReportsTo] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const titles = options.designations.filter((d) => d.is_active);
  const designationId = designation || titles[0]?.designation_id || '';
  const branchId = branch || options.branches[0]?.branch_id || '';
  const departments = options.departments.filter((d) => d.branch_id === branchId && !d.valid_until);
  const teams = options.teams.filter((t) => t.department_id === department && t.is_active);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!companyId || !designationId || !branchId) {
      setError('Select a designation and a branch.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createPosition({
            company_id: companyId,
            position_code: code.trim(),
            designation_id: designationId,
            branch_id: branchId,
            department_id: department || null,
            team_id: team || null,
            grade_id: grade || null,
            reports_to_position_id: reportsTo || null,
            valid_from: validFrom,
          }),
        'Position created',
      );
      onClose();
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Could not create position.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Add headcount position" onClose={onClose}>
      <form className="grid-form" onSubmit={(e) => void submit(e)}>
        <div className="fld">
          <label htmlFor="org-pos-code">Position code</label>
          <input id="org-pos-code" required value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="org-pos-valid">Valid from</label>
          <input id="org-pos-valid" type="date" required value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
        </div>
        <Select id="org-pos-desig" label="Designation" value={designationId} onChange={setDesignation}
          choices={titles.map((d) => ({ value: d.designation_id, label: d.title }))} />
        <Select id="org-pos-branch" label="Branch" value={branchId}
          onChange={(v) => {
            setBranch(v);
            setDepartment('');
            setTeam('');
          }}
          choices={options.branches.map((b) => ({ value: b.branch_id, label: b.branch_name }))} />
        <Select id="org-pos-dept" label="Department" value={department} none="None"
          onChange={(v) => {
            setDepartment(v);
            setTeam('');
          }}
          choices={departments.map((d) => ({ value: d.department_id, label: d.department_name }))} />
        <Select id="org-pos-team" label="Team" value={team} none="None" onChange={setTeam}
          choices={teams.map((t) => ({ value: t.team_id, label: t.team_name }))} />
        <Select id="org-pos-grade" label="Grade" value={grade} none="Default for the designation" onChange={setGrade}
          choices={options.grades.map((g) => ({ value: g.grade_id, label: g.grade_code }))} />
        <Select id="org-pos-reports" label="Reports to" value={reportsTo} none="None" onChange={setReportsTo}
          choices={options.positions
            .filter((p) => p.position_status !== 'CLOSED')
            .map((p) => ({ value: p.position_id, label: p.position_code }))} />
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>Create position</button>
        </div>
      </form>
    </Modal>
  );
}
