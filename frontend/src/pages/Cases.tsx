import { Link } from 'react-router-dom';
import { Card, PageHead } from '../components/ui';
import { useI18n } from '../hooks/i18n';

export function Cases() {
  const { t } = useI18n();

  return (
    <>
      <PageHead
        title={t('cases.title', 'Helpdesk & Cases')}
        desc="Employee queries, POSH/grievance privacy boundaries, and BTP Shared Case escalation."
        actions={
          <div className="inline">
            <Link className="btn" to="/governance">Policy Governance</Link>
            <Link className="btn primary" to="/audit">Audit & Restricted Logs</Link>
          </div>
        }
      />

      <div className="alert info" role="status">
        <b>BTP Platform Boundary:</b> General IT/Facilities ticketing lives in BTP Shared Service Desk. Confidential
        HR access checks and restricted record audits are enforced and logged under <b>Governance</b> and <b>Audit</b>.
      </div>

      <Card title="Available HRMS Governance & Support Flows">
        <div className="inline">
          <Link className="btn" to="/me">Submit Profile Change Request</Link>
          <Link className="btn" to="/ai-assistant">Ask Policy Assistant (HR-SCR-15)</Link>
          <Link className="btn" to="/help">Acceptance Scenarios</Link>
        </div>
      </Card>
    </>
  );
}
