import { Link } from 'react-router-dom';
import { Async, Card, PageHead, Pill, Progress, Table } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { ChecklistOut } from '../services/api/talent';

export function Assets() {
  const { t } = useI18n();
  const checklistsQ = useGet<ChecklistOut[]>('/onboarding/checklists');

  return (
    <>
      <PageHead
        title={t('assets.title', 'Assets & Exit Clearance')}
        desc="Hardware provisioning and asset return clearances tracked through HRMS Onboarding & Offboarding."
        actions={
          <div className="inline">
            <Link className="btn" to="/onboarding">Onboarding</Link>
            <Link className="btn primary" to="/offboarding">Offboarding & Clearance</Link>
          </div>
        }
      />

      <div className="alert info" role="status">
        <b>Asset Handover Boundary:</b> Fixed asset ledgers live in BTP Finance / IT Asset Management. HRMS enforces
        joiner provisioning and leaver asset-return clearance gates inside <b>Onboarding</b> and <b>Offboarding</b>.
      </div>

      <Card title="Active Provisioning & Clearance Checklists">
        <Async q={checklistsQ}>
          {(rows) => (
            <Table<ChecklistOut>
              rows={rows}
              keyOf={(c) => c.checklist_id}
              empty="No active asset or clearance checklists."
              cols={[
                { h: 'Stage', f: (c) => <Pill>{c.checklist_type}</Pill> },
                { h: 'Employee', f: (c) => <span className="mono sm">{c.employee_id}</span> },
                {
                  h: 'Clearance',
                  f: (c) => (
                    <Progress
                      done={c.items.filter((i) => i.item_status === 'DONE').length}
                      total={c.items.length}
                      label="Clearance progress"
                    />
                  ),
                },
                {
                  h: 'Actions',
                  f: (c) => (
                    <Link className="btn sm" to={c.checklist_type === 'OFFBOARDING' ? '/offboarding' : '/onboarding'}>
                      Review
                    </Link>
                  ),
                },
              ]}
            />
          )}
        </Async>
      </Card>
    </>
  );
}
