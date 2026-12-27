import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Async, Card, KV, PageHead, Pill, Tabs } from '../components/ui';
import { EmployeeAssignmentsPanel } from '../features/employees/EmployeeAssignmentsPanel';
import { EmployeeDirectoryTable } from '../features/employees/EmployeeDirectoryTable';
import { EmployeeDocumentsPanel } from '../features/employees/EmployeeDocumentsPanel';
import { StatutoryAndBankPanel } from '../features/employees/StatutoryAndBankPanel';
import { useMe } from '../hooks/auth';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { EmployeeOut } from '../services/api/employees';
import type { BranchOut, DesignationOut } from '../services/api/org';
import { fdate } from '../services/format';

type ProfileTab = 'overview' | 'statutory' | 'documents';

export function EmployeeProfiles() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const { t } = useI18n();
  const [tab, setTab] = useState<ProfileTab>('overview');

  const branchesQuery = useGet<BranchOut[]>('/org/branches');
  const desigsQuery = useGet<DesignationOut[]>('/org/designations');
  const employeeQuery = useGet<EmployeeOut>(id ? `/employees/${id}` : null);

  const branches = branchesQuery.data ?? [];
  const designations = desigsQuery.data ?? [];

  if (!id) {
    if (me.user.role === 'employee') {
      if (me.employee?.id) {
        return <Navigate to={`/employees/profiles/${me.employee.id}`} replace />;
      }
      return (
        <>
          <PageHead title={t('prof.singleTitle', 'Employee Profile')} />
          <div className="alert info">
            <b>No employee record linked</b>
            <span>Contact HR Admin to link your user identity to an employee profile.</span>
          </div>
        </>
      );
    }

    return (
      <>
        <PageHead
          title={t('prof.title', 'Employee Profiles')}
          desc={t('prof.desc', 'HR-SCR-04 · Select an employee to inspect assignments, statutory IDs, and documents.')}
        />
        <EmployeeDirectoryTable branches={branches} designations={designations} />
      </>
    );
  }

  const branchName = (branchId: string | null) =>
    branchId ? (branches.find((b) => b.branch_id === branchId)?.branch_name ?? branchId) : '—';
  const desigTitle = (desigId: string | null) =>
    desigId ? (designations.find((d) => d.designation_id === desigId)?.title ?? desigId) : '—';

  return (
    <>
      <PageHead
        title={t('prof.singleTitle', 'Employee Profile')}
        desc={t('prof.singleDesc', 'HR-SCR-04 · Assignments, masked statutory identifiers, and sensitivity-classified documents.')}
        actions={
          <Link className="btn" to="/employees">
            Back to directory
          </Link>
        }
      />

      <Async q={employeeQuery}>
        {(emp) => (
          <>
            <Tabs
              tabs={[
                ['overview', 'Overview & Assignments'],
                ['statutory', 'Statutory & Bank'],
                ['documents', 'Documents'],
              ]}
              value={tab}
              onChange={setTab}
            />

            {tab === 'overview' && (
              <div className="stack">
                <Card title="Employee Identity">
                  <KV
                    rows={[
                      ['Employee ID', <span className="mono" key="empno">{emp.employee_number}</span>],
                      ['Full name', `${emp.first_name} ${emp.last_name ?? ''}`.trim()],
                      ['Work email', emp.work_email ?? '—'],
                      ['Branch', branchName(emp.branch_id)],
                      ['Designation', desigTitle(emp.designation_id)],
                      ['Employment type', emp.employment_type],
                      ['Joining date', fdate(emp.joining_date)],
                      ['Probation end', emp.probation_end_date ? fdate(emp.probation_end_date) : '—'],
                      ['Confirmation date', emp.confirmation_date ? fdate(emp.confirmation_date) : '—'],
                      ['Status', <Pill key="status">{emp.employee_status}</Pill>],
                      ['Sensitivity class', <Pill key="sens" kind="warn">{emp.sensitivity_class}</Pill>],
                    ]}
                  />
                </Card>

                <EmployeeAssignmentsPanel
                  employeeId={emp.employee_id}
                  branches={branches}
                  designations={designations}
                />
              </div>
            )}

            {tab === 'statutory' && <StatutoryAndBankPanel employeeId={emp.employee_id} />}
            {tab === 'documents' && <EmployeeDocumentsPanel employeeId={emp.employee_id} />}
          </>
        )}
      </Async>
    </>
  );
}
