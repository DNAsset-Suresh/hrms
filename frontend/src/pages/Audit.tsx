import { useState } from 'react';
import { Async, Card, PageHead, Pill, Table, Tabs } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { PdpChannel, PolicyDecisionOut, RestrictedAccessLogOut } from '../services/api/governance';
import { toQueryString } from '../services/api/queryString';
import { fdt } from '../services/format';

type AuditTab = 'decisions' | 'restricted';

export function Audit() {
  const { t } = useI18n();
  const [tab, setTab] = useState<AuditTab>('decisions');
  const [channel, setChannel] = useState<'' | PdpChannel>('');
  const [decision, setDecision] = useState<'' | 'ALLOW' | 'DENY'>('');
  const [recordType, setRecordType] = useState('');

  const decisionsQuery = useGet<PolicyDecisionOut[]>(
    tab === 'decisions'
      ? `/governance/policy-decisions${toQueryString({ channel: channel || undefined, decision: decision || undefined, limit: 100 })}`
      : null,
  );
  const restrictedQuery = useGet<RestrictedAccessLogOut[]>(
    tab === 'restricted'
      ? `/governance/restricted-access-logs${toQueryString({ record_type: recordType.trim() || undefined, limit: 100 })}`
      : null,
  );

  return (
    <>
      <PageHead
        title={t('audit.title', 'Audit & Policy Decision Trail')}
        desc={t('audit.desc', 'HR-FR-046 & HR-FR-053 · Immutable PDP evaluation history and purpose-logged restricted record access.')}
      />
      <Tabs
        tabs={[
          ['decisions', 'Policy Decisions'],
          ['restricted', 'Restricted Access Logs'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'decisions' && (
        <Card title="PDP Decision Events">
          <div className="filters">
            <select
              aria-label="Filter channel"
              value={channel}
              onChange={(e) => setChannel(e.target.value as '' | PdpChannel)}
            >
              <option value="">All channels</option>
              <option value="API">API</option>
              <option value="AI">AI</option>
              <option value="MCP">MCP</option>
              <option value="TEST">TEST</option>
            </select>
            <select
              aria-label="Filter verdict"
              value={decision}
              onChange={(e) => setDecision(e.target.value as '' | 'ALLOW' | 'DENY')}
            >
              <option value="">All verdicts</option>
              <option value="ALLOW">ALLOW</option>
              <option value="DENY">DENY</option>
            </select>
          </div>
          <Async q={decisionsQuery}>
            {(rows) => (
              <Table<PolicyDecisionOut>
                rows={rows}
                keyOf={(r) => r.decision_id}
                empty="No matching policy decision events."
                cols={[
                  { h: 'Decided At', f: (r) => <span className="nowrap">{fdt(r.decided_at)}</span> },
                  { h: 'Channel', k: 'channel' },
                  { h: 'Action', k: 'action' },
                  { h: 'Resource', k: 'resource_type' },
                  { h: 'Class', f: (r) => r.sensitivity_class ?? '—' },
                  {
                    h: 'Decision',
                    f: (r) => <Pill kind={r.decision === 'ALLOW' ? 'good' : 'bad'}>{r.decision}</Pill>,
                  },
                  { h: 'Reason Code', k: 'reason_code' },
                  { h: 'Purpose', f: (r) => r.purpose ?? '—' },
                ]}
              />
            )}
          </Async>
        </Card>
      )}

      {tab === 'restricted' && (
        <Card title="Restricted Record Access Logs">
          <div className="filters">
            <input
              type="search"
              aria-label="Filter record type"
              placeholder="Record type (e.g., STATUTORY_ID)"
              value={recordType}
              onChange={(e) => setRecordType(e.target.value)}
            />
          </div>
          <Async q={restrictedQuery}>
            {(rows) => (
              <Table<RestrictedAccessLogOut>
                rows={rows}
                keyOf={(r) => r.access_log_id}
                empty="No restricted access log entries recorded."
                cols={[
                  { h: 'Accessed At', f: (r) => <span className="nowrap">{fdt(r.accessed_at)}</span> },
                  { h: 'Record Type', k: 'record_type' },
                  { h: 'Employee UUID', k: 'employee_id' },
                  { h: 'Actor User UUID', k: 'user_id' },
                  { h: 'Purpose', k: 'purpose' },
                ]}
              />
            )}
          </Async>
        </Card>
      )}
    </>
  );
}
