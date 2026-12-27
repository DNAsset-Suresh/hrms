import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useOptionalMe } from '../../hooks/auth';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createDesignation,
  type BranchOut,
  type CompanyOut,
  type DesignationOut,
  type GradeOut,
  type RoleCategory,
} from '../../services/api/org';
import { DesignationActions } from './DesignationActions';
import { PositionsPanel } from './PositionsPanel';
import { RoleCategorySelect } from './RoleCategorySelect';

type RoleDialog = 'designation';

export function DesignationPositionPanel() {
  const companiesQuery = useGet<CompanyOut[]>('/org/companies');
  const branchesQuery = useGet<BranchOut[]>('/org/branches');
  const [chosenCompanyId, setChosenCompanyId] = useState('');
  const companyFilter = chosenCompanyId ? `&company_id=${encodeURIComponent(chosenCompanyId)}` : '';
  const designationsQuery = useGet<DesignationOut[]>(`/org/designations?limit=200${companyFilter}`);
  const permissions = useOptionalMe()?.user.permissions;
  // Grades stay with configuration; HR Admin manages job titles and positions (ADR-0027, ADR-0028).
  const canConfigure = !permissions || permissions.includes('org.configure');
  const canManagePositions = !permissions || permissions.includes('org.position.manage');
  const gradesQuery = useGet<GradeOut[]>('/org/grades');
  const runAction = useAction();
  const [dialog, openDialog, closeDialog] = useDialog<RoleDialog>();

  const [desigCode, setDesigCode] = useState('');
  const [desigTitle, setDesigTitle] = useState('');
  const [roleCategory, setRoleCategory] = useState<RoleCategory>('BRANCH_WORKFORCE');

  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const companies = companiesQuery.data ?? [];
  const companyId = chosenCompanyId || companies[0]?.company_id || branchesQuery.data?.[0]?.company_id || '';
  const handleCreateDesignation = async (e: FormEvent) => {
    e.preventDefault();
    if (!companyId) {
      setErrorMessage('Create a company first.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createDesignation({
            company_id: companyId,
            designation_code: desigCode.trim(),
            title: desigTitle.trim(),
            role_category: roleCategory,
          }),
        'Designation created',
      );
      setDesigCode('');
      setDesigTitle('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not create designation.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <Card
        title="Designations"
        actions={
          <button
            type="button"
            className="btn sm primary"
            onClick={() => {
              setErrorMessage('');
              openDialog('designation');
            }}
          >
            Add designation
          </button>
        }
      >
        <p>A job title gives no access. Access comes only from approved role mappings.</p>
        {companies.length > 1 && (
          <div className="fld">
            <label htmlFor="org-desig-company">Company</label>
            <select id="org-desig-company" value={companyId} onChange={(e) => setChosenCompanyId(e.target.value)}>
              {companies.map((c) => (
                <option key={c.company_id} value={c.company_id}>{c.legal_name} ({c.company_code})</option>
              ))}
            </select>
          </div>
        )}
        <Async q={designationsQuery}>
          {(rows) => (
            <Table<DesignationOut>
              rows={rows}
              keyOf={(r) => r.designation_id}
              empty="No designations configured."
              cols={[
                { h: 'Code', k: 'designation_code' },
                { h: 'Title', k: 'title' },
                { h: 'Role Category', k: 'role_category' },
                { h: 'Status', f: (r) => <Pill kind={r.is_active ? 'good' : 'warn'}>{r.is_active ? 'Active' : 'Retired'}</Pill> },
                { h: 'Actions', f: (r) => <DesignationActions designation={r} /> },
              ]}
            />
          )}
        </Async>
      </Card>

      {canConfigure && (
      <Card title="Salary Grades">
        <Async q={gradesQuery}>
          {(rows) => (
            <Table<GradeOut>
              rows={rows}
              keyOf={(r) => r.grade_id}
              empty="No grades configured."
              cols={[
                { h: 'Code', k: 'grade_code' },
                { h: 'Band Min', f: (r) => (r.band_min !== null ? String(r.band_min) : 'Restricted / —') },
                { h: 'Band Max', f: (r) => (r.band_max !== null ? String(r.band_max) : 'Restricted / —') },
                { h: 'Currency', k: 'currency_code' },
              ]}
            />
          )}
        </Async>
      </Card>
      )}

      {canManagePositions && <PositionsPanel companyId={companyId} />}

      {dialog === 'designation' && (
        <Modal title="Add designation" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleCreateDesignation(e)}>
            <div className="fld">
              <label htmlFor="org-desig-code">Designation code</label>
              <input id="org-desig-code" required value={desigCode} onChange={(e) => setDesigCode(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-desig-title">Title</label>
              <input id="org-desig-title" required value={desigTitle} onChange={(e) => setDesigTitle(e.target.value)} />
            </div>
            <RoleCategorySelect id="org-desig-cat" value={roleCategory} onChange={setRoleCategory} />
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Create designation</button>
            </div>
          </form>
        </Modal>
      )}

    </div>
  );
}
