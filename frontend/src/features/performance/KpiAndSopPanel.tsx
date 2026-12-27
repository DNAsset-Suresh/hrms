import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Pill, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  acknowledgeSop,
  type KpiOut,
  type KpiResultOut,
  type SopPublicationOut,
} from '../../services/api/insights';
import type { BranchOut, DepartmentOut } from '../../services/api/org';
import { CreateKpiModal, PublishSopModal, RecordKpiResultModal } from './KpiAndSopModals';

interface KpiAndSopPanelProps {
  readonly canManage: boolean;
}

export function KpiAndSopPanel({ canManage }: KpiAndSopPanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const sopsQ = useGet<SopPublicationOut[]>('/performance/sops/pending');
  const kpisQ = useGet<KpiOut[]>('/performance/kpis');
  const branchesQ = useGet<BranchOut[]>('/org/branches');
  const departmentsQ = useGet<DepartmentOut[]>('/org/departments');

  const [actionError, setActionError] = useState('');
  const [recentResults, setRecentResults] = useState<readonly KpiResultOut[]>([]);
  const [kpiOpen, setKpiOpen] = useState(false);
  const [resultTarget, setResultTarget] = useState<KpiOut | null>(null);
  const [sopOpen, setSopOpen] = useState(false);

  const branches = branchesQ.data ?? [];
  const departments = departmentsQ.data ?? [];

  const handleAcknowledge = async (sopId: string) => {
    setActionError('');
    try {
      await acknowledgeSop(sopId);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('SOP acknowledged');
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Failed to acknowledge SOP.');
    }
  };

  return (
    <>
      {actionError && (
        <div className="alert bad" role="alert">
          <b>Action blocked</b>
          <span>{actionError}</span>
        </div>
      )}

      <Card
        title="Pending SOP Acknowledgements"
        actions={
          canManage ? (
            <button type="button" className="btn" onClick={() => setSopOpen(true)}>
              Publish SOP
            </button>
          ) : undefined
        }
      >
        <Async q={sopsQ}>
          {(rows) => (
            <Table
              rows={rows}
              keyOf={(r) => r.sop_publication_id}
              empty="No pending SOP acknowledgements."
              cols={[
                { h: 'SOP Title', f: (r) => <b>{r.title}</b> },
                { h: 'Acknowledge by', f: (r) => r.acknowledge_by ?? <span className="muted">—</span> },
                {
                  h: 'Actions',
                  f: (r) => (
                    <button
                      type="button"
                      className="btn sm primary"
                      onClick={() => void handleAcknowledge(r.sop_publication_id)}
                    >
                      Acknowledge
                    </button>
                  ),
                },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card
        title="KPI Catalogue & Targets"
        actions={
          canManage ? (
            <button type="button" className="btn primary" onClick={() => setKpiOpen(true)}>
              New KPI
            </button>
          ) : undefined
        }
      >
        <Async q={kpisQ}>
          {(rows) => (
            <Table
              rows={rows}
              keyOf={(r) => r.kpi_id}
              empty="No KPIs configured yet."
              cols={[
                { h: 'Code', k: 'kpi_code' },
                { h: 'KPI Name', k: 'kpi_name' },
                { h: 'Unit', f: (r) => <Pill>{r.unit}</Pill> },
                { h: 'Target', k: 'target_value', num: true },
                { h: 'Valid from', k: 'valid_from' },
                {
                  h: 'Actions',
                  f: (r) => (
                    <button type="button" className="btn sm" onClick={() => setResultTarget(r)}>
                      Record result
                    </button>
                  ),
                },
              ]}
            />
          )}
        </Async>

        {recentResults.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <Table
              rows={[...recentResults]}
              keyOf={(r, idx) => `${r.kpi_result_id}-${idx}`}
              cols={[
                { h: 'Period', f: (r) => `${r.period_start} -> ${r.period_end}` },
                { h: 'Actual value', k: 'actual_value', num: true },
                { h: 'Source', f: (r) => <Pill>{r.source}</Pill> },
              ]}
            />
          </div>
        )}
      </Card>

      {kpiOpen && (
        <CreateKpiModal
          branches={branches}
          departments={departments}
          onClose={() => setKpiOpen(false)}
        />
      )}

      {resultTarget && (
        <RecordKpiResultModal
          kpi={resultTarget}
          onRecorded={(saved) => setRecentResults((prev) => [saved, ...prev])}
          onClose={() => setResultTarget(null)}
        />
      )}

      {sopOpen && <PublishSopModal branches={branches} onClose={() => setSopOpen(false)} />}
    </>
  );
}
