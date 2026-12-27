import { useState } from 'react';
import { Async, Card, Pill, Table } from '../../components/ui';
import { useDialog, useGet } from '../../hooks/data';
import type { BranchOut, CompanyOut } from '../../services/api/org';
import { CompanyBranchModals, type BranchDialog } from './CompanyBranchModals';

export function CompanyBranchPanel() {
  // The server returns other companies only to an Overall Admin, with the caller's own first.
  const companiesQuery = useGet<CompanyOut[]>('/org/companies?all_companies=true');
  const [chosenCompanyId, setChosenCompanyId] = useState('');
  const [dialog, openDialog, closeDialog] = useDialog<BranchDialog>();

  const companies = companiesQuery.data ?? [];
  const companyId = chosenCompanyId || companies[0]?.company_id || '';
  const branchesQuery = useGet<BranchOut[]>(
    // With no choice made, the server's default is the caller's own company: the first option.
    chosenCompanyId ? `/org/branches?company_id=${encodeURIComponent(chosenCompanyId)}` : '/org/branches',
  );
  const branches = branchesQuery.data ?? [];

  return (
    <div className="stack">
      <Card
        title="Companies"
        actions={
          <button
            type="button"
            className="btn sm"
            onClick={() => openDialog({ kind: 'company' })}
          >
            Add company
          </button>
        }
      >
        <Async q={companiesQuery}>
          {(rows) => (
            <Table<CompanyOut>
              rows={rows}
              keyOf={(r) => r.company_id}
              empty="No companies configured."
              cols={[
                { h: 'Code', k: 'company_code' },
                { h: 'Legal Name', k: 'legal_name' },
                { h: 'Currency', k: 'payroll_currency' },
                {
                  h: 'Head Office',
                  f: (r) => {
                    if (r.company_id !== companyId) return '—';
                    const ho = branches.find((b) => b.company_id === r.company_id && b.is_head_office);
                    return ho ? (
                      <Pill kind="good">{ho.branch_code}</Pill>
                    ) : (
                      <Pill kind="warn">Missing</Pill>
                    );
                  },
                },
                {
                  h: 'Status',
                  f: (r) => <Pill kind={r.company_status === 'ACTIVE' ? 'good' : 'warn'}>{r.company_status}</Pill>,
                },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card
        title="Head Office & Branches"
        actions={
          <button
            type="button"
            className="btn sm primary"
            onClick={() => openDialog({ kind: 'openBranch' })}
          >
            Open branch
          </button>
        }
      >
        {companies.length > 1 && (
          <div className="fld">
            <label htmlFor="org-branch-company">Show branches of</label>
            <select id="org-branch-company" value={companyId} onChange={(e) => setChosenCompanyId(e.target.value)}>
              {companies.map((comp) => (
                <option key={comp.company_id} value={comp.company_id}>
                  {comp.legal_name} ({comp.company_code})
                </option>
              ))}
            </select>
          </div>
        )}
        <Async q={branchesQuery}>
          {(rows) => (
            <Table<BranchOut>
              rows={rows}
              keyOf={(r) => r.branch_id}
              empty="No branches configured."
              cols={[
                { h: 'Code', k: 'branch_code' },
                { h: 'Name', k: 'branch_name' },
                {
                  h: 'Shared Office ID',
                  f: (r) => (
                    <span className="mono sm" title={r.office_id}>
                      {r.office_id.slice(0, 8)}...
                    </span>
                  ),
                },
                { h: 'Pattern', k: 'reporting_pattern' },
                { h: 'HO', f: (r) => (r.is_head_office ? <Pill kind="good">Head Office</Pill> : 'Branch') },
                {
                  h: 'Status',
                  f: (r) => (
                    <Pill kind={r.branch_status === 'ACTIVE' ? 'good' : 'warn'}>{r.branch_status}</Pill>
                  ),
                },
                {
                  h: 'Actions',
                  f: (r) =>
                    !r.is_head_office && r.branch_status !== 'CLOSED' ? (
                      <button
                        type="button"
                        className="btn sm ghost"
                        onClick={() => openDialog({ kind: 'closeBranch', branch: r })}
                      >
                        Close
                      </button>
                    ) : null,
                },
              ]}
            />
          )}
        </Async>
      </Card>

      <CompanyBranchModals
        dialog={dialog}
        companies={companies}
        branches={branches}
        companyId={companyId}
        onCompanyChange={setChosenCompanyId}
        onClose={closeDialog}
      />
    </div>
  );
}
