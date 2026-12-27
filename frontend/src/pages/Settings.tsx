import { useState } from 'react';
import { PageHead, Tabs } from '../components/ui';
import { BoardGovernancePanel } from '../features/org/BoardGovernancePanel';
import { CompanyBranchPanel } from '../features/org/CompanyBranchPanel';
import { DepartmentTeamPanel } from '../features/org/DepartmentTeamPanel';
import { DesignationPositionPanel } from '../features/org/DesignationPositionPanel';
import { useOptionalMe } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';

type OrgSettingsTab = 'org' | 'depts' | 'roles' | 'board';

export function Settings() {
  const { t } = useI18n();
  const me = useOptionalMe();
  const permissions = me?.user.permissions;
  // HR Admin opens this page only for departments, teams and job titles (ADR-0026, ADR-0027).
  const limited = Boolean(
    permissions?.includes('org.department.manage') &&
      !permissions.includes('org.configure') &&
      !permissions.includes('user.administer'),
  );
  const [chosenTab, setTab] = useState<OrgSettingsTab>('org');
  const tab: OrgSettingsTab = limited && chosenTab !== 'roles' ? 'depts' : chosenTab;

  return (
    <>
      <PageHead
        title={t('set.title', 'Settings')}
        desc={t('set.desc', 'HR-SCR-01 & HR-SCR-02 · Configure legal companies, Head Office/branches, departments, positions, and Board composition.')}
      />
      <Tabs
        tabs={
          limited
            ? [
                ['depts', 'Departments & Teams'],
                ['roles', 'Designations & Positions'],
              ]
            : [
                ['org', 'Organisation & Branches'],
                ['depts', 'Departments & Teams'],
                ['roles', 'Designations & Positions'],
                ['board', 'Board Governance'],
              ]
        }
        value={tab}
        onChange={setTab}
      />
      {tab === 'org' && <CompanyBranchPanel />}
      {tab === 'depts' && <DepartmentTeamPanel />}
      {tab === 'roles' && <DesignationPositionPanel />}
      {tab === 'board' && <BoardGovernancePanel />}
    </>
  );
}
