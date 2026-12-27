import { useState } from 'react';
import { PageHead, Tabs } from '../components/ui';
import { GoalsAndReviewsPanel } from '../features/performance/GoalsAndReviewsPanel';
import { KpiAndSopPanel } from '../features/performance/KpiAndSopPanel';
import { useMe } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';

type PerformanceTab = 'goals' | 'kpis';

export function Performance() {
  const me = useMe();
  const { t } = useI18n();
  const [tab, setTab] = useState<PerformanceTab>('goals');

  const canManage = me.user.permissions.some(
    (p) =>
      p === 'performance.manage' ||
      p === 'kpi.manage' ||
      p === 'review.manage' ||
      p === 'employee.lifecycle.manage' ||
      p === 'operational.kpi.manage' ||
      p === 'sop.publish',
  );
  const canReview =
    canManage ||
    me.user.role === 'manager' ||
    me.user.permissions.includes('performance.review');

  return (
    <>
      <PageHead
        title={t('perf.title', 'Performance')}
        desc={t(
          'perf.desc',
          'HR-SCR-13 · KPI targets, mandatory SOP acknowledgements, 100%-weighted goals, and dual-reporting reviews.',
        )}
      />

      <Tabs<PerformanceTab>
        tabs={[
          ['goals', 'Goals & Reviews'],
          ['kpis', 'KPIs & SOPs'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'goals' && (
        <GoalsAndReviewsPanel
          canReview={canReview}
          canCalibrate={canManage}
          meEmployeeId={me.employee?.id ?? null}
        />
      )}

      {tab === 'kpis' && <KpiAndSopPanel canManage={canManage} />}
    </>
  );
}
