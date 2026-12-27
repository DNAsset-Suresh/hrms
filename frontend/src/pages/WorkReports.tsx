import { Link } from 'react-router-dom';
import { Async, Card, PageHead, Pill, Table } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { ReviewOut } from '../services/api/insights';

export function WorkReports() {
  const { t } = useI18n();
  const reviewsQ = useGet<ReviewOut[]>('/performance/reviews');

  return (
    <>
      <PageHead
        title={t('workReports.title', 'Work Progress')}
        desc="Operational work progress, KPI results, and review updates routed via FastAPI Team Reports & Performance."
        actions={
          <div className="inline">
            <Link className="btn" to="/team-reports">Team Reports</Link>
            <Link className="btn primary" to="/performance">Performance & KPIs</Link>
          </div>
        }
      />

      <div className="alert info" role="status">
        <b>Unified FastAPI Reporting:</b> Daily attendance, team schedules, and appraisal narratives are tracked in
        <b> Team Reports</b> and <b>Performance</b> without separate legacy trackers.
      </div>

      <Card title="Recent Performance & Cycle Progress">
        <Async q={reviewsQ}>
          {(rows) => (
            <Table<ReviewOut>
              rows={rows}
              keyOf={(r) => r.review_id}
              empty="No review updates recorded in your current scope."
              cols={[
                { h: 'Cycle', k: 'review_cycle_code' },
                { h: 'Type', f: (r) => <span className="tag">{r.reviewer_type}</span> },
                { h: 'Status', f: (r) => <Pill>{r.review_status}</Pill> },
                { h: 'Comments', f: (r) => r.comments ?? <span className="muted">—</span> },
              ]}
            />
          )}
        </Async>
      </Card>
    </>
  );
}
