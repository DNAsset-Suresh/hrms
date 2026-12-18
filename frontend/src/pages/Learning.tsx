import { useState } from 'react';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useEmployeeOptions } from '../hooks/options';
import { Async, Card, Confirm, FormModal, Kpi, KV, Modal, PageHead, Pill, Table, Tabs, useToast } from '../components/ui';
import { del, patch, post } from '../services/api';
import { fdate } from '../services/format';

function ViewCourse({ course, hr, onClose }: { course: any; hr: boolean; onClose: () => void }) {
  const q = useGet<any>(`/learning/courses/${course._id}`);
  return (
    <Modal title={`Course: ${course.title}`} wide onClose={onClose}>
      <Async q={q}>
        {(d) => (
          <div className="stack">
            <KV
              rows={[
                ['Title', d.title],
                ['Category', d.category],
                ['Delivery mode', d.mode],
                ['Duration', `${d.hours} h`],
                ['Mandatory', d.mandatory ? <Pill kind="warn">Mandatory</Pill> : 'Optional'],
                ...(hr ? [['Enrolled / Completed', `${course.stats?.enrolled ?? d.enrollments?.length ?? 0} enrolled · ${course.stats?.completed ?? 0} completed`] as [string, string]] : []),
              ]}
            />
            {hr && d.enrollments?.length > 0 && (
              <Table
                rows={d.enrollments}
                cols={[
                  { h: 'Employee', f: (e: any) => <>{e.employee?.name || '—'} <span className="sm muted">{e.employee?.code || ''}</span></> },
                  { h: 'Department', f: (e: any) => e.employee?.dept || '—' },
                  { h: 'Status', f: (e: any) => <Pill kind={e.status === 'Completed' ? 'good' : 'info'}>{e.status}</Pill> },
                  { h: 'Completed on', f: (e: any) => (e.completedOn ? fdate(e.completedOn) : '—') },
                ]}
              />
            )}
            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={onClose}>Close</button>
            </div>
          </div>
        )}
      </Async>
    </Modal>
  );
}

function Assign({ course, onClose }: { course: any; onClose: () => void }) {
  const emps = useEmployeeOptions();
  const act = useAction();
  const toast = useToast();
  const [sel, setSel] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const list = emps.items.filter((e) => `${e.name} ${e.code} ${e.dept}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Modal title={`Assign: ${course.title}`} onClose={onClose}>
      <div className="fld"><label htmlFor="as-f">Filter</label><input id="as-f" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Name, code or department" /></div>
      <div className="inline"><button className="btn sm ghost" onClick={() => setSel(list.map((e) => e.id))}>Select all shown</button><button className="btn sm ghost" onClick={() => setSel([])}>Clear</button><span className="sm muted">{sel.length} selected</span></div>
      <div style={{ maxHeight: 300, overflow: 'auto' }}>
        {list.map((e) => (
          <label key={e.id} className="check"><input type="checkbox" checked={sel.includes(e.id)} onChange={(x) => setSel(x.target.checked ? [...sel, e.id] : sel.filter((i) => i !== e.id))} /><span className="t">{e.name} <span className="muted sm">{e.code} · {e.dept}</span></span></label>
        ))}
      </div>
      <div className="dlg-actions">
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!sel.length} onClick={async () => { const r: any = await act(() => post(`/learning/courses/${course._id}/assign`, { employeeIds: sel })); toast(`${r.newlyAssigned} assigned, ${r.alreadyEnrolled} already enrolled`); onClose(); }}>Assign</button>
      </div>
    </Modal>
  );
}

function Compliance() {
  const q = useGet<any>('/learning/compliance');
  return (
    <Async q={q}>
      {(d) => (
        <>
          <div className="kpis"><Kpi label="Mandatory completion" value={`${d.completionPct}%`} sub={d.denominator} /><Kpi label="Mandatory courses" value={d.courses.length} /><Kpi label="People" value={d.rows.length} /></div>
          <Card title="By employee">
            <Table rows={d.rows} cols={[{ h: 'Employee', f: (r: any) => <>{r.name} <span className="muted sm">{r.code}</span></> }, { h: 'Department', k: 'dept' }, { h: 'Assigned', f: (r: any) => `${r.assigned} / ${r.required}`, num: true }, { h: 'Completed', f: (r: any) => `${r.completed} / ${r.required}`, num: true }, { h: '', f: (r: any) => <Pill kind={r.completed >= r.required ? 'good' : 'warn'}>{r.completed >= r.required ? 'Compliant' : 'Pending'}</Pill> }]} />
          </Card>
        </>
      )}
    </Async>
  );
}

export function Learning() {
  const me = useMe();
  const hr = me.user.role === 'hr';
  const tabs: ['catalog' | 'compliance', string][] = [['catalog', 'Courses']];
  if (me.user.role !== 'employee') tabs.push(['compliance', 'Mandatory compliance']);
  const [tab, setTab] = useState<'catalog' | 'compliance'>('catalog');
  const q = useGet<any>('/learning/courses');
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  return (
    <>
      <PageHead title="Learning" actions={hr && <button className="btn primary" onClick={() => open({ kind: 'new' })}>Add course</button>} />
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'catalog' && (
        <Card title="Course catalogue">
          <Async q={q}>
            {(d) => (
              <Table rows={d.items} empty="No courses yet." cols={[
                { h: 'Course', f: (r: any) => <><b>{r.title}</b> {r.mandatory && <Pill kind="warn">Mandatory</Pill>}<div className="sm muted">{r.category} · {r.mode} · {r.hours} h</div></> },
                ...(hr ? [{ h: 'Completed', f: (r: any) => `${r.stats.completed} / ${r.stats.enrolled}`, num: true }] : []),
                { h: 'My status', f: (r: any) => (r.my ? <><Pill>{r.my.status}</Pill>{r.my.completedOn && <div className="sm muted">{fdate(r.my.completedOn)}</div>}</> : '—') },
                {
                  h: 'Actions',
                  f: (r: any) => (
                    <div className="inline">
                      <button type="button" className="btn sm" onClick={() => open({ kind: 'view', course: r })}>View</button>
                      {me.employee && !r.my && <button type="button" className="btn sm" onClick={() => act(() => post(`/learning/courses/${r._id}/enroll`), 'Enrolled')}>Enrol</button>}
                      {r.my?.status === 'Enrolled' && <button type="button" className="btn sm" onClick={() => act(() => post(`/learning/enrollments/${r.my._id}/complete`), 'Marked complete')}>Mark complete</button>}
                      {hr && (
                        <>
                          <button type="button" className="btn sm" onClick={() => open({ kind: 'edit', course: r })}>Edit</button>
                          <button type="button" className="btn sm ghost" onClick={() => open({ kind: 'assign', course: r })}>Assign</button>
                          <button type="button" className="btn sm ghost" onClick={() => open({ kind: 'delete', course: r })}>Delete</button>
                        </>
                      )}
                    </div>
                  ),
                },
              ]} />
            )}
          </Async>
        </Card>
      )}
      {tab === 'compliance' && <Compliance />}
      {dlg?.kind === 'new' && (
        <FormModal title="Add course" onClose={close} initial={{ hours: 1 }}
          fields={[{ n: 'title', l: 'Title', req: true }, { n: 'category', l: 'Category', t: 'select', o: ['Compliance', 'Technical', 'Leadership', 'Soft skills', 'Product', 'Safety'] }, { n: 'mode', l: 'Mode', t: 'select', o: ['E-learning', 'Instructor-led', 'Workshop', 'Blended'] }, { n: 'hours', l: 'Hours', t: 'number', min: 0.5, step: 0.5, req: true }, { n: 'mandatory', l: 'Mandatory', t: 'checkbox', help: 'Assign to every current and future employee' }]}
          onSubmit={(v) => act(() => post('/learning/courses', { ...v, hours: Number(v.hours), mandatory: !!v.mandatory }), 'Course added')} />
      )}
      {dlg?.kind === 'edit' && (
        <FormModal title={`Edit course: ${dlg.course.title}`} onClose={close}
          initial={{ title: dlg.course.title, category: dlg.course.category, mode: dlg.course.mode, hours: dlg.course.hours, mandatory: !!dlg.course.mandatory }}
          fields={[{ n: 'title', l: 'Title', req: true }, { n: 'category', l: 'Category', t: 'select', o: ['Compliance', 'Technical', 'Leadership', 'Soft skills', 'Product', 'Safety'] }, { n: 'mode', l: 'Mode', t: 'select', o: ['E-learning', 'Instructor-led', 'Workshop', 'Blended'] }, { n: 'hours', l: 'Hours', t: 'number', min: 0.5, step: 0.5, req: true }, { n: 'mandatory', l: 'Mandatory', t: 'checkbox', help: 'Assign to every current and future employee' }]}
          onSubmit={(v) => act(() => patch(`/learning/courses/${dlg.course._id}`, { ...v, hours: Number(v.hours), mandatory: !!v.mandatory }), 'Course updated')} />
      )}
      {dlg?.kind === 'view' && <ViewCourse course={dlg.course} hr={hr} onClose={close} />}
      {dlg?.kind === 'assign' && <Assign course={dlg.course} onClose={close} />}
      {dlg?.kind === 'delete' && (
        <Confirm
          title="Delete course?"
          message={`Permanently delete "${dlg.course.title}" and remove its enrollment records?`}
          ok="Delete course"
          danger
          onClose={close}
          onConfirm={() => act(() => del(`/learning/courses/${dlg.course._id}`), 'Course deleted')}
        />
      )}
    </>
  );
}
