import { useState } from 'react';
import { useAction, useDialog, useGet } from '../hooks/data';
import { Async, Card, FormModal, Kpi, PageHead, Pill, Table } from '../components/ui';
import { download, post } from '../services/api';
import { fdate, fmonth, inr, shiftMonth, thisMonth, todayIST } from '../services/format';

export function Compliance() {
  const [period, setPeriod] = useState(shiftMonth(thisMonth(), -1));
  const q = useGet<any>(`/payroll/compliance?period=${period}`);
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  return (
    <>
      <PageHead
        title="Statutory compliance"

        actions={<div className="inline"><button className="btn sm" onClick={() => setPeriod(shiftMonth(period, -1))} aria-label="Previous month">‹</button><b>{fmonth(period)}</b><button className="btn sm" onClick={() => setPeriod(shiftMonth(period, 1))} aria-label="Next month">›</button></div>}
      />
      <Async q={q}>
        {(d) => (
          <>
            {!d.rules.verified && (
              <div className="alert warn" role="note">
                <b>Statutory rules not verified.</b> The rule set effective from {fdate(d.rules.effectiveFrom)} has not been confirmed against current law. Source: {d.rules.source || 'not recorded'}. Have a qualified payroll or tax professional verify rates before filing.
              </div>
            )}
            <Card title="Filing calendar">
              <Table rows={d.calendar} cols={[
                { h: 'Return', k: 'label' },
                { h: 'Due', f: (r: any) => <>{fdate(r.dueDate)}{r.overdue && <Pill kind="bad">Overdue</Pill>}</> },
                { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
                { h: 'Reference', f: (r: any) => (r.reference ? <>{r.reference}<div className="sm muted">{fdate(r.filedOn)}</div></> : '—') },
                { h: '', f: (r: any) => d.locked && r.status !== 'Filed' && <button className="btn sm" onClick={() => open(r)}>Record filing</button> },
              ]} />
            </Card>
            {!d.locked ? (
              <div className="alert info">{d.message}</div>
            ) : (
              <>
                <div className="kpis">
                  <Kpi label="Employee PF" value={inr(d.totals?.pf)} />
                  <Kpi label="Employee ESI" value={inr(d.totals?.esi)} />
                  <Kpi label="Professional tax" value={inr(d.totals?.pt)} />
                  <Kpi label="TDS" value={inr(d.totals?.tds)} />
                </div>
                <Card title="Exports" actions={<span className="sm muted">Contain full identifiers. Downloads are audited.</span>}>
                  <div className="inline">
                    {[['pf', 'PF (ECR data)'], ['esi', 'ESI contribution'], ['tds', 'TDS deductees'], ['register', 'Payroll register']].map(([k, l]) => (
                      <button key={k} className="btn" onClick={() => act(() => download(`/payroll/compliance/${period}/export/${k}`, `${k}-${period}.csv`))}>{l} CSV</button>
                    ))}
                  </div>
                </Card>
                {d.checks.length > 0 && (
                  <Card title="Data checks before filing">
                    <Table rows={d.checks} cols={[{ h: 'Code', k: 'code' }, { h: 'Employee', k: 'name' }, { h: 'Issue', k: 'issue' }]} />
                  </Card>
                )}
                <Card title="Provident fund">
                  <Table rows={d.pf} empty="No PF deductions this period." cols={[{ h: 'Code', k: 'code' }, { h: 'Name', k: 'name' }, { h: 'UAN', f: (r: any) => r.uan || <span className="warn-text">Missing</span> }, { h: 'PF wage', f: (r: any) => inr(r.pfWage), num: true }, { h: 'Employee 12%', f: (r: any) => inr(r.employee), num: true }, { h: 'EPS', f: (r: any) => inr(r.eps), num: true }, { h: 'ER EPF', f: (r: any) => inr(r.epf), num: true }]} />
                </Card>
                <Card title="ESI">
                  <Table rows={d.esi} empty="No ESI-covered employees this period." cols={[{ h: 'Code', k: 'code' }, { h: 'Name', k: 'name' }, { h: 'IP number', f: (r: any) => r.esic || <span className="warn-text">Missing</span> }, { h: 'Paid days', k: 'paidDays', num: true }, { h: 'Gross', f: (r: any) => inr(r.gross), num: true }, { h: 'Employee', f: (r: any) => inr(r.employee), num: true }, { h: 'Employer', f: (r: any) => inr(r.employer), num: true }]} />
                </Card>
                <Card title="Professional tax by state">
                  <Table rows={Object.entries(d.pt)} empty="No professional tax this period." cols={[{ h: 'State', f: (r: any) => r[0] }, { h: 'Employees', f: (r: any) => r[1].count, num: true }, { h: 'Amount', f: (r: any) => inr(r[1].amount), num: true }]} />
                </Card>
                <Card title="TDS on salary">
                  <Table rows={d.tds} empty="No TDS deducted this period." cols={[{ h: 'Code', k: 'code' }, { h: 'Name', k: 'name' }, { h: 'PAN', f: (r: any) => r.pan || <span className="warn-text">Missing</span> }, { h: 'Gross', f: (r: any) => inr(r.gross), num: true }, { h: 'TDS', f: (r: any) => inr(r.tds), num: true }]} />
                </Card>
              </>
            )}
          </>
        )}
      </Async>
      {dlg && (
        <FormModal title={`Record filing: ${dlg.label}`} ok="Record" onClose={close} initial={{ filedOn: todayIST() }}
          intro={<p className="muted">This records that you filed or paid on the government portal. It does not submit anything.</p>}
          fields={[{ n: 'reference', l: 'Acknowledgement / challan reference', req: true }, { n: 'filedOn', l: 'Filed on', t: 'date', req: true, max: todayIST() }]}
          onSubmit={(v) => act(() => post(`/payroll/compliance/${period}/${dlg.kind}/filed`, v), 'Filing recorded')} />
      )}
    </>
  );
}
