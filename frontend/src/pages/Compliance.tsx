import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Card, KV, PageHead, Pill, Table, useToast } from '../components/ui';
import { useMe } from '../hooks/auth';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { ApiError } from '../services/api';
import { createStatutoryRule, type SchemeCode, type StatutoryRuleOut } from '../services/api/payroll';
import { fdate, todayIST } from '../services/format';

export function Compliance() {
  const { t } = useI18n();
  const me = useMe();
  const toast = useToast();
  const queryClient = useQueryClient();

  const canReadRules = me.user.permissions.some(
    (p) => p === 'payroll.configure' || p === 'payroll.view' || p === 'payroll.prepare' || p === 'payroll.finalize',
  );
  const rulesQ = useGet<StatutoryRuleOut[]>(canReadRules ? '/payroll/statutory-rules' : null);

  const [schemeCode, setSchemeCode] = useState<SchemeCode>('PF');
  const [stateCode, setStateCode] = useState('TN');
  const [reviewedBy, setReviewedBy] = useState('');
  const [ruleRate, setRuleRate] = useState('0.12');
  const [validFrom, setValidFrom] = useState(todayIST());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [savedRule, setSavedRule] = useState<StatutoryRuleOut | null>(null);

  const handleSaveRule = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (reviewedBy.trim().length < 2) {
      setError('Adviser / reviewer name is required per HR-FR-032.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await createStatutoryRule({
        scheme_code: schemeCode,
        state_code: stateCode.trim().toUpperCase() || null,
        rule_json: { rate: Number(ruleRate) || 0.12 },
        valid_from: validFrom,
        reviewed_by: reviewedBy.trim(),
      });
      setSavedRule(created);
      void queryClient.invalidateQueries({ queryKey: ['api', '/payroll/statutory-rules'] });
      toast('Statutory rule recorded');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not save statutory rule.');
    } finally {
      setBusy(false);
    }
  };

  const rules = [
    ...(savedRule ? [savedRule] : []),
    ...(rulesQ.data ?? []).filter((r) => r.statutory_rule_id !== savedRule?.statutory_rule_id),
  ];

  return (
    <>
      <PageHead
        title={t('stat.title', 'Statutory compliance')}
        desc={t('stat.desc', 'HR-FR-032 · Adviser-reviewed PF, ESI, PT, TDS, and LWF statutory rules & return exports.')}
      />

      <div className="alert info" role="note">
        <b>Qualified Adviser Verification (HR-FR-032):</b> Effective-dated statutory scheme rules must record the qualified payroll or tax adviser who verified current rates prior to payroll finalisation.
      </div>

      <Card title="Register Effective-Dated Statutory Scheme Rule">
        <form className="grid-form" noValidate onSubmit={(e) => void handleSaveRule(e)}>
          <div className="fld">
            <label htmlFor="st-scheme">Scheme</label>
            <select id="st-scheme" value={schemeCode} onChange={(e) => setSchemeCode(e.target.value as SchemeCode)}>
              <option value="PF">PF</option>
              <option value="ESI">ESI</option>
              <option value="PT">PT</option>
              <option value="TDS">TDS</option>
              <option value="LWF">LWF</option>
            </select>
          </div>
          <div className="fld">
            <label htmlFor="st-state">State code</label>
            <input id="st-state" value={stateCode} onChange={(e) => setStateCode(e.target.value)} maxLength={10} />
          </div>
          <div className="fld">
            <label htmlFor="st-rate">Rate factor</label>
            <input id="st-rate" type="number" step="0.001" value={ruleRate} onChange={(e) => setRuleRate(e.target.value)} />
          </div>
          <div className="fld">
            <label htmlFor="st-valid">Valid from</label>
            <input id="st-valid" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} required />
          </div>
          <div className="fld full">
            <label htmlFor="st-reviewer">Reviewed by (Adviser) <span className="req">*</span></label>
            <input id="st-reviewer" value={reviewedBy} onChange={(e) => setReviewedBy(e.target.value)} required />
          </div>
          {error && <div className="form-err full" role="alert">{error}</div>}
          <div className="dlg-actions full">
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save statutory rule'}
            </button>
          </div>
        </form>
      </Card>

      {savedRule && (
        <Card title="Recorded Statutory Rule">
          <KV
            rows={[
              ['Rule ID', <span key="id" className="mono sm">{savedRule.statutory_rule_id}</span>],
              ['Scheme', <Pill key="sc">{savedRule.scheme_code}</Pill>],
              ['State', savedRule.state_code ?? 'All India'],
              ['Effective From', fdate(savedRule.valid_from)],
              ['Reviewed By', savedRule.reviewed_by ?? '—'],
            ]}
          />
        </Card>
      )}

      {rules.length > 0 && (
        <Card title="Registered Statutory Rules">
          <Table<StatutoryRuleOut>
            rows={rules}
            keyOf={(r) => r.statutory_rule_id}
            cols={[
              { h: 'Scheme', f: (r) => <Pill>{r.scheme_code}</Pill> },
              { h: 'State', f: (r) => r.state_code ?? 'All India' },
              { h: 'Effective From', f: (r) => fdate(r.valid_from) },
              { h: 'Reviewed By', f: (r) => r.reviewed_by ?? '—' },
            ]}
          />
        </Card>
      )}
    </>
  );
}
