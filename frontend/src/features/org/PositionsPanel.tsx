import { useState } from 'react';
import { Async, Card, Pill, Table } from '../../components/ui';
import { useGet } from '../../hooks/data';
import type {
  BranchOut,
  DepartmentOut,
  DesignationOut,
  GradeOut,
  PositionOut,
  TeamOut,
} from '../../services/api/org';
import { PositionActions } from './PositionActions';
import { PositionFormModal } from './PositionFormModal';

const STATUS_LABEL: Record<string, string> = {
  VACANT: 'Vacant',
  FILLED: 'Filled',
  FROZEN: 'Frozen',
  CLOSED: 'Closed',
};

const statusText = (p: PositionOut): string => (p.reserved ? 'Reserved' : (STATUS_LABEL[p.position_status] ?? p.position_status));

export function PositionsPanel({ companyId }: { readonly companyId: string }) {
  const company = companyId ? `&company_id=${encodeURIComponent(companyId)}` : '';
  const positionsQuery = useGet<PositionOut[]>(`/org/positions?limit=200${company}`);
  const branches = useGet<BranchOut[]>('/org/branches').data ?? [];
  const departments = useGet<DepartmentOut[]>(`/org/departments?limit=200${company}`).data ?? [];
  const teams = useGet<TeamOut[]>(`/org/teams?limit=200${company}`).data ?? [];
  const grades = useGet<GradeOut[]>(`/org/grades?limit=200${company}`).data ?? [];
  const designations = useGet<DesignationOut[]>(`/org/designations?limit=200${company}`).data ?? [];
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState(false);

  const all = positionsQuery.data ?? [];
  const companyBranches = branches.filter((b) => !companyId || b.company_id === companyId);
  const titleOf = (p: PositionOut) => designations.find((d) => d.designation_id === p.designation_id)?.title ?? '—';
  const unitOf = (p: PositionOut) =>
    [
      branches.find((b) => b.branch_id === p.branch_id)?.branch_name,
      departments.find((d) => d.department_id === p.department_id)?.department_name,
      teams.find((t) => t.team_id === p.team_id)?.team_name,
    ]
      .filter(Boolean)
      .join(' / ') || '—';
  const gradeOf = (p: PositionOut) => grades.find((g) => g.grade_id === p.grade_id)?.grade_code ?? '—';
  const bossOf = (p: PositionOut) => all.find((x) => x.position_id === p.reports_to_position_id)?.position_code ?? '—';

  return (
    <Card
      title="Headcount Positions"
      actions={
        <button type="button" className="btn sm" onClick={() => setAdding(true)}>
          Add position
        </button>
      }
    >
      <div className="fld">
        <label htmlFor="org-pos-filter">Show status</label>
        <select id="org-pos-filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All</option>
          {Object.entries(STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </div>
      <Async q={positionsQuery}>
        {(rows) => (
          <Table<PositionOut>
            rows={filter ? rows.filter((r) => r.position_status === filter) : rows}
            keyOf={(r) => r.position_id}
            empty="No positions configured."
            cols={[
              { h: 'Code', k: 'position_code' },
              { h: 'Designation', f: titleOf },
              { h: 'Unit', f: unitOf },
              { h: 'Grade', f: gradeOf },
              { h: 'Reports to', f: bossOf },
              { h: 'Status', f: (r) => <Pill>{statusText(r)}</Pill> },
              { h: 'Actions', f: (r) => <PositionActions position={r} /> },
            ]}
          />
        )}
      </Async>
      {adding && (
        <PositionFormModal
          companyId={companyId}
          options={{ branches: companyBranches, departments, teams, designations, grades, positions: all }}
          onClose={() => setAdding(false)}
        />
      )}
    </Card>
  );
}
