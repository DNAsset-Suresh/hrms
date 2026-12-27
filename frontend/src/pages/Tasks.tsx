import { Link } from 'react-router-dom';
import { Async, Card, PageHead, Pill, Progress, Table } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { ChecklistOut } from '../services/api/talent';

export function Tasks() {
  const { t } = useI18n();
  const checklistsQ = useGet<ChecklistOut[]>('/onboarding/checklists');

  return (
    <>
      <PageHead
        title={t('tasks.title', 'Tasks & Checklists')}
        desc="Track onboarding, clearance, and policy tasks managed natively in FastAPI HRMS."
        actions={
          <div className="inline">
            <Link className="btn" to="/onboarding">Onboarding Checklists</Link>
            <Link className="btn primary" to="/approvals">Approvals Queue</Link>
          </div>
        }
      />

      <div className="alert info" role="status">
        <b>HRMS Task Workflows:</b> Joiner/leaver action items execute under <b>Onboarding Checklists</b> and
        <b> Offboarding</b>, while decision queues live under <b>Approvals</b>.
      </div>

      <Card title="Active Onboarding & Clearance Checklists">
        <Async q={checklistsQ}>
          {(rows) => (
            <Table<ChecklistOut>
              rows={rows}
              keyOf={(c) => c.checklist_id}
              empty="No open checklists in your scope."
              cols={[
                { h: 'Type', f: (c) => <Pill>{c.checklist_type}</Pill> },
                { h: 'Employee', f: (c) => <span className="mono sm">{c.employee_id}</span> },
                {
                  h: 'Progress',
                  f: (c) => (
                    <Progress
                      done={c.items.filter((i) => i.item_status === 'DONE').length}
                      total={c.items.length}
                      label="Checklist completion"
                    />
                  ),
                },
                {
                  h: 'Actions',
                  f: (c) => (
                    <Link className="btn sm" to={c.checklist_type === 'OFFBOARDING' ? '/offboarding' : `/onboarding/${c.employee_id}`}>
                      Open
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
