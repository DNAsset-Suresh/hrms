import { useState, type FormEvent, type ReactNode } from 'react';
import { Modal } from '../../components/ui';
import { useAction } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createDepartment,
  createTeam,
  type BranchOut,
  type DepartmentOut,
  type TeamOut,
} from '../../services/api/org';
import { closeDepartment, closeTeam, renameTeam, updateDepartment } from '../../services/api/orgDepartments';
import { possibleParents } from './departmentTree';

export type DepartmentDialog =
  | { readonly kind: 'addDepartment'; readonly parentId: string }
  | { readonly kind: 'editDepartment'; readonly department: DepartmentOut }
  | { readonly kind: 'closeDepartment'; readonly department: DepartmentOut }
  | { readonly kind: 'addTeam'; readonly departmentId: string }
  | { readonly kind: 'editTeam'; readonly team: TeamOut }
  | { readonly kind: 'closeTeam'; readonly team: TeamOut };

interface DialogProps {
  readonly branch: BranchOut;
  readonly departments: readonly DepartmentOut[];
  readonly onClose: () => void;
}

interface FormShellProps {
  readonly title: string;
  readonly submitLabel: string;
  readonly success: string;
  readonly action: () => Promise<unknown>;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

function FormShell({ title, submitLabel, success, action, onClose, children }: FormShellProps) {
  const runAction = useAction();
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(action, success);
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not save the change.');
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form className="grid-form" onSubmit={(e) => void submit(e)}>
        {children}
        {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{submitLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

function ParentSelect(props: {
  readonly value: string;
  readonly options: readonly DepartmentOut[];
  readonly onChange: (id: string) => void;
}) {
  return (
    <div className="fld full">
      <label htmlFor="org-dept-parent">Parent department</label>
      <select id="org-dept-parent" value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        <option value="">None (top level)</option>
        {props.options.map((d) => (
          <option key={d.department_id} value={d.department_id}>
            {d.department_name} ({d.department_code})
          </option>
        ))}
      </select>
    </div>
  );
}

function AddDepartment({ branch, departments, onClose, parentId }: DialogProps & { readonly parentId: string }) {
  const [parent, setParent] = useState(parentId);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [validFrom, setValidFrom] = useState(() => new Date().toISOString().slice(0, 10));

  return (
    <FormShell
      title="Add department"
      submitLabel="Create department"
      success="Department created"
      onClose={onClose}
      action={() =>
        createDepartment({
          company_id: branch.company_id,
          branch_id: branch.branch_id,
          parent_department_id: parent || null,
          department_code: code.trim(),
          department_name: name.trim(),
          valid_from: validFrom,
        })
      }
    >
      <ParentSelect value={parent} options={departments} onChange={setParent} />
      <div className="fld">
        <label htmlFor="org-dept-code">Department code</label>
        <input id="org-dept-code" required value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
      <div className="fld">
        <label htmlFor="org-dept-name">Department name</label>
        <input id="org-dept-name" required value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="fld full">
        <label htmlFor="org-dept-valid">Valid from</label>
        <input id="org-dept-valid" type="date" required value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
      </div>
    </FormShell>
  );
}

function EditDepartment({ departments, onClose, department }: DialogProps & { readonly department: DepartmentOut }) {
  const [name, setName] = useState(department.department_name);
  const [parent, setParent] = useState(department.parent_department_id ?? '');
  const moved = parent !== (department.parent_department_id ?? '');

  return (
    <FormShell
      title={`Edit ${department.department_name}`}
      submitLabel="Save department"
      success="Department saved"
      onClose={onClose}
      action={() =>
        updateDepartment(department.department_id, {
          department_name: name.trim(),
          ...(moved ? { parent_department_id: parent || null } : {}),
        })
      }
    >
      <div className="fld full">
        <label htmlFor="org-dept-name">Department name</label>
        <input id="org-dept-name" required value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <ParentSelect
        value={parent}
        options={possibleParents(departments, department.department_id)}
        onChange={setParent}
      />
    </FormShell>
  );
}

function AddTeam({ departments, onClose, departmentId }: DialogProps & { readonly departmentId: string }) {
  const [chosen, setChosen] = useState(departmentId);
  const [name, setName] = useState('');
  const target = chosen || departments[0]?.department_id || '';

  return (
    <FormShell
      title="Add team"
      submitLabel="Create team"
      success="Team created"
      onClose={onClose}
      action={() => createTeam({ department_id: target, team_name: name.trim() })}
    >
      <div className="fld full">
        <label htmlFor="org-team-dept">Department</label>
        <select id="org-team-dept" required value={target} onChange={(e) => setChosen(e.target.value)}>
          {departments.map((d) => (
            <option key={d.department_id} value={d.department_id}>
              {d.department_name} ({d.department_code})
            </option>
          ))}
        </select>
      </div>
      <div className="fld full">
        <label htmlFor="org-team-name">Team name</label>
        <input id="org-team-name" required value={name} onChange={(e) => setName(e.target.value)} />
      </div>
    </FormShell>
  );
}

function RenameTeam({ onClose, team }: DialogProps & { readonly team: TeamOut }) {
  const [name, setName] = useState(team.team_name);
  return (
    <FormShell
      title={`Rename ${team.team_name}`}
      submitLabel="Save team"
      success="Team saved"
      onClose={onClose}
      action={() => renameTeam(team.team_id, name.trim())}
    >
      <div className="fld full">
        <label htmlFor="org-team-name">Team name</label>
        <input id="org-team-name" required value={name} onChange={(e) => setName(e.target.value)} />
      </div>
    </FormShell>
  );
}

export function DepartmentTeamModals(props: DialogProps & { readonly dialog: DepartmentDialog }) {
  const { dialog, ...rest } = props;
  switch (dialog.kind) {
    case 'addDepartment':
      return <AddDepartment {...rest} parentId={dialog.parentId} />;
    case 'editDepartment':
      return <EditDepartment {...rest} department={dialog.department} />;
    case 'addTeam':
      return <AddTeam {...rest} departmentId={dialog.departmentId} />;
    case 'editTeam':
      return <RenameTeam {...rest} team={dialog.team} />;
    case 'closeDepartment':
      return (
        <FormShell
          title={`Close ${dialog.department.department_name}`}
          submitLabel="Close department"
          success="Department closed"
          onClose={rest.onClose}
          action={() => closeDepartment(dialog.department.department_id)}
        >
          <p className="full">The department is kept in history. Its employees, positions and sub-departments must be moved out first.</p>
        </FormShell>
      );
    case 'closeTeam':
      return (
        <FormShell
          title={`Close ${dialog.team.team_name}`}
          submitLabel="Close team"
          success="Team closed"
          onClose={rest.onClose}
          action={() => closeTeam(dialog.team.team_id)}
        >
          <p className="full">The team is kept in history. Its employees and positions must be moved out first.</p>
        </FormShell>
      );
  }
}
