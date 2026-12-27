import { useState, type FormEvent } from 'react';
import { Async, Card, PageHead, Pill, Table } from '../components/ui';
import { RoleMappingsAndRecertPanel } from '../features/governance/RoleMappingsAndRecertPanel';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import {
  runPolicyTest,
  type PolicyTestResponse,
  type RolePolicySummaryOut,
  type SensitivityClass,
  type SensitivityClassOut,
} from '../services/api/governance';

const DEFAULT_UUID = '00000000-0000-0000-0000-000000000001';

export function GovernancePolicy() {
  const { t } = useI18n();
  const classesQ = useGet<SensitivityClassOut[]>('/governance/sensitivity-classes');
  const rolesQ = useGet<RolePolicySummaryOut[]>('/governance/roles');

  const [roleCode, setRoleCode] = useState('BRANCH_MANAGER');
  const [action, setAction] = useState('payroll.view');
  const [resourceType, setResourceType] = useState('PAYROLL_RESULT');
  const [sensitivityClass, setSensitivityClass] = useState<SensitivityClass>('RESTRICTED_PAYROLL');
  const [channel, setChannel] = useState<'TEST' | 'AI'>('TEST');
  const [purpose, setPurpose] = useState('');
  const [mfaVerified, setMfaVerified] = useState(true);
  const [result, setResult] = useState<PolicyTestResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const onSimulate = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setBusy(true);
    try {
      const res = await runPolicyTest({
        subject_user_id: DEFAULT_UUID,
        company_id: DEFAULT_UUID,
        roles: [roleCode],
        action,
        resource_type: resourceType,
        sensitivity_class: sensitivityClass,
        channel,
        purpose: purpose.trim() || undefined,
        mfa_verified: mfaVerified,
        assigned_branch_ids: [DEFAULT_UUID],
        department_subtree_ids: [],
        resource_branch_id: DEFAULT_UUID,
        domain: 'hr',
      });
      setResult(res);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Policy test failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title={t('gov.title')} desc={t('gov.desc')} />

      <Card title="Interactive 6-Step PDP Policy Tester (HR-SCR-14)">
        <form onSubmit={(e) => void onSimulate(e)}>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            <div className="fld">
              <label htmlFor="pdp-role">Role</label>
              <select id="pdp-role" value={roleCode} onChange={(e) => setRoleCode(e.target.value)}>
                <option value="BRANCH_MANAGER">BRANCH_MANAGER</option>
                <option value="BOARD_MEMBER">BOARD_MEMBER</option>
                <option value="CTO">CTO</option>
                <option value="CFO">CFO</option>
                <option value="HR_ADMIN">HR_ADMIN</option>
                <option value="FINANCIAL_ADMIN">FINANCIAL_ADMIN</option>
                <option value="OVERALL_ADMIN">OVERALL_ADMIN</option>
                <option value="ASSOCIATE_FINANCE_OFFICER">ASSOCIATE_FINANCE_OFFICER</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="pdp-action">Action</label>
              <input id="pdp-action" value={action} onChange={(e) => setAction(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="pdp-res">Resource Type</label>
              <input id="pdp-res" value={resourceType} onChange={(e) => setResourceType(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="pdp-class">Sensitivity Class</label>
              <select
                id="pdp-class"
                value={sensitivityClass}
                onChange={(e) => setSensitivityClass(e.target.value as SensitivityClass)}
              >
                <option value="PUBLIC_DIRECTORY">PUBLIC_DIRECTORY</option>
                <option value="INTERNAL">INTERNAL</option>
                <option value="CONFIDENTIAL">CONFIDENTIAL</option>
                <option value="RESTRICTED_PAYROLL">RESTRICTED_PAYROLL</option>
                <option value="RESTRICTED_MEDICAL">RESTRICTED_MEDICAL</option>
                <option value="RESTRICTED_LEGAL">RESTRICTED_LEGAL</option>
                <option value="BOARD">BOARD</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="pdp-channel">Channel</label>
              <select id="pdp-channel" value={channel} onChange={(e) => setChannel(e.target.value as 'TEST' | 'AI')}>
                <option value="TEST">TEST</option>
                <option value="AI">AI</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="pdp-purpose">Purpose</label>
              <input
                id="pdp-purpose"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder="Optional stated purpose"
              />
            </div>
            <div className="fld" style={{ justifyContent: 'flex-end' }}>
              <label>
                <input type="checkbox" checked={mfaVerified} onChange={(e) => setMfaVerified(e.target.checked)} /> MFA step-up verified
              </label>
            </div>
          </div>
          <div style={{ marginTop: 12 }}>
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? 'Evaluating…' : 'Evaluate Policy'}
            </button>
          </div>
        </form>

        {errorMsg && (
          <div className="alert bad" role="alert" style={{ marginTop: 12 }}>
            {errorMsg}
          </div>
        )}
        {result && (
          <div className={`alert ${result.decision === 'ALLOW' ? 'good' : 'warn'}`} role="status" style={{ marginTop: 12 }}>
            <div>
              <Pill kind={result.decision === 'ALLOW' ? 'good' : 'bad'}>{result.decision}</Pill>{' '}
              <b>{result.reason_code}</b> — {result.detail}
            </div>
            <div className="sm muted">Decision ID: {result.decision_id}</div>
          </div>
        )}
      </Card>

      <RoleMappingsAndRecertPanel />

      <Card
        title="Sensitivity Classes"
        actions={
          <button type="button" className="btn sm" onClick={() => void classesQ.refetch()}>
            Refresh
          </button>
        }
      >
        <Async q={classesQ}>
          {(rows) => (
            <Table<SensitivityClassOut>
              rows={rows}
              keyOf={(r) => r.class_code}
              cols={[
                { h: 'Class Code', k: 'class_code' },
                { h: 'Requires Purpose', f: (r) => (r.requires_purpose ? 'Yes' : 'No') },
                { h: 'Requires MFA Step-Up', f: (r) => (r.requires_mfa_step_up ? 'Yes' : 'No') },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card
        title="Role Boundary Matrix"
        actions={
          <button type="button" className="btn sm" onClick={() => void rolesQ.refetch()}>
            Refresh
          </button>
        }
      >
        <Async q={rolesQ}>
          {(rows) => (
            <Table<RolePolicySummaryOut>
              rows={rows}
              keyOf={(r) => r.role_code}
              cols={[
                { h: 'Role Code', k: 'role_code' },
                { h: 'ABAC Scope', f: (r) => <Pill>{r.scope}</Pill> },
                { h: 'Allowed Classes', f: (r) => r.allowed_classes.join(', ') },
                { h: 'Explicit Denies', f: (r) => r.denied_classes.join(', ') || '—' },
              ]}
            />
          )}
        </Async>
      </Card>
    </>
  );
}
