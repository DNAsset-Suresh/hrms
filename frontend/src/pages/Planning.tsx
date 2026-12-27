import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Async, Card, Kpi, PageHead, Table } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { BranchOut, DepartmentOut, PositionOut } from '../services/api/org';
import type { RequisitionOut } from '../services/api/talent';
import { num } from '../services/format';

interface DepartmentPlanRow {
  readonly department_id: string;
  readonly department_name: string;
  readonly branch_name: string;
  readonly filled: number;
  readonly vacant: number;
  readonly frozen: number;
  readonly openRequisitionHc: number;
}

export function Planning() {
  const { t } = useI18n();
  const branchesQ = useGet<BranchOut[]>('/org/branches');
  const departmentsQ = useGet<DepartmentOut[]>('/org/departments');
  const positionsQ = useGet<PositionOut[]>('/org/positions');
  const requisitionsQ = useGet<RequisitionOut[]>('/talent/requisitions');

  const branches = branchesQ.data ?? [];
  const positions = positionsQ.data ?? [];
  const requisitions = requisitionsQ.data ?? [];

  const rows: DepartmentPlanRow[] = useMemo(() => {
    const departments = departmentsQ.data ?? [];
    const branchNameOf = (branchId: string) =>
      branches.find((b) => b.branch_id === branchId)?.branch_name ?? branchId;

    return departments.map((dept) => {
      const deptPositions = positions.filter((p) => p.department_id === dept.department_id);
      const deptReqs = requisitions.filter(
        (r) => r.department_id === dept.department_id && (r.requisition_status === 'OPEN' || r.requisition_status === 'PENDING_APPROVAL'),
      );
      return {
        department_id: dept.department_id,
        department_name: dept.department_name,
        branch_name: branchNameOf(dept.branch_id),
        filled: deptPositions.filter((p) => p.position_status === 'FILLED').length,
        vacant: deptPositions.filter((p) => p.position_status === 'VACANT').length,
        frozen: deptPositions.filter((p) => p.position_status === 'FROZEN').length,
        openRequisitionHc: deptReqs.reduce((acc, req) => acc + req.headcount, 0),
      };
    });
  }, [branches, departmentsQ.data, positions, requisitions]);

  const totals = useMemo(
    () =>
      rows.reduce(
        (acc, row) => ({
          filled: acc.filled + row.filled,
          vacant: acc.vacant + row.vacant,
          frozen: acc.frozen + row.frozen,
          openReqHc: acc.openReqHc + row.openRequisitionHc,
        }),
        { filled: 0, vacant: 0, frozen: 0, openReqHc: 0 },
      ),
    [rows],
  );

  return (
    <>
      <PageHead
        title={t('plan.title', 'Workforce planning')}
        desc={t('plan.desc', 'HR-SCR-06 · Departmental position capacity vs. active hiring requisitions.')}
        actions={
          <>
            <Link className="btn" to="/settings">
              Manage positions
            </Link>
            <Link className="btn primary" to="/recruitment">
              Open requisition
            </Link>
          </>
        }
      />

      <Async q={departmentsQ}>
        {() => (
          <>
            <div className="kpis">
              <Kpi label="Total positions" value={num(totals.filled + totals.vacant + totals.frozen)} />
              <Kpi label="Filled positions" value={num(totals.filled)} />
              <Kpi label="Vacant positions" value={num(totals.vacant)} />
              <Kpi label="Open requisition HC" value={num(totals.openReqHc)} />
            </div>

            <Card title="By department">
              <Table<DepartmentPlanRow>
                rows={rows}
                keyOf={(r) => r.department_id}
                empty="No departments configured yet."
                cols={[
                  { h: 'Department', f: (r) => <b>{r.department_name}</b> },
                  { h: 'Branch', f: (r) => r.branch_name },
                  { h: 'Filled', f: (r) => num(r.filled), num: true },
                  { h: 'Vacant', f: (r) => num(r.vacant), num: true },
                  { h: 'Frozen', f: (r) => num(r.frozen), num: true },
                  { h: 'Open Requisition HC', f: (r) => num(r.openRequisitionHc), num: true },
                ]}
              />
            </Card>
          </>
        )}
      </Async>
    </>
  );
}
