import { useAction, useDialog, useGet } from '../hooks/data';
import { Async, Card, FormModal, Kpi, PageHead, Table } from '../components/ui';
import { put } from '../services/api';
import { inr, num } from '../services/format';

export function Planning() {
  const q = useGet<any>('/talent/workforce');
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  return (
    <>
      <PageHead title="Workforce planning" />
      <Async q={q}>
        {(d) => {
          const t = d.rows.reduce((a: any, r: any) => ({ hc: a.hc + r.headcount, target: a.target + (r.targetHeadcount ?? 0), cost: a.cost + r.costPaise, budget: a.budget + (r.budgetPaise ?? 0), open: a.open + r.openPositions }), { hc: 0, target: 0, cost: 0, budget: 0, open: 0 });
          return (
            <>
              <div className="kpis">
                <Kpi label="Headcount" value={num(t.hc)} sub={`target ${num(t.target)}`} />
                <Kpi label="Open positions" value={num(t.open)} />
                <Kpi label="Annual cost" value={inr(t.cost)} sub={`budget ${inr(t.budget)}`} />
                <Kpi label="Budget headroom" value={inr(t.budget - t.cost)} />
              </div>
              <Card title="By department">
                <Table rows={d.rows} keyOf={(r: any) => r.dept} cols={[
                  { h: 'Department', k: 'dept' },
                  { h: 'Headcount', k: 'headcount', num: true },
                  { h: 'Open', k: 'openPositions', num: true },
                  { h: 'Target', f: (r: any) => (r.targetHeadcount == null ? <span className="muted">Not set</span> : r.targetHeadcount), num: true },
                  { h: 'Gap', f: (r: any) => (r.headcountGap == null ? '—' : <span className={r.headcountGap < 0 ? 'bad-text' : ''}>{r.headcountGap > 0 ? `+${r.headcountGap}` : r.headcountGap}</span>), num: true },
                  { h: 'Annual cost', f: (r: any) => inr(r.costPaise), num: true },
                  { h: 'Budget', f: (r: any) => (r.budgetPaise == null ? '—' : inr(r.budgetPaise)), num: true },
                  { h: 'Headroom', f: (r: any) => (r.budgetGapPaise == null ? '—' : <span className={r.budgetGapPaise < 0 ? 'bad-text' : ''}>{inr(r.budgetGapPaise)}</span>), num: true },
                  { h: '', f: (r: any) => <button className="btn sm" onClick={() => open(r)}>Set plan</button> },
                ]} />
                <p className="sm muted">{d.note} Gap = target − headcount − open positions.</p>
              </Card>
            </>
          );
        }}
      </Async>
      {dlg && (
        <FormModal title={`Plan for ${dlg.dept}`} onClose={close} initial={{ headcount: dlg.targetHeadcount ?? dlg.headcount, budget: dlg.budgetPaise != null ? dlg.budgetPaise / 100 : '' }}
          fields={[{ n: 'headcount', l: 'Target headcount', t: 'number', min: 0, req: true }, { n: 'budget', l: 'Annual budget (₹)', t: 'number', min: 0, req: true }]}
          onSubmit={(v) => act(() => put(`/talent/workforce/${encodeURIComponent(dlg.dept)}`, { headcount: Number(v.headcount), budget: Number(v.budget) }), 'Plan saved')} />
      )}
    </>
  );
}
