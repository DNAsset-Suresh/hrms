import { useState } from 'react';
import { PageHead, Tabs } from '../components/ui';
import { CandidatesAndPipelinePanel } from '../features/recruitment/CandidatesAndPipelinePanel';
import { InterviewsTab } from '../features/recruitment/InterviewsTab';
import { OffersPanel } from '../features/recruitment/OffersPanel';
import { RequisitionsPanel } from '../features/recruitment/RequisitionsPanel';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { EmployeeOptionOut } from '../services/api/employees';
import type { BranchOut, DepartmentOut, DesignationOut, PositionOut } from '../services/api/org';
import type { ApplicationOut, CandidateOut, RequisitionOut } from '../services/api/talent';

type RecruitmentTab = 'requisitions' | 'candidates' | 'interviews' | 'offers';

export function Recruitment() {
  const { t } = useI18n();
  const [tab, setTab] = useState<RecruitmentTab>('requisitions');

  const branchesQ = useGet<BranchOut[]>('/org/branches');
  const departmentsQ = useGet<DepartmentOut[]>('/org/departments');
  const designationsQ = useGet<DesignationOut[]>('/org/designations');
  const positionsQ = useGet<PositionOut[]>('/org/positions');
  const employeesQ = useGet<EmployeeOptionOut[]>('/employees?view=options');
  const requisitionsQ = useGet<RequisitionOut[]>('/talent/requisitions');
  const candidatesQ = useGet<CandidateOut[]>('/talent/candidates');
  const applicationsQ = useGet<ApplicationOut[]>('/talent/applications');

  return (
    <>
      <PageHead
        title={t('rec.title', 'Recruitment')}
        desc={t('rec.desc', 'HR-SCR-06 · Requisitions, candidates, structured interviews, and pre-joining offers.')}
      />

      <Tabs<RecruitmentTab>
        tabs={[
          ['requisitions', 'Requisitions'],
          ['candidates', 'Candidates & Pipeline'],
          ['interviews', 'Interviews'],
          ['offers', 'Offers & Acceptance'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'requisitions' && (
        <RequisitionsPanel
          branches={branchesQ.data ?? []}
          departments={departmentsQ.data ?? []}
          designations={designationsQ.data ?? []}
          positions={positionsQ.data ?? []}
          employees={employeesQ.data ?? []}
        />
      )}
      {tab === 'candidates' && (
        <CandidatesAndPipelinePanel requisitions={requisitionsQ.data ?? []} />
      )}
      {tab === 'interviews' && (
        <InterviewsTab
          applications={applicationsQ.data ?? []}
          candidates={candidatesQ.data ?? []}
        />
      )}
      {tab === 'offers' && (
        <OffersPanel
          applications={applicationsQ.data ?? []}
          candidates={candidatesQ.data ?? []}
          designations={designationsQ.data ?? []}
        />
      )}
    </>
  );
}
