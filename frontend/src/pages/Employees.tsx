import { useState } from 'react';
import { PageHead, Tabs } from '../components/ui';
import { ChangeRequestsQueue } from '../features/employees/ChangeRequestsQueue';
import { CreateEmployeeModal } from '../features/employees/CreateEmployeeModal';
import { EmployeeDirectoryTable } from '../features/employees/EmployeeDirectoryTable';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { BranchOut, CompanyOut, DepartmentOut, DesignationOut } from '../services/api/org';

type EmployeesTab = 'directory' | 'changes';

export function Employees() {
  const { t } = useI18n();
  const [tab, setTab] = useState<EmployeesTab>('directory');
  const [createOpen, setCreateOpen] = useState(false);

  const companiesQuery = useGet<CompanyOut[]>('/org/companies');
  const branchesQuery = useGet<BranchOut[]>('/org/branches');
  const deptsQuery = useGet<DepartmentOut[]>('/org/departments');
  const desigsQuery = useGet<DesignationOut[]>('/org/designations');

  const companies = companiesQuery.data ?? [];
  const branches = branchesQuery.data ?? [];
  const departments = deptsQuery.data ?? [];
  const designations = desigsQuery.data ?? [];

  return (
    <>
      <PageHead
        title={t('emp.title', 'Employees')}
        desc={t('emp.desc', 'HR-SCR-04 · Master employee directory, assignments, and profile change approvals.')}
        actions={
          <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}>
            Add employee
          </button>
        }
      />

      <Tabs
        tabs={[
          ['directory', 'Employee Directory'],
          ['changes', 'Change Requests'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'directory' && (
        <EmployeeDirectoryTable branches={branches} designations={designations} />
      )}
      {tab === 'changes' && <ChangeRequestsQueue />}

      {createOpen && (
        <CreateEmployeeModal
          companies={companies}
          branches={branches}
          departments={departments}
          designations={designations}
          onClose={() => setCreateOpen(false)}
        />
      )}
    </>
  );
}
