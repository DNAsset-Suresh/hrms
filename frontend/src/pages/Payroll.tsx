import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Async, Empty, PageHead, Tabs } from '../components/ui';
import { PayrollRunsPanel } from '../features/payroll/PayrollRunsPanel';
import { PayslipsList, PayslipView } from '../features/payroll/PayslipView';
import { useMe } from '../hooks/auth';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { PayslipOut } from '../services/api/payroll';

type PayrollTab = 'payslips' | 'runs';

export function PayslipPage() {
  const { id } = useParams<{ id: string }>();
  const payslipsQ = useGet<PayslipOut[]>('/payroll/payslips/me');

  return (
    <>
      <PageHead
        title="Payslip"
        actions={
          <Link className="btn" to="/payroll">
            Back to payroll
          </Link>
        }
      />
      <Async q={payslipsQ}>
        {(slips) => {
          const found = slips.find((s) => s.payslip_id === id || s.payroll_result_id === id) ?? slips[0];
          return found ? <PayslipView payslip={found} /> : <Empty>Payslip record not found.</Empty>;
        }}
      </Async>
    </>
  );
}

export function Payroll() {
  const me = useMe();
  const { t } = useI18n();
  const canProcess =
    me.user.role === 'hr' ||
    me.user.permissions.some((p) => p === 'payroll.prepare' || p === 'payroll.finalize' || p === 'payroll.view');

  const [tab, setTab] = useState<PayrollTab>(me.employee ? 'payslips' : 'runs');
  const [selectedSlip, setSelectedSlip] = useState<PayslipOut | null>(null);
  const payslipsQ = useGet<PayslipOut[]>(me.employee ? '/payroll/payslips/me' : null);

  const tabs: [PayrollTab, string][] = [
    ...(me.employee ? ([['payslips', 'My Payslips']] as [PayrollTab, string][]) : []),
    ...(canProcess ? ([['runs', 'Payroll Runs & Finalise']] as [PayrollTab, string][]) : []),
  ];

  return (
    <>
      <PageHead
        title={t('pay.title', 'Payroll')}
        desc={t('pay.desc', 'HR-SCR-11 · Attendance-locked payroll runs, dual-control finalisation, payslips, and FMS handoffs.')}
        actions={
          canProcess ? (
            <div className="inline">
              <Link className="btn" to="/compliance">Statutory Compliance</Link>
              <Link className="btn" to="/compensation">Compensation</Link>
            </div>
          ) : undefined
        }
      />

      <Tabs<PayrollTab> tabs={tabs} value={tab} onChange={setTab} />

      {tab === 'payslips' && me.employee && (
        <div className="stack">
          <Async q={payslipsQ}>
            {(slips) => <PayslipsList payslips={slips} onSelect={setSelectedSlip} />}
          </Async>
          {selectedSlip && <PayslipView payslip={selectedSlip} />}
        </div>
      )}

      {tab === 'runs' && canProcess && <PayrollRunsPanel />}
    </>
  );
}
