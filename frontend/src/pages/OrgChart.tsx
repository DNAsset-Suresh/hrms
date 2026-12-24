import { Async, Card, PageHead, Pill, Table } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type {
  CrmsDistrictOfficeItem,
  OrgBranchItem,
  OrgChartEdge,
  OrgChartNode,
  OrgChartResponse,
} from '../services/hrmsApi';

export function OrgChart() {
  const { t } = useI18n();
  const branchesQ = useGet<OrgBranchItem[]>('/org/branches');
  const chartQ = useGet<OrgChartResponse>('/org/chart');
  const districtsQ = useGet<CrmsDistrictOfficeItem[]>('/districts/offices');

  return (
    <>
      <PageHead title={t('org.title')} desc={t('org.desc')} />

      <Card title="Head Office & Branch Directory">
        <Async q={branchesQ}>
          {(rows) => (
            <Table<OrgBranchItem>
              rows={rows}
              keyOf={(r) => r.branch_id}
              empty="No active branches found."
              cols={[
                { h: 'Code', k: 'branch_code' },
                { h: 'Branch Name', k: 'branch_name' },
                { h: 'Type', f: (r) => <Pill kind={r.is_head_office ? 'good' : 'info'}>{r.is_head_office ? 'Head Office' : 'Branch'}</Pill> },
                { h: 'Status', f: (r) => <Pill>{r.branch_status}</Pill> },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card title="Reporting Lines (Solid Operational & Dotted Functional)">
        <Async q={chartQ}>
          {(chart) => (
            <>
              <Table<OrgChartNode>
                rows={chart.nodes}
                keyOf={(r) => r.employee_id}
                empty="No active employees in directory scope."
                cols={[
                  { h: 'Emp #', k: 'employee_number' },
                  { h: 'Name', k: 'display_name' },
                  { h: 'Designation', k: 'designation_code' },
                  { h: 'Branch', k: 'branch_name' },
                ]}
              />
              {chart.edges.length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <Table<OrgChartEdge>
                    rows={chart.edges}
                    keyOf={(r) => `${r.employee_id}-${r.manager_employee_id}-${r.line_type}`}
                    cols={[
                      { h: 'Employee ID', k: 'employee_id' },
                      { h: 'Manager ID', k: 'manager_employee_id' },
                      { h: 'Line Type', f: (r) => <Pill kind={r.line_type === 'SOLID' ? 'good' : 'warn'}>{r.line_type}</Pill> },
                      { h: 'Functional Purpose', f: (r) => r.purpose_code || 'Operational (Solid)' },
                    ]}
                  />
                </div>
              )}
            </>
          )}
        </Async>
      </Card>

      <Card title="CRMS District Office Mappings">
        <Async q={districtsQ}>
          {(rows) => (
            <Table<CrmsDistrictOfficeItem>
              rows={rows}
              keyOf={(r) => `${r.district_code}-${r.branch_id}`}
              empty="No active district mappings."
              cols={[
                { h: 'District Code', k: 'district_code' },
                { h: 'Branch Code', k: 'branch_code' },
                { h: 'Branch Name', k: 'branch_name' },
                { h: 'Shared Office ID', k: 'office_id' },
              ]}
            />
          )}
        </Async>
      </Card>
    </>
  );
}
