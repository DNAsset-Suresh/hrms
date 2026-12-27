import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createDepartment,
  createTeam,
  type BranchOut,
  type DepartmentOut,
  type TeamOut,
} from '../../services/api/org';

type DeptDialog = 'department' | 'team';

export function DepartmentTeamPanel() {
  const branchesQuery = useGet<BranchOut[]>('/org/branches');
  const deptsQuery = useGet<DepartmentOut[]>('/org/departments');
  const teamsQuery = useGet<TeamOut[]>('/org/teams');
  const runAction = useAction();
  const [dialog, openDialog, closeDialog] = useDialog<DeptDialog>();

  const [branchId, setBranchId] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [deptName, setDeptName] = useState('');
  const [validFrom, setValidFrom] = useState('2026-01-01');

  const [teamDeptId, setTeamDeptId] = useState('');
  const [teamName, setTeamName] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const selectedBranch = branchesQuery.data?.find((b) => b.branch_id === branchId) ?? branchesQuery.data?.[0];
  const resolvedDeptId = teamDeptId || deptsQuery.data?.[0]?.department_id || '';

  const handleCreateDept = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedBranch) {
      setErrorMessage('Select an active branch first.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createDepartment({
            company_id: selectedBranch.company_id,
            branch_id: selectedBranch.branch_id,
            department_code: deptCode.trim(),
            department_name: deptName.trim(),
            valid_from: validFrom,
          }),
        'Department created',
      );
      setDeptCode('');
      setDeptName('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not create department.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTeam = async (e: FormEvent) => {
    e.preventDefault();
    if (!resolvedDeptId) {
      setErrorMessage('Select a parent department first.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createTeam({
            department_id: resolvedDeptId,
            team_name: teamName.trim(),
          }),
        'Team created',
      );
      setTeamName('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not create team.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <Card
        title="Departments"
        actions={
          <button
            type="button"
            className="btn sm primary"
            onClick={() => {
              setErrorMessage('');
              openDialog('department');
            }}
          >
            Add department
          </button>
        }
      >
        <Async q={deptsQuery}>
          {(rows) => (
            <Table<DepartmentOut>
              rows={rows}
              keyOf={(r) => r.department_id}
              empty="No departments configured."
              cols={[
                { h: 'Code', k: 'department_code' },
                { h: 'Name', k: 'department_name' },
                { h: 'Valid From', k: 'valid_from' },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card
        title="Teams"
        actions={
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setErrorMessage('');
              openDialog('team');
            }}
          >
            Add team
          </button>
        }
      >
        <Async q={teamsQuery}>
          {(rows) => (
            <Table<TeamOut>
              rows={rows}
              keyOf={(r) => r.team_id}
              empty="No teams configured."
              cols={[
                { h: 'Team Name', k: 'team_name' },
                { h: 'Status', f: (r) => <Pill kind={r.is_active ? 'good' : 'warn'}>{r.is_active ? 'Active' : 'Inactive'}</Pill> },
              ]}
            />
          )}
        </Async>
      </Card>

      {dialog === 'department' && (
        <Modal title="Add department" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleCreateDept(e)}>
            <div className="fld full">
              <label htmlFor="org-dept-branch">Branch</label>
              <select
                id="org-dept-branch"
                value={selectedBranch?.branch_id ?? ''}
                onChange={(e) => setBranchId(e.target.value)}
              >
                {(branchesQuery.data ?? []).map((b) => (
                  <option key={b.branch_id} value={b.branch_id}>
                    {b.branch_name} ({b.branch_code})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="org-dept-code">Department code</label>
              <input id="org-dept-code" required value={deptCode} onChange={(e) => setDeptCode(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-dept-name">Department name</label>
              <input id="org-dept-name" required value={deptName} onChange={(e) => setDeptName(e.target.value)} />
            </div>
            <div className="fld full">
              <label htmlFor="org-dept-valid">Valid from</label>
              <input id="org-dept-valid" type="date" required value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Create department</button>
            </div>
          </form>
        </Modal>
      )}

      {dialog === 'team' && (
        <Modal title="Add team" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleCreateTeam(e)}>
            <div className="fld full">
              <label htmlFor="org-team-dept">Department</label>
              <select
                id="org-team-dept"
                value={resolvedDeptId}
                onChange={(e) => setTeamDeptId(e.target.value)}
              >
                {(deptsQuery.data ?? []).map((d) => (
                  <option key={d.department_id} value={d.department_id}>
                    {d.department_name} ({d.department_code})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="org-team-name">Team name</label>
              <input id="org-team-name" required value={teamName} onChange={(e) => setTeamName(e.target.value)} />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Create team</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
