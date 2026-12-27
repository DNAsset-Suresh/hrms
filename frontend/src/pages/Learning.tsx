import { Link } from 'react-router-dom';
import { Async, Card, PageHead, Pill, Table } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { SopPublicationOut } from '../services/api/insights';

export function Learning() {
  const { t } = useI18n();
  const sopsQ = useGet<SopPublicationOut[]>('/performance/sops/pending');

  return (
    <>
      <PageHead
        title={t('learning.title', 'Learning & Mandatory SOPs')}
        desc="Mandatory compliance SOPs and policy acknowledgements managed natively in FastAPI HRMS."
        actions={
          <Link className="btn primary" to="/performance">
            Open KPIs & SOPs
          </Link>
        }
      />

      <Card title="Pending Mandatory SOP Acknowledgements">
        <Async q={sopsQ}>
          {(rows) => (
            <Table<SopPublicationOut>
              rows={rows}
              keyOf={(s) => s.sop_publication_id}
              empty="All mandatory SOPs acknowledged."
              cols={[
                { h: 'SOP Title', f: (s) => <b>{s.title}</b> },
                { h: 'Due Date', f: (s) => s.acknowledge_by ?? <span className="muted">—</span> },
                { h: 'Status', f: () => <Pill kind="warn">Pending</Pill> },
                {
                  h: 'Actions',
                  f: () => (
                    <Link className="btn sm primary" to="/performance">
                      Acknowledge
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
