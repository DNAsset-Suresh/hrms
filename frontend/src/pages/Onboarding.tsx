import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PageHead, Tabs } from '../components/ui';
import { ChecklistTemplatesPanel } from '../features/onboarding/ChecklistTemplatesPanel';
import { JoinerChecklistsPanel } from '../features/onboarding/JoinerChecklistsPanel';
import { ProbationDecisionsPanel } from '../features/onboarding/ProbationDecisionsPanel';
import { useMe } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';

type OnboardingTab = 'checklists' | 'probation' | 'templates';

export function Onboarding() {
  const { employeeId } = useParams<{ employeeId: string }>();
  const me = useMe();
  const { t } = useI18n();
  const [tab, setTab] = useState<OnboardingTab>('checklists');

  const canManage =
    me.user.role === 'hr' ||
    me.user.permissions.some((perm) => perm === 'onboarding.manage' || perm === 'employee.lifecycle.manage');

  if (!canManage) {
    return (
      <>
        <PageHead
          title={t('ob.selfTitle', 'Joining Checklist')}
          desc={t('ob.selfDesc', 'HR-SCR-07 · Complete your onboarding tasks and upload supporting evidence.')}
        />
        <JoinerChecklistsPanel selectedEmployeeId={employeeId ?? me.employee?.id} canManage={false} />
      </>
    );
  }

  return (
    <>
      <PageHead
        title={t('ob.title', 'Onboarding & Probation')}
        desc={t('ob.desc', 'HR-SCR-07 · Joiner checklists, evidence verification, Shared Core activation, and probation reviews.')}
        actions={
          employeeId ? (
            <Link className="btn" to="/onboarding">
              All joiner checklists
            </Link>
          ) : undefined
        }
      />

      <Tabs<OnboardingTab>
        tabs={[
          ['checklists', 'Joiner Checklists'],
          ['probation', 'Probation Review'],
          ['templates', 'Checklist Templates'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'checklists' && <JoinerChecklistsPanel selectedEmployeeId={employeeId} canManage />}
      {tab === 'probation' && <ProbationDecisionsPanel />}
      {tab === 'templates' && <ChecklistTemplatesPanel />}
    </>
  );
}
