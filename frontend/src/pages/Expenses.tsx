import { Link } from 'react-router-dom';
import { Async, Card, PageHead, Pill, Table } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import type { FmsBoundaryEmployeeProjectionOut } from '../services/api/payroll';

/** BTP FMS Integration Boundary (`HR-SCR-12 / FMS-SCR-09`). All expense claims live in BTP FMS. */
export function Expenses() {
  const { t } = useI18n();
  const projectionsQ = useGet<FmsBoundaryEmployeeProjectionOut[]>('/payroll/fms-projections');

  return (
    <>
      <PageHead
        title={t('fms.title', 'Expenses & Branch Finance (BTP FMS Boundary)')}
        desc={t('fms.desc', 'HR-SCR-12 / FMS-SCR-09 · Expense claims live in BTP FMS; HRMS supplies projections only.')}
        actions={
          <Link className="btn" to="/payroll">
            Payroll Runs & FMS Handoff
          </Link>
        }
      />

      <div className="alert info" role="status">
        <b>BTP FMS Ownership Boundary (HR-FR-035 &amp; HR-FR-036):</b> Employee expense claims, receipt storage,
        and branch finance approvals execute strictly in <b>BTP FMS (F5 / FMS-SCR-09)</b>. HRMS exposes the
        scoped, tokenised employee projections below and ingests approved reimbursements on <code>ExpenseApproved</code>.
      </div>

      <Card title="HRMS Projections Exposed to BTP FMS (Tokenised & Scoped)">
        <Async q={projectionsQ}>
          {(rows) => (
            <Table<FmsBoundaryEmployeeProjectionOut>
              rows={[...rows]}
              keyOf={(r) => r.employee_id}
              empty="No employee projections in current ABAC scope."
              cols={[
                { h: 'Emp #', f: (r) => <b className="mono">{r.employee_number}</b> },
                { h: 'Branch ID', f: (r) => <span className="mono sm">{r.branch_id}</span> },
                {
                  h: 'Solid Manager ID',
                  f: (r) => (r.solid_manager_employee_id ? <span className="mono sm">{r.solid_manager_employee_id}</span> : '—'),
                },
                {
                  h: 'Tokenised Bank Account',
                  f: (r) => (r.account_last4 ? `••••${r.account_last4} (${r.ifsc_code ?? ''})` : '—'),
                },
                {
                  h: 'AFO Role',
                  f: (r) => (
                    <Pill kind={r.is_associate_finance_officer ? 'warn' : 'info'}>
                      {r.is_associate_finance_officer ? 'AFO (Branch Scoped)' : 'Standard'}
                    </Pill>
                  ),
                },
              ]}
            />
          )}
        </Async>
      </Card>
    </>
  );
}
