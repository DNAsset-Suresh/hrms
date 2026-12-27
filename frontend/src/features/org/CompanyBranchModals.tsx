import { useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { useAction } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  closeBranch,
  createBranch,
  createCompany,
  type BranchOut,
  type CompanyOut,
  type ReportingPattern,
} from '../../services/api/org';
import {
  listSharedOffices,
  requestSharedOffice,
  type SharedOfficeOut,
} from '../../services/api/orgStructure';

export type BranchDialog =
  | { readonly kind: 'company' }
  | { readonly kind: 'openBranch' }
  | { readonly kind: 'closeBranch'; readonly branch: BranchOut };

interface CompanyBranchModalsProps {
  readonly dialog: BranchDialog | null;
  readonly companies: readonly CompanyOut[];
  readonly branches: readonly BranchOut[];
  readonly companyId: string;
  readonly onCompanyChange: (companyId: string) => void;
  readonly onClose: () => void;
}

export function CompanyBranchModals(props: CompanyBranchModalsProps) {
  const { dialog, companies, branches, companyId, onCompanyChange, onClose } = props;
  const runAction = useAction();
  const [orgUuid, setOrgUuid] = useState('');
  const [companyCode, setCompanyCode] = useState('');
  const [legalName, setLegalName] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [withInitialHo, setWithInitialHo] = useState(false);
  const [hoOfficeUuid, setHoOfficeUuid] = useState('');
  const [hoBranchCode, setHoBranchCode] = useState('');
  const [hoBranchName, setHoBranchName] = useState('');

  const [officeUuid, setOfficeUuid] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [pattern, setPattern] = useState<ReportingPattern>('SMALL_BRANCH');
  const [isHeadOffice, setIsHeadOffice] = useState(false);
  const [sharedOffices, setSharedOffices] = useState<SharedOfficeOut[]>([]);
  const [officesLoaded, setOfficesLoaded] = useState(false);

  const [closedOn, setClosedOn] = useState('2026-12-31');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  // Offices and the Head Office tick belong to one company: clear them when it changes.
  const [formCompanyId, setFormCompanyId] = useState(companyId);
  if (formCompanyId !== companyId) {
    setFormCompanyId(companyId);
    setOfficeUuid('');
    setSharedOffices([]);
    setOfficesLoaded(false);
    setIsHeadOffice(false);
  }

  const resolvedCompany = companies.find((c) => c.company_id === companyId);
  const selectedCompanyHasHo = branches.some(
    (b) => b.company_id === companyId && b.is_head_office,
  );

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
            head_office: withInitialHo
              ? {
                  office_id: hoOfficeUuid.trim(),
                  branch_code: hoBranchCode.trim(),
                  branch_name: hoBranchName.trim(),
                }
              : null,
          }),
        'Company created',
      );
      setWithInitialHo(false);
      setHoOfficeUuid('');
      setHoBranchCode('');
      setHoBranchName('');
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not create company.');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadSharedOffices = async () => {
    setErrorMessage('');
    try {
      const list = await listSharedOffices(true, companyId);
      setSharedOffices(list);
      setOfficesLoaded(true);
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not load shared offices.');
    }
  };

  const handleRequestSharedOffice = async () => {
    if (!resolvedCompany || !branchCode.trim() || !branchName.trim()) {
      setErrorMessage('Select a company and enter branch code and name to request a shared office.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      const created = await requestSharedOffice({
        organisation_id: resolvedCompany.organisation_id,
        office_code: branchCode.trim(),
        office_name: branchName.trim(),
      });
      setSharedOffices((prev) => [...prev, created]);
      setOfficesLoaded(true);
      setOfficeUuid(created.office_id);
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not request shared office.');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenBranch = async (e: FormEvent) => {
    e.preventDefault();
    if (!companyId) {
      setErrorMessage('Create or select a company first.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createBranch({
            company_id: companyId,
            office_id: officeUuid.trim(),
            branch_code: branchCode.trim(),
            branch_name: branchName.trim(),
            reporting_pattern: isHeadOffice ? 'HEAD_OFFICE' : pattern,
            is_head_office: isHeadOffice,
          }),
        'Branch opened',
      );
      setOfficeUuid('');
      setBranchCode('');
      setBranchName('');
      setIsHeadOffice(false);
      onClose();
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
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not close branch.');
    } finally {
      setBusy(false);
    }
  };

  if (dialog?.kind === 'company') {
    return (
      <Modal title="Add company" onClose={onClose}>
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
          <div className="fld full">
            <label className="chk" htmlFor="org-comp-with-ho">
              <input
                id="org-comp-with-ho"
                type="checkbox"
                checked={withInitialHo}
                onChange={(e) => setWithInitialHo(e.target.checked)}
              />
              <span>Create Head Office atomically with company</span>
            </label>
          </div>
          {withInitialHo && (
            <>
              <div className="fld full">
                <label htmlFor="org-comp-ho-office">Head Office Shared office UUID</label>
                <input id="org-comp-ho-office" required value={hoOfficeUuid} onChange={(e) => setHoOfficeUuid(e.target.value)} />
              </div>
              <div className="fld">
                <label htmlFor="org-comp-ho-code">Head Office code</label>
                <input id="org-comp-ho-code" required value={hoBranchCode} onChange={(e) => setHoBranchCode(e.target.value)} />
              </div>
              <div className="fld">
                <label htmlFor="org-comp-ho-name">Head Office name</label>
                <input id="org-comp-ho-name" required value={hoBranchName} onChange={(e) => setHoBranchName(e.target.value)} />
              </div>
            </>
          )}
          {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
          <div className="dlg-actions full">
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn primary" disabled={busy}>Create company</button>
          </div>
        </form>
      </Modal>
    );
  }

  if (dialog?.kind === 'openBranch') {
    return (
      <Modal title="Open branch or Head Office" onClose={onClose}>
        <form className="grid-form" onSubmit={(e) => void handleOpenBranch(e)}>
          <div className="fld full">
            <label htmlFor="org-br-company">Company</label>
            <select
              id="org-br-company"
              value={companyId}
              onChange={(e) => {
                onCompanyChange(e.target.value);
              }}
            >
              {companies.map((comp) => (
                <option key={comp.company_id} value={comp.company_id}>
                  {comp.legal_name} ({comp.company_code})
                </option>
              ))}
            </select>
          </div>
          {officesLoaded && sharedOffices.length > 0 && (
            <div className="fld full">
              <label htmlFor="org-br-office-pick">Select authoritative shared office</label>
              <select
                id="org-br-office-pick"
                value={officeUuid}
                onChange={(e) => setOfficeUuid(e.target.value)}
              >
                <option value="">-- Choose shared office --</option>
                {sharedOffices.map((o) => (
                  <option key={o.office_id} value={o.office_id} disabled={o.is_mapped_in_hrms}>
                    {o.office_code} — {o.office_name} {o.is_mapped_in_hrms ? '(Mapped)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="fld full">
            <label htmlFor="org-br-office">Shared office UUID</label>
            <input id="org-br-office" required value={officeUuid} onChange={(e) => setOfficeUuid(e.target.value)} />
            <div className="row" style={{ marginTop: 6, gap: 8 }}>
              <button type="button" className="btn sm ghost" onClick={() => void handleLoadSharedOffices()}>
                Browse shared offices
              </button>
              <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void handleRequestSharedOffice()}>
                Request shared office
              </button>
            </div>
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
              value={isHeadOffice ? 'HEAD_OFFICE' : pattern}
              disabled={isHeadOffice}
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
                disabled={selectedCompanyHasHo}
                onChange={(e) => {
                  const next = e.target.checked;
                  setIsHeadOffice(next);
                  setPattern(next ? 'HEAD_OFFICE' : 'SMALL_BRANCH');
                }}
              />
              <span>Mark as Head Office</span>
            </label>
            {selectedCompanyHasHo && (
              <small className="mut">Head Office already assigned (only one allowed per company).</small>
            )}
          </div>
          {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
          <div className="dlg-actions full">
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn primary" disabled={busy}>Create branch</button>
          </div>
        </form>
      </Modal>
    );
  }

  if (dialog?.kind === 'closeBranch') {
    return (
      <Modal title={`Close ${dialog.branch.branch_name}`} onClose={onClose}>
        <form className="grid-form" onSubmit={(e) => void handleCloseBranch(e, dialog.branch)}>
          <div className="fld full">
            <label htmlFor="org-br-closed-on">Effective closure date</label>
            <input id="org-br-closed-on" type="date" required value={closedOn} onChange={(e) => setClosedOn(e.target.value)} />
          </div>
          {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
          <div className="dlg-actions full">
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn danger" disabled={busy}>Close branch</button>
          </div>
        </form>
      </Modal>
    );
  }

  return null;
}
