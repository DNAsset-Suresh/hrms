import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useOptionalMe } from '../../hooks/auth';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createDesignation,
  createPosition,
  type BranchOut,
  type CompanyOut,
  type DesignationOut,
  type GradeOut,
  type PositionOut,
  type RoleCategory,
} from '../../services/api/org';
import { ClosePositionButton } from './ClosePositionButton';
import { DesignationActions } from './DesignationActions';
import { RoleCategorySelect } from './RoleCategorySelect';

type RoleDialog = 'designation' | 'position';

export function DesignationPositionPanel() {
  const companiesQuery = useGet<CompanyOut[]>('/org/companies');
  const branchesQuery = useGet<BranchOut[]>('/org/branches');
  const [chosenCompanyId, setChosenCompanyId] = useState('');
  const companyFilter = chosenCompanyId ? `&company_id=${encodeURIComponent(chosenCompanyId)}` : '';
  const designationsQuery = useGet<DesignationOut[]>(`/org/designations?limit=200${companyFilter}`);
  const permissions = useOptionalMe()?.user.permissions;
  // HR Admin manages job titles only; grades and positions stay with configuration (ADR-0027).
  const canConfigure = !permissions || permissions.includes('org.configure');
  const gradesQuery = useGet<GradeOut[]>('/org/grades');
  const positionsQuery = useGet<PositionOut[]>('/org/positions');
  const runAction = useAction();
  const [dialog, openDialog, closeDialog] = useDialog<RoleDialog>();

  const [desigCode, setDesigCode] = useState('');
  const [desigTitle, setDesigTitle] = useState('');
  const [roleCategory, setRoleCategory] = useState<RoleCategory>('BRANCH_WORKFORCE');

  const [posCode, setPosCode] = useState('');
  const [posDesigId, setPosDesigId] = useState('');
  const [posBranchId, setPosBranchId] = useState('');
  const [posValidFrom, setPosValidFrom] = useState('2026-01-01');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const companies = companiesQuery.data ?? [];
  const companyId = chosenCompanyId || companies[0]?.company_id || branchesQuery.data?.[0]?.company_id || '';
  const resolvedDesigId = posDesigId || designationsQuery.data?.find((d) => d.is_active)?.designation_id || '';
  const resolvedBranchId = posBranchId || branchesQuery.data?.[0]?.branch_id || '';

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

  const handleCreatePosition = async (e: FormEvent) => {
    e.preventDefault();
    if (!companyId || !resolvedDesigId || !resolvedBranchId) {
      setErrorMessage('Select valid branch and designation.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createPosition({
            company_id: companyId,
            position_code: posCode.trim(),
            designation_id: resolvedDesigId,
            branch_id: resolvedBranchId,
            valid_from: posValidFrom,
          }),
        'Position created',
      );
      setPosCode('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not create position.');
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
      <>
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

      <Card
        title="Headcount Positions"
        actions={
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setErrorMessage('');
              openDialog('position');
            }}
          >
            Add position
          </button>
        }
      >
        <Async q={positionsQuery}>
          {(rows) => (
            <Table<PositionOut>
              rows={rows}
              keyOf={(r) => r.position_id}
              empty="No positions configured."
              cols={[
                { h: 'Code', k: 'position_code' },
                { h: 'Status', f: (r) => <Pill>{r.position_status}</Pill> },
                { h: 'Valid From', k: 'valid_from' },
                {
                  h: 'Actions',
                  f: (r) => (r.position_status !== 'CLOSED' ? <ClosePositionButton position={r} /> : null),
                },
              ]}
            />
          )}
        </Async>
      </Card>

      </>
      )}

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

      {dialog === 'position' && (
        <Modal title="Add headcount position" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleCreatePosition(e)}>
            <div className="fld">
              <label htmlFor="org-pos-code">Position code</label>
              <input id="org-pos-code" required value={posCode} onChange={(e) => setPosCode(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-pos-valid">Valid from</label>
              <input id="org-pos-valid" type="date" required value={posValidFrom} onChange={(e) => setPosValidFrom(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="org-pos-desig">Designation</label>
              <select id="org-pos-desig" value={resolvedDesigId} onChange={(e) => setPosDesigId(e.target.value)}>
                {(designationsQuery.data ?? []).filter((d) => d.is_active).map((d) => (
                  <option key={d.designation_id} value={d.designation_id}>{d.title}</option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="org-pos-branch">Branch</label>
              <select id="org-pos-branch" value={resolvedBranchId} onChange={(e) => setPosBranchId(e.target.value)}>
                {(branchesQuery.data ?? []).map((b) => (
                  <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
                ))}
              </select>
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Create position</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
