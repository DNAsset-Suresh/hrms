import { PageHead } from '../components/ui';
import { AssignedInterviewsPanel } from '../features/recruitment/AssignedInterviewsPanel';
import { useI18n } from '../hooks/i18n';

export function Interviews() {
  const { t } = useI18n();
  return (
    <>
      <PageHead
        title={t('int.title', 'Interviews')}
        desc={t('int.desc', 'HR-SCR-06 · Assigned technical and HR interview rounds.')}
      />
      <AssignedInterviewsPanel />
    </>
  );
}
