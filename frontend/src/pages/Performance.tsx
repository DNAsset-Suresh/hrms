import { useState } from 'react';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { Async, Card, Confirm, FormModal, Kpi, Modal, PageHead, Pill, Table, Tabs } from '../components/ui';
import { del, patch, post } from '../services/api';

const STEPS = ['Draft', 'Goals submitted', 'Self-assessed', 'Reviewed'];

function Steps({ status }: { status: string }) {
  const i = STEPS.indexOf(status);
  return <div className="inline" aria-label={`Appraisal status: ${status}`}>{STEPS.map((s, k) => <Pill key={s} kind={k < i ? 'good' : k === i ? 'info' : 'muted'}>{s}</Pill>)}</div>;
}

/** One employee's goals for the current cycle. `mode` decides which fields are editable. */
function Goals({ employeeId, mode }: { employeeId?: string; mode: 'self' | 'manager' | 'view' }) {
  const q = useGet<any>(`/performance${employeeId ? `?employeeId=${employeeId}` : ''}`);
  const act = useAction();
  const me = useMe();
  const [dlg, open, close] = useDialog<any>();
  return (
    <Async q={q}>
      {(d) => {
        const st = d.appraisal?.status || 'Draft';
        const draft = st === 'Draft';
        return (
          <Card title={`Goals · ${d.cycle}`} actions={<Steps status={st} />}>
            <Table rows={d.goals} empty="No goals yet." cols={[
              { h: 'Goal', f: (g: any) => <><b>{g.title}</b><div className="sm muted">{g.measure}</div></> },
              { h: 'Weight', f: (g: any) => `${g.weight}%`, num: true },
              { h: 'Progress', f: (g: any) => `${g.progress}%`, num: true },
              { h: 'Self', f: (g: any) => (g.selfRating ? `${g.selfRating}/5` : '—'), num: true },
              { h: 'Manager', f: (g: any) => (g.mgrRating ? `${g.mgrRating}/5` : '—'), num: true },
              {
                h: '',
                f: (g: any) => (
                  <div className="inline">
                    {mode === 'self' && draft && <><button className="btn sm ghost" onClick={() => open({ kind: 'goal', g })}>Edit</button><button className="btn sm ghost" onClick={() => act(() => del(`/performance/goals/${g._id}`), 'Goal removed')}>Remove</button></>}
                    {mode === 'self' && st === 'Goals submitted' && <button className="btn sm" onClick={() => open({ kind: 'self', g })}>Self-assess</button>}
                    {mode === 'self' && (draft || st === 'Goals submitted') && <button className="btn sm ghost" onClick={() => open({ kind: 'progress', g })}>Progress</button>}
                    {mode === 'manager' && st === 'Self-assessed' && <button className="btn sm" onClick={() => open({ kind: 'mgr', g })}>Rate</button>}
                  </div>
                ),
              },
            ]} />
            <p className="sm muted">Total weight {d.totalWeight}% (must be exactly 100% to submit). {d.appraisal?.overallRating != null && <b>Overall rating {d.appraisal.overallRating}/5.</b>} {d.appraisal?.managerComment && <>Manager: {d.appraisal.managerComment}</>}</p>
            <div className="inline">
              {mode === 'self' && draft && <><button className="btn" onClick={() => open({ kind: 'goal' })}>Add goal</button><button className="btn primary" onClick={() => act(() => post('/performance/submit-goals'), 'Goals submitted')}>Submit goals</button></>}
              {mode === 'self' && st === 'Goals submitted' && <button className="btn primary" onClick={() => act(() => post('/performance/submit-self'), 'Self-assessment submitted')}>Submit self-assessment</button>}
              {mode === 'manager' && st === 'Self-assessed' && <button className="btn primary" onClick={() => open({ kind: 'review' })}>Complete review</button>}
              {me.user.role === 'hr' && employeeId && st !== 'Draft' && employeeId !== me.employee?.id && <button className="btn ghost" onClick={() => open({ kind: 'reopen' })}>Reopen to draft</button>}
            </div>
            {dlg?.kind === 'goal' && (
              <FormModal title={dlg.g ? 'Edit goal' : 'Add goal'} onClose={close} initial={dlg.g ? { title: dlg.g.title, measure: dlg.g.measure, weight: dlg.g.weight } : { weight: Math.max(1, 100 - d.totalWeight) }}
                fields={[{ n: 'title', l: 'Goal', req: true }, { n: 'measure', l: 'How it will be measured', t: 'textarea' }, { n: 'weight', l: 'Weight (%)', t: 'number', min: 1, max: 100, req: true }]}
                onSubmit={(v) => act(() => (dlg.g ? patch(`/performance/goals/${dlg.g._id}`, { ...v, weight: Number(v.weight) }) : post('/performance/goals', { ...v, weight: Number(v.weight) })), 'Goal saved')} />
            )}
            {dlg?.kind === 'progress' && (
              <FormModal title="Update progress" onClose={close} initial={{ progress: dlg.g.progress, evidence: dlg.g.evidence }}
                fields={[{ n: 'progress', l: 'Progress (%)', t: 'number', min: 0, max: 100, req: true }, { n: 'evidence', l: 'Evidence / notes', t: 'textarea' }]}
                onSubmit={(v) => act(() => patch(`/performance/goals/${dlg.g._id}`, { progress: Number(v.progress), evidence: v.evidence }), 'Progress saved')} />
            )}
            {dlg?.kind === 'self' && (
              <FormModal title={`Self-assessment: ${dlg.g.title}`} onClose={close} initial={{ selfRating: String(dlg.g.selfRating || 3), selfNote: dlg.g.selfNote }}
                fields={[{ n: 'selfRating', l: 'Rating', t: 'select', o: ['1', '2', '3', '4', '5'] }, { n: 'selfNote', l: 'Comments', t: 'textarea' }]}
                onSubmit={(v) => act(() => patch(`/performance/goals/${dlg.g._id}`, { selfRating: Number(v.selfRating), selfNote: v.selfNote }), 'Saved')} />
            )}
            {dlg?.kind === 'mgr' && (
              <FormModal title={`Rate: ${dlg.g.title}`} onClose={close} initial={{ mgrRating: String(dlg.g.mgrRating || 3), mgrNote: dlg.g.mgrNote }}
                intro={<p className="sm">Self-rating {dlg.g.selfRating}/5. {dlg.g.selfNote}</p>}
                fields={[{ n: 'mgrRating', l: 'Rating', t: 'select', o: ['1', '2', '3', '4', '5'] }, { n: 'mgrNote', l: 'Comments', t: 'textarea' }]}
                onSubmit={(v) => act(() => patch(`/performance/goals/${dlg.g._id}`, { mgrRating: Number(v.mgrRating), mgrNote: v.mgrNote }), 'Rating saved')} />
            )}
            {dlg?.kind === 'review' && (
              <FormModal title="Complete review" ok="Complete review" onClose={close} intro={<p>The overall rating is the weighted average of your goal ratings.</p>}
                fields={[{ n: 'comment', l: 'Overall comment', t: 'textarea' }]}
                onSubmit={(v) => act(() => post('/performance/review', { employeeId, comment: v.comment }), 'Review completed')} />
            )}
            {dlg?.kind === 'reopen' && <Confirm title="Reopen appraisal" message="Returns this appraisal to Draft so goals can be edited again. Existing ratings are kept." onClose={close} onConfirm={() => act(() => post('/performance/reopen', { employeeId }), 'Reopened')} />}
          </Card>
        );
      }}
    </Async>
  );
}

function Team() {
  const me = useMe();
  const q = useGet<any>('/performance/report');
  const [sel, setSel] = useState<any>(null);
  return (
    <Async q={q}>
      {(d) => {
        const done = d.rows.filter((r: any) => r.status === 'Reviewed').length;
        return (
          <>
            <div className="kpis">
              <Kpi label="People" value={d.rows.length} />
              <Kpi label="Goals submitted" value={d.rows.filter((r: any) => r.status !== 'Draft').length} />
              <Kpi label="Awaiting review" value={d.rows.filter((r: any) => r.status === 'Self-assessed').length} />
              <Kpi label="Reviewed" value={done} />
            </div>
            <Card title={`Cycle ${d.cycle}`}>
              <Table rows={d.rows.filter((r: any) => r.employeeId !== me.employee?.id)} cols={[{ h: 'Employee', f: (r: any) => <>{r.name} <span className="muted sm">{r.code}</span></> }, { h: 'Department', k: 'dept' }, { h: 'Goals', k: 'goals', num: true }, { h: 'Weight', f: (r: any) => `${r.totalWeight}%`, num: true }, { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> }, { h: 'Rating', f: (r: any) => r.overallRating ?? '—', num: true }, { h: '', f: (r: any) => <button type="button" className="btn sm" onClick={() => setSel(r)}>Open</button> }]} />
            </Card>
            {sel && (
              <Modal title={`Performance · ${sel.name}${sel.code ? ` (${sel.code})` : ''}`} wide onClose={() => setSel(null)}>
                <Goals employeeId={sel.employeeId} mode="manager" />
              </Modal>
            )}
          </>
        );
      }}
    </Async>
  );
}

export function Performance() {
  const me = useMe();
  const tabs: ['mine' | 'team', string][] = [];
  if (me.employee) tabs.push(['mine', 'My goals']);
  if (me.user.role !== 'employee') tabs.push(['team', me.user.role === 'hr' ? 'All reviews' : 'My team']);
  const [tab, setTab] = useState(tabs[0][0]);
  return (
    <>
      <PageHead title="Performance" />
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'mine' && <Goals mode="self" />}
      {tab === 'team' && <Team />}
    </>
  );
}
