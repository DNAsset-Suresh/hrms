import type { DepartmentOut, TeamOut } from '../../services/api/org';
import type { DepartmentNode } from './departmentTree';
import type { DepartmentDialog } from './DepartmentTeamModals';

interface DepartmentTreeViewProps {
  readonly nodes: readonly DepartmentNode[];
  readonly teams: readonly TeamOut[];
  readonly canManage: boolean;
  readonly onAction: (dialog: DepartmentDialog) => void;
}

interface ActionProps {
  readonly label: string;
  readonly target: string;
  readonly onClick: () => void;
}

function Action({ label, target, onClick }: ActionProps) {
  return (
    <button type="button" className="btn sm ghost" aria-label={`${label} ${target}`} onClick={onClick}>
      {label}
    </button>
  );
}

function DepartmentActions(props: {
  readonly department: DepartmentOut;
  readonly onAction: (dialog: DepartmentDialog) => void;
}) {
  const { department, onAction } = props;
  const name = department.department_name;
  return (
    <>
      <Action
        label="Add sub-department to"
        target={name}
        onClick={() => onAction({ kind: 'addDepartment', parentId: department.department_id })}
      />
      <Action
        label="Add team to"
        target={name}
        onClick={() => onAction({ kind: 'addTeam', departmentId: department.department_id })}
      />
      <Action label="Edit" target={name} onClick={() => onAction({ kind: 'editDepartment', department })} />
      <Action label="Close" target={name} onClick={() => onAction({ kind: 'closeDepartment', department })} />
    </>
  );
}

export function DepartmentTreeView({ nodes, teams, canManage, onAction }: DepartmentTreeViewProps) {
  return (
    <ul>
      {nodes.map(({ department, children }) => {
        const own = teams.filter((t) => t.department_id === department.department_id);
        return (
          <li key={department.department_id}>
            <strong>{department.department_name}</strong>{' '}
            <span className="mono sm">{department.department_code}</span>
            {canManage && <DepartmentActions department={department} onAction={onAction} />}
            {own.length > 0 && (
              <ul aria-label={`Teams in ${department.department_name}`}>
                {own.map((team) => (
                  <li key={team.team_id}>
                    Team: <span>{team.team_name}</span>
                    {canManage && (
                      <>
                        <Action
                          label="Rename team"
                          target={team.team_name}
                          onClick={() => onAction({ kind: 'editTeam', team })}
                        />
                        <Action
                          label="Close team"
                          target={team.team_name}
                          onClick={() => onAction({ kind: 'closeTeam', team })}
                        />
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {children.length > 0 && (
              <DepartmentTreeView nodes={children} teams={teams} canManage={canManage} onAction={onAction} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
