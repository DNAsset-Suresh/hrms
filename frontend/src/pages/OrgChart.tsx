import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, PageHead, Pill, Table } from '../components/ui';
import { useAction, useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { ApiError } from '../services/api';
import type { CrmsDistrictOfficeOut } from '../services/api/governance';
import {
  createReportingLine,
  exportOrgChart,
  type BranchOut,
  type DottedPurposeCode,
  type LineType,
  type OrgChartEdge,
  type OrgChartNode,
  type OrgChartResponse,
} from '../services/api/org';

type EdgeFilter = 'ALL' | LineType;

export function OrgChart() {
  const { t } = useI18n();
  const runAction = useAction();
  const branchesQ = useGet<BranchOut[]>('/org/branches');
  const chartQ = useGet<OrgChartResponse>('/org/chart');
  const districtsQ = useGet<CrmsDistrictOfficeOut[]>('/districts/offices');

  const [edgeFilter, setEdgeFilter] = useState<EdgeFilter>('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [employeeId, setEmployeeId] = useState('');
  const [managerId, setManagerId] = useState('');
  const [lineType, setLineType] = useState<LineType>('SOLID');
  const [purposeCode, setPurposeCode] = useState<DottedPurposeCode>('FINANCE_POLICY');
  const [validFrom, setValidFrom] = useState('2026-12-27');
  const [errorMessage, setErrorMessage] = useState('');
  const [saving, setSaving] = useState(false);

  const handleCreateLine = async (e: FormEvent) => {
    e.preventDefault();
    if (employeeId.trim() === managerId.trim()) {
      setErrorMessage('An employee cannot report to themselves.');
      return;
    }
    setErrorMessage('');
    setSaving(true);
    try {
      await runAction(
        () =>
          createReportingLine({
            employee_id: employeeId.trim(),
            manager_employee_id: managerId.trim(),
            line_type: lineType,
            purpose_code: lineType === 'DOTTED' ? purposeCode : null,
            valid_from: validFrom,
          }),
        'Reporting line recorded',
      );
      setEmployeeId('');
      setManagerId('');
      setModalOpen(false);
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not save reporting line.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHead
        title={t('org.title')}
        desc={t('org.desc')}
        actions={
          <div className="row">
            <button type="button" className="btn sm" onClick={() => void exportOrgChart('csv')}>
              Export CSV
            </button>
            <button type="button" className="btn sm" onClick={() => void exportOrgChart('json')}>
              Export JSON
            </button>
            <button
              type="button"
              className="btn sm primary"
              onClick={() => {
                setErrorMessage('');
                setModalOpen(true);
              }}
            >
              Add reporting line
            </button>
          </div>
        }
      />

      <Card title="Head Office & Branch Directory">
        <Async q={branchesQ}>
          {(rows) => (
            <Table<BranchOut>
              rows={rows}
              keyOf={(r) => r.branch_id}
              empty="No active branches found."
              cols={[
                { h: 'Code', k: 'branch_code' },
                { h: 'Branch Name', k: 'branch_name' },
                {
                  h: 'Shared Office ID',
                  f: (r) => (
                    <span className="mono sm" title={r.office_id}>
                      {r.office_id.slice(0, 8)}...
                    </span>
                  ),
                },
                {
                  h: 'Type',
                  f: (r) => <Pill kind={r.is_head_office ? 'good' : 'info'}>{r.is_head_office ? 'Head Office' : 'Branch'}</Pill>,
                },
                { h: 'Status', f: (r) => <Pill>{r.branch_status}</Pill> },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card
        title="Reporting Lines (Solid Operational & Dotted Functional)"
        actions={
          <select
            aria-label="Filter reporting line type"
            value={edgeFilter}
            onChange={(e) => setEdgeFilter(e.target.value as EdgeFilter)}
          >
            <option value="ALL">All line types</option>
            <option value="SOLID">Solid (Operational)</option>
            <option value="DOTTED">Dotted (Functional)</option>
          </select>
        }
      >
        <Async q={chartQ}>
          {(chart) => {
            const visibleEdges =
              edgeFilter === 'ALL'
                ? [...chart.edges]
                : chart.edges.filter((edge) => edge.line_type === edgeFilter);

            return (
              <>
                <Table<OrgChartNode>
                  rows={[...chart.nodes]}
                  keyOf={(r) => r.employee_id}
                  empty="No active employees in directory scope."
                  cols={[
                    { h: 'Emp #', k: 'employee_number' },
                    { h: 'Name', k: 'display_name' },
                    { h: 'Designation', k: 'designation_title' },
                    { h: 'Branch', k: 'branch_name' },
                  ]}
                />
                {visibleEdges.length > 0 && (
                  <div style={{ marginTop: 16 }}>
                    <Table<OrgChartEdge>
                      rows={visibleEdges}
                      keyOf={(r) => `${r.employee_id}-${r.manager_employee_id}-${r.line_type}`}
                      cols={[
                        { h: 'Employee ID', k: 'employee_id' },
                        { h: 'Manager ID', k: 'manager_employee_id' },
                        {
                          h: 'Line Type',
                          f: (r) => <Pill kind={r.line_type === 'SOLID' ? 'good' : 'warn'}>{r.line_type}</Pill>,
                        },
                        { h: 'Functional Purpose', f: (r) => r.purpose_code ?? 'Operational (Solid)' },
                      ]}
                    />
                  </div>
                )}
              </>
            );
          }}
        </Async>
      </Card>

      <Card title="CRMS District Office Mappings">
        <Async q={districtsQ}>
          {(rows) => (
            <Table<CrmsDistrictOfficeOut>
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

      {modalOpen && (
        <Modal title="Add reporting line" onClose={() => setModalOpen(false)}>
          <form className="grid-form" onSubmit={(e) => void handleCreateLine(e)}>
            <div className="fld full">
              <label htmlFor="org-rl-emp">Employee UUID</label>
              <input id="org-rl-emp" required value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} />
            </div>
            <div className="fld full">
              <label htmlFor="org-rl-mgr">Manager employee UUID</label>
              <input id="org-rl-mgr" required value={managerId} onChange={(e) => setManagerId(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-rl-type">Line type</label>
              <select id="org-rl-type" value={lineType} onChange={(e) => setLineType(e.target.value as LineType)}>
                <option value="SOLID">SOLID</option>
                <option value="DOTTED">DOTTED</option>
              </select>
            </div>
            {lineType === 'DOTTED' && (
              <div className="fld">
                <label htmlFor="org-rl-purpose">Dotted purpose</label>
                <select
                  id="org-rl-purpose"
                  value={purposeCode}
                  onChange={(e) => setPurposeCode(e.target.value as DottedPurposeCode)}
                >
                  <option value="FINANCE_POLICY">Finance Policy</option>
                  <option value="LEGAL_POLICY">Legal Policy</option>
                  <option value="INSPECTION_STANDARDS">Inspection Standards</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>
            )}
            <div className="fld full">
              <label htmlFor="org-rl-date">Effective from</label>
              <input id="org-rl-date" type="date" required value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setModalOpen(false)}>Cancel</button>
              <button type="submit" className="btn primary" disabled={saving}>Save reporting line</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
