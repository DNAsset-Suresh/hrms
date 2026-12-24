import { useState, type FormEvent } from 'react';
import { Async, Card, PageHead, Pill, Table, Tabs } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import {
  grantCrmsPersona,
  type AccessGrantItem,
  type FranchiseDetailItem,
  type PersonaCatalogueItem,
} from '../services/hrmsApi';

type Tab = 'personas' | 'franchises';

export function CrmsAccess() {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>('personas');
  const personasQ = useGet<PersonaCatalogueItem[]>('/crms-access/personas');
  const franchisesQ = useGet<FranchiseDetailItem[]>(tab === 'franchises' ? '/franchises' : null);

  const [subjectKind, setSubjectKind] = useState<'employee' | 'board'>('employee');
  const [subjectId, setSubjectId] = useState('');
  const [personaId, setPersonaId] = useState('');
  const [scopeOfficeId, setScopeOfficeId] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState('');
  const [grantResult, setGrantResult] = useState<AccessGrantItem | null>(null);

  const onGrant = async (e: FormEvent) => {
    e.preventDefault();
    setErrMsg('');
    if (!subjectId.trim() || !personaId.trim() || reason.trim().length < 3) {
      setErrMsg('Subject UUID, persona, and audit reason (>= 3 chars) are required.');
      return;
    }
    setBusy(true);
    try {
      const created = await grantCrmsPersona({
        employee_id: subjectKind === 'employee' ? subjectId.trim() : undefined,
        board_member_id: subjectKind === 'board' ? subjectId.trim() : undefined,
        persona_id: personaId.trim(),
        scope_office_id: scopeOfficeId.trim() || undefined,
        caller_department_code: deptCode.trim() || undefined,
        reason: reason.trim(),
      });
      setGrantResult(created);
      setReason('');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to grant CRMS persona.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title={t('crms.title')} desc={t('crms.desc')} />
      <Tabs
        tabs={[
          ['personas', 'CRMS Personas & Grants (HR-SCR-15)'],
          ['franchises', 'Franchises & Territories (HR-SCR-02)'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'personas' && (
        <>
          <Card title="Grant CRMS Persona (Audited)">
            <form onSubmit={onGrant}>
              <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                <div className="fld">
                  <label htmlFor="crms-subj-kind">Subject Type</label>
                  <select
                    id="crms-subj-kind"
                    value={subjectKind}
                    onChange={(e) => setSubjectKind(e.target.value as 'employee' | 'board')}
                  >
                    <option value="employee">Employee (HR_EMPLOYEES)</option>
                    <option value="board">Non-Employee Board Member</option>
                  </select>
                </div>
                <div className="fld">
                  <label htmlFor="crms-subj-id">{subjectKind === 'employee' ? 'Employee UUID' : 'Board Member UUID'}</label>
                  <input
                    id="crms-subj-id"
                    value={subjectId}
                    onChange={(e) => setSubjectId(e.target.value)}
                    placeholder="UUID"
                    required
                  />
                </div>
                <div className="fld">
                  <label htmlFor="crms-persona-id">Persona UUID</label>
                  <input
                    id="crms-persona-id"
                    value={personaId}
                    onChange={(e) => setPersonaId(e.target.value)}
                    placeholder="Select from table or paste UUID"
                    required
                  />
                </div>
                <div className="fld">
                  <label htmlFor="crms-scope-office">Branch / District Office UUID (if DISTRICT scoped)</label>
                  <input
                    id="crms-scope-office"
                    value={scopeOfficeId}
                    onChange={(e) => setScopeOfficeId(e.target.value)}
                    placeholder="Optional branch UUID"
                  />
                </div>
                <div className="fld">
                  <label htmlFor="crms-dept-code">Department Code (for Dept Admin)</label>
                  <input
                    id="crms-dept-code"
                    value={deptCode}
                    onChange={(e) => setDeptCode(e.target.value)}
                    placeholder="e.g., OPERATIONS"
                  />
                </div>
                <div className="fld" style={{ minWidth: 260 }}>
                  <label htmlFor="crms-reason">Audit Reason</label>
                  <input
                    id="crms-reason"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    minLength={3}
                    required
                    placeholder="Required justification"
                  />
                </div>
              </div>
              <div style={{ marginTop: 12 }}>
                <button type="submit" className="btn primary" disabled={busy}>
                  {busy ? 'Granting…' : 'Issue CRMS Persona Grant'}
                </button>
              </div>
            </form>
            {errMsg && <div className="alert bad" role="alert" style={{ marginTop: 12 }}>{errMsg}</div>}
            {grantResult && (
              <div className="alert good" role="status" style={{ marginTop: 12 }}>
                <b>RoleGranted emitted</b> — Grant ID: {grantResult.grant_id}
              </div>
            )}
          </Card>

          <Card title="CRMS 9-Persona Catalogue">
            <Async q={personasQ}>
              {(rows) => (
                <Table<PersonaCatalogueItem>
                  rows={rows}
                  keyOf={(r) => r.persona_id}
                  empty="No CRMS personas seeded yet."
                  cols={[
                    { h: 'Persona Code', k: 'persona_code' },
                    { h: 'Scope', f: (r) => <Pill>{r.scope_type}</Pill> },
                    { h: 'Grantable By', f: (r) => r.grantable_by.join(', ') },
                    {
                      h: 'Select',
                      f: (r) => (
                        <button type="button" className="btn sm" onClick={() => setPersonaId(r.persona_id)}>
                          Use
                        </button>
                      ),
                    },
                  ]}
                />
              )}
            </Async>
          </Card>
        </>
      )}

      {tab === 'franchises' && (
        <Card title="Franchises, Agreements & Exclusive Territories">
          <Async q={franchisesQ}>
            {(rows) => (
              <Table<FranchiseDetailItem>
                rows={rows}
                keyOf={(r) => r.franchise_id}
                empty="No franchise entities registered."
                cols={[
                  { h: 'Franchise Name', k: 'franchise_name' },
                  { h: 'Status', f: (r) => <Pill>{r.status}</Pill> },
                  { h: 'Agreements', f: (r) => r.agreements.map((a) => a.status).join(', ') || '—' },
                  {
                    h: 'District Territories',
                    f: (r) =>
                      r.territories.map((tr) => `${tr.district_code}${tr.is_exclusive ? ' (Excl.)' : ''}`).join(', ') || '—',
                  },
                ]}
              />
            )}
          </Async>
        </Card>
      )}
    </>
  );
}
