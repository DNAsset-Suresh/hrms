import { useState } from 'react';
import { Async, Card } from '../../components/ui';
import { useOptionalMe } from '../../hooks/auth';
import { useDialog, useGet } from '../../hooks/data';
import type { BranchOut, CompanyOut, DepartmentOut, TeamOut } from '../../services/api/org';
import { departmentsPath, teamsPath } from '../../services/api/orgDepartments';
import { DepartmentTeamModals, type DepartmentDialog } from './DepartmentTeamModals';
import { buildDepartmentTree } from './departmentTree';
import { DepartmentTreeView } from './DepartmentTreeView';

export function DepartmentTeamPanel() {
  const me = useOptionalMe();
  // Cosmetic only: the API decides who may change departments.
  const canManage = me === null || me.user.permissions.includes('org.department.manage');
  // The server returns other companies only to an Overall Admin, with the caller's own first.
  const companiesQuery = useGet<CompanyOut[]>('/org/companies?all_companies=true');
  const [chosenCompanyId, setChosenCompanyId] = useState('');
  const [chosenBranchId, setChosenBranchId] = useState('');
  const [dialog, openDialog, closeDialog] = useDialog<DepartmentDialog>();

  const companies = companiesQuery.data ?? [];
  const companyId = chosenCompanyId || companies[0]?.company_id || '';
  const companyParam = chosenCompanyId || undefined;
  const branchesQuery = useGet<BranchOut[]>(
    chosenCompanyId ? `/org/branches?company_id=${encodeURIComponent(chosenCompanyId)}` : '/org/branches',
  );
  const branches = branchesQuery.data ?? [];
  const branch = branches.find((b) => b.branch_id === chosenBranchId) ?? branches[0];
  const departmentsQuery = useGet<DepartmentOut[]>(
    branch ? departmentsPath({ company_id: companyParam, branch_id: branch.branch_id }) : null,
  );
  const teams = useGet<TeamOut[]>(teamsPath({ company_id: companyParam })).data ?? [];
  const departments = (departmentsQuery.data ?? []).filter((d) => d.branch_id === branch?.branch_id);

  return (
    <div className="stack">
      <Card
        title="Departments and teams"
        actions={
          canManage && branch ? (
            <>
              <button
                type="button"
                className="btn sm primary"
                onClick={() => openDialog({ kind: 'addDepartment', parentId: '' })}
              >
                Add department
              </button>
              <button
                type="button"
                className="btn sm"
                disabled={departments.length === 0}
                onClick={() => openDialog({ kind: 'addTeam', departmentId: '' })}
              >
                Add team
              </button>
            </>
          ) : null
        }
      >
        <div className="grid-form">
          {companies.length > 1 && (
            <div className="fld">
              <label htmlFor="org-dept-company">Company</label>
              <select
                id="org-dept-company"
                value={companyId}
                onChange={(e) => {
                  setChosenCompanyId(e.target.value);
                  setChosenBranchId('');
                }}
              >
                {companies.map((c) => (
                  <option key={c.company_id} value={c.company_id}>
                    {c.legal_name} ({c.company_code})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="fld">
            <label htmlFor="org-dept-branch">Head Office or branch</label>
            <select id="org-dept-branch" value={branch?.branch_id ?? ''} onChange={(e) => setChosenBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.branch_id} value={b.branch_id}>
                  {b.branch_name} ({b.branch_code})
                </option>
              ))}
            </select>
          </div>
        </div>
        {branch && (
          <Async q={departmentsQuery}>
            {() =>
              departments.length === 0 ? (
                <p>No departments here. Employees can be assigned to the branch directly.</p>
              ) : (
                <DepartmentTreeView
                  nodes={buildDepartmentTree(departments)}
                  teams={teams}
                  canManage={canManage}
                  onAction={openDialog}
                />
              )
            }
          </Async>
        )}
      </Card>

      {dialog && branch && (
        <DepartmentTeamModals dialog={dialog} branch={branch} departments={departments} onClose={closeDialog} />
      )}
    </div>
  );
}
