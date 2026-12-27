import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  closeBranch,
  createBranch,
  createCompany,
  type BranchOut,
  type CompanyOut,
  type ReportingPattern,
} from '../../services/api/org';

type BranchDialog =
  | { readonly kind: 'company' }
  | { readonly kind: 'openBranch' }
  | { readonly kind: 'closeBranch'; readonly branch: BranchOut };

export function CompanyBranchPanel() {
  const companiesQuery = useGet<CompanyOut[]>('/org/companies');
  const branchesQuery = useGet<BranchOut[]>('/org/branches');
  const runAction = useAction();
  const [dialog, openDialog, closeDialog] = useDialog<BranchDialog>();

  const [orgUuid, setOrgUuid] = useState('');
  const [companyCode, setCompanyCode] = useState('');
  const [legalName, setLegalName] = useState('');
  const [currency, setCurrency] = useState('INR');

  const [companyId, setCompanyId] = useState('');
  const [officeUuid, setOfficeUuid] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [pattern, setPattern] = useState<ReportingPattern>('SMALL_BRANCH');
  const [isHeadOffice, setIsHeadOffice] = useState(false);

  const [closedOn, setClosedOn] = useState('2026-12-31');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const resolvedCompanyId = companyId || companiesQuery.data?.[0]?.company_id || '';

  const handleCreateCompany = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createCompany({
            organisation_id: orgUuid.trim(),
            company_code: companyCode.trim(),
            legal_name: legalName.trim(),
            payroll_currency: currency.trim().toUpperCase(),
          }),
        'Company created',
      );
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not create company.');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenBranch = async (e: FormEvent) => {
    e.preventDefault();
    if (!resolvedCompanyId) {
      setErrorMessage('Create or select a company first.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createBranch({
            company_id: resolvedCompanyId,
            office_id: officeUuid.trim(),
            branch_code: branchCode.trim(),
            branch_name: branchName.trim(),
            reporting_pattern: pattern,
            is_head_office: isHeadOffice,
          }),
        'Branch opened',
      );
      setOfficeUuid('');
      setBranchCode('');
      setBranchName('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not open branch.');
    } finally {
      setBusy(false);
    }
  };

  const handleCloseBranch = async (e: FormEvent, target: BranchOut) => {
    e.preventDefault();
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(() => closeBranch(target.branch_id, { closed_on: closedOn }), 'Branch closed');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not close branch.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <Card
        title="Companies"
        actions={
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setErrorMessage('');
              openDialog({ kind: 'company' });
            }}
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
                { h: 'Status', f: (r) => <Pill>{r.company_status}</Pill> },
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
            onClick={() => {
              setErrorMessage('');
              openDialog({ kind: 'openBranch' });
            }}
          >
            Open branch
          </button>
        }
      >
        <Async q={branchesQuery}>
          {(rows) => (
            <Table<BranchOut>
              rows={rows}
              keyOf={(r) => r.branch_id}
              empty="No branches configured."
              cols={[
                { h: 'Code', k: 'branch_code' },
                { h: 'Name', k: 'branch_name' },
                { h: 'Pattern', k: 'reporting_pattern' },
                { h: 'HO', f: (r) => (r.is_head_office ? <Pill kind="good">Head Office</Pill> : 'Branch') },
                { h: 'Status', f: (r) => <Pill>{r.branch_status}</Pill> },
                {
                  h: 'Actions',
                  f: (r) =>
                    r.branch_status === 'ACTIVE' ? (
                      <button
                        type="button"
                        className="btn sm ghost"
                        onClick={() => {
                          setErrorMessage('');
                          openDialog({ kind: 'closeBranch', branch: r });
                        }}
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

      {dialog?.kind === 'company' && (
        <Modal title="Add company" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleCreateCompany(e)}>
            <div className="fld full">
              <label htmlFor="org-comp-uuid">Organisation UUID</label>
              <input id="org-comp-uuid" required value={orgUuid} onChange={(e) => setOrgUuid(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-comp-code">Company code</label>
              <input id="org-comp-code" required value={companyCode} onChange={(e) => setCompanyCode(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-comp-curr">Payroll currency</label>
              <input id="org-comp-curr" required maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value)} />
            </div>
            <div className="fld full">
              <label htmlFor="org-comp-name">Legal name</label>
              <input id="org-comp-name" required value={legalName} onChange={(e) => setLegalName(e.target.value)} />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Create company</button>
            </div>
          </form>
        </Modal>
      )}

      {dialog?.kind === 'openBranch' && (
        <Modal title="Open branch or Head Office" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleOpenBranch(e)}>
            <div className="fld full">
              <label htmlFor="org-br-company">Company</label>
              <select
                id="org-br-company"
                value={resolvedCompanyId}
                onChange={(e) => setCompanyId(e.target.value)}
              >
                {(companiesQuery.data ?? []).map((comp) => (
                  <option key={comp.company_id} value={comp.company_id}>
                    {comp.legal_name} ({comp.company_code})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="org-br-office">Shared office UUID</label>
              <input id="org-br-office" required value={officeUuid} onChange={(e) => setOfficeUuid(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-br-code">Branch code</label>
              <input id="org-br-code" required value={branchCode} onChange={(e) => setBranchCode(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-br-name">Branch name</label>
              <input id="org-br-name" required value={branchName} onChange={(e) => setBranchName(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-br-pattern">Reporting pattern</label>
              <select
                id="org-br-pattern"
                value={pattern}
                onChange={(e) => setPattern(e.target.value as ReportingPattern)}
              >
                <option value="SMALL_BRANCH">Small Branch</option>
                <option value="LARGE_BRANCH">Large Branch</option>
                <option value="HEAD_OFFICE">Head Office</option>
              </select>
            </div>
            <div className="fld">
              <label className="chk" htmlFor="org-br-ho">
                <input
                  id="org-br-ho"
                  type="checkbox"
                  checked={isHeadOffice}
                  onChange={(e) => setIsHeadOffice(e.target.checked)}
                />
                <span>Mark as Head Office</span>
              </label>
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Create branch</button>
            </div>
          </form>
        </Modal>
      )}

      {dialog?.kind === 'closeBranch' && (
        <Modal title={`Close ${dialog.branch.branch_name}`} onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleCloseBranch(e, dialog.branch)}>
            <div className="fld full">
              <label htmlFor="org-br-closed-on">Effective closure date</label>
              <input id="org-br-closed-on" type="date" required value={closedOn} onChange={(e) => setClosedOn(e.target.value)} />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn danger" disabled={busy}>Close branch</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
