import { useState } from 'react';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useStorage } from '../hooks/options';
import { Async, Card, Empty, FormModal, Modal, PageHead, Pill, Table } from '../components/ui';
import { ApiError, openFile, post, uploadFile } from '../services/api';
import { fdt } from '../services/format';

const TYPES = ['HR query', 'Payroll query', 'IT', 'Facilities', 'Grievance', 'POSH complaint'];
const MOVES: Record<string, string[]> = { Open: ['In progress', 'Resolved'], 'In progress': ['Resolved', 'Open'], Resolved: ['Closed', 'In progress'], Closed: [] };

function CaseView({ id, canManage, onClose }: { id: string; canManage: boolean; onClose: () => void }) {
  const me = useMe();
  const q = useGet<any>(`/cases/${id}`);
  const act = useAction();
  const [text, setText] = useState('');
  const [priv, setPriv] = useState(false);
  const [err, setErr] = useState('');
  return (
    <Modal title="Case" onClose={onClose} wide>
      <Async q={q}>
        {(k) => {
          const own = String(k.requesterId?._id) === me.employee?.id;
          return (
            <div className="stack">
              <div className="inline"><b>{k.code}</b><Pill>{k.status}</Pill><Pill>{k.priority || 'Medium'}</Pill><span className="sm muted">{k.type}{k.confidential && ' · Confidential'} · {k.requesterId?.name} · {fdt(k.createdAt)}</span></div>
              <h3>{k.subject}</h3>
              <p style={{ whiteSpace: 'pre-wrap' }}>{k.details}</p>
              {k.attachmentFileIds?.map((f: any) => <button key={f._id} className="link" onClick={() => act(() => openFile(f._id))}>📎 {f.filename}</button>)}
              <div>
                {k.notes.length === 0 && <p className="muted">No notes yet.</p>}
                {k.notes.map((n: any) => (
                  <div key={n._id} className={`alert ${n.private ? 'warn' : 'info'}`}>
                    <span className="sm"><b>{n.byName}</b> · {fdt(n.at)}{n.private && ' · Private (HR only)'}</span>
                    <span style={{ whiteSpace: 'pre-wrap' }}>{n.text}</span>
                  </div>
                ))}
              </div>
              {k.status !== 'Closed' && (
                <div className="fld">
                  <label htmlFor="case-note">Add a note</label>
                  <textarea id="case-note" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
                  {canManage && <label className="chk"><input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} /> Private note (not visible to the requester)</label>}
                  {err && <div className="form-err" role="alert">{err}</div>}
                  <div className="inline">
                    <button className="btn" disabled={!text.trim()} onClick={async () => { try { setErr(''); await act(() => post(`/cases/${id}/notes`, { text, private: priv }), 'Note added'); setText(''); setPriv(false); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Could not add note.'); } }}>Add note</button>
                    {canManage && !own && MOVES[k.status].map((s) => <button key={s} className="btn ghost" onClick={() => act(() => post(`/cases/${id}/status`, { status: s }), `Case ${s.toLowerCase()}`)}>Mark {s.toLowerCase()}</button>)}
                  </div>
                </div>
              )}
            </div>
          );
        }}
      </Async>
    </Modal>
  );
}

export function Cases() {
  const me = useMe();
  const [status, setStatus] = useState('');
  const q = useGet<any>(`/cases${status ? `?status=${encodeURIComponent(status)}` : ''}`);
  const storage = useStorage();
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  return (
    <>
      <PageHead
        title="Helpdesk & cases"

        actions={me.employee && <button className="btn primary" onClick={() => open({ kind: 'new' })}>Raise a case</button>}
      />
      <Card title="Cases" actions={<><label className="sr-only" htmlFor="case-st">Status</label><select id="case-st" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{Object.keys(MOVES).map((s) => <option key={s}>{s}</option>)}</select></>}>
        <Async q={q}>
          {(d) => (
            <>
              {!d.canManage && me.user.role === 'hr' && <div className="alert info">You see only your own cases. An administrator can grant you case access in Settings → Accounts.</div>}
              {d.items.length === 0 ? <Empty>No cases.</Empty> : (
                <Table rows={d.items} cols={[{ h: 'Case', f: (r: any) => <button className="link" onClick={() => open({ kind: 'view', id: r._id, canManage: d.canManage })}>{r.code}</button> }, { h: 'Subject', f: (r: any) => <>{r.subject} {r.confidential && <Pill kind="warn">Confidential</Pill>}</> }, { h: 'Type', k: 'type' }, { h: 'Priority', f: (r: any) => <Pill>{r.priority || 'Medium'}</Pill> }, ...(d.canManage ? [{ h: 'Requester', f: (r: any) => r.requesterId?.name }] : []), { h: 'Opened', f: (r: any) => fdt(r.createdAt) }, { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> }]} />
              )}
            </>
          )}
        </Async>
      </Card>
      {dlg?.kind === 'new' && (
        <FormModal title="Raise a case" ok="Submit" onClose={close}
          intro={!storage?.enabled && <div className="alert info">Attachments are off because private file storage is not configured.</div>}
          fields={[{ n: 'type', l: 'Type', t: 'select', o: TYPES }, { n: 'priority', l: 'Priority', t: 'select', o: ['Medium', 'Low', 'High'] }, { n: 'subject', l: 'Subject', req: true }, { n: 'details', l: 'Details', t: 'textarea', req: true }, { n: 'file', l: 'Attachment (PDF, JPG, PNG up to 5 MB)', t: 'file', accept: '.pdf,.jpg,.jpeg,.png', disabled: !storage?.enabled, full: true }]}
          onSubmit={async (v) => { const attachmentFileId = v.file ? await uploadFile(v.file, 'case') : undefined; await act(() => post('/cases', { type: v.type, priority: v.priority || 'Medium', subject: v.subject, details: v.details, attachmentFileId }), 'Case raised'); }} />
      )}
      {dlg?.kind === 'view' && <CaseView id={dlg.id} canManage={dlg.canManage} onClose={close} />}
    </>
  );
}
