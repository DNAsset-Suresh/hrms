import { useState } from 'react';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useEmployeeOptions } from '../hooks/options';
import { Async, Card, Confirm, FormModal, KV, Kpi, Modal, PageHead, Pill, Table } from '../components/ui';
import { del, patch, post } from '../services/api';
import { fdate, inr, todayIST } from '../services/format';

const ASSET_TYPES = ['Laptop', 'Monitor', 'Phone', 'Tablet', 'Headset', 'ID card', 'Other'];

export function Assets() {
  const me = useMe();
  const hr = me.user.role === 'hr';
  const q = useGet<any>('/assets');
  const emps = useEmployeeOptions(hr);
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const [status, setStatus] = useState('');
  return (
    <>
      <PageHead title={hr ? 'Assets' : 'My assets'} desc={hr ? '' : ''} actions={hr && <button className="btn primary" onClick={() => open({ kind: 'new' })}>Add asset</button>} />
      <Async q={q}>
        {(d) => {
          const rows = d.items.filter((a: any) => !status || a.status === status);
          return (
            <>
              {hr && (
                <div className="kpis">
                  {['In stock', 'Assigned', 'Under repair', 'Retired'].map((s) => <Kpi key={s} label={s} value={d.items.filter((a: any) => a.status === s).length} />)}
                </div>
              )}
              <Card title="Register" actions={hr && <><label className="sr-only" htmlFor="as-st">Status</label><select id="as-st" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{['In stock', 'Assigned', 'Under repair', 'Retired'].map((s) => <option key={s}>{s}</option>)}</select></>}>
                <Table rows={rows} empty={hr ? 'No assets registered.' : 'No assets assigned to you.'} cols={[
                  { h: 'Code', f: (a: any) => <span className="mono nowrap">{a.code}</span> },
                  { h: 'Asset', f: (a: any) => <><b>{a.type}</b> {a.model}<div className="sm muted mono">{a.serial}</div></> },
                  ...(hr ? [{ h: 'Value', f: (a: any) => inr(a.valuePaise), num: true }, { h: 'With', f: (a: any) => <span className="nowrap">{a.assignedTo?.name || '—'}</span> }] : [{ h: 'Since', f: (a: any) => <span className="nowrap">{fdate(a.assignedOn)}</span> }]),
                  { h: 'Status', f: (a: any) => <Pill>{a.status}</Pill> },
                  {
                    h: 'Actions',
                    f: (a: any) => (
                      <div className="inline" style={{ flexWrap: 'nowrap', gap: 6 }}>
                        <button type="button" className="btn sm" onClick={() => open({ kind: 'view', a })}>View</button>
                        {hr && (
                          <>
                            <button type="button" className="btn sm" onClick={() => open({ kind: 'edit', a })}>Edit</button>
                            {a.status === 'In stock' && <><button type="button" className="btn sm" onClick={() => open({ kind: 'assign', a })}>Assign</button><button type="button" className="btn sm ghost" onClick={() => act(() => post(`/assets/${a._id}/repair`), 'Sent for repair')}>Repair</button></>}
                            {a.status === 'Assigned' && <button type="button" className="btn sm" onClick={() => open({ kind: 'return', a })}>Return</button>}
                            {a.status === 'Under repair' && <button type="button" className="btn sm" onClick={() => act(() => post(`/assets/${a._id}/repaired`), 'Back in stock')}>Repaired</button>}
                            {(a.status === 'In stock' || a.status === 'Under repair') && <button type="button" className="btn sm ghost" onClick={() => open({ kind: 'retire', a })}>Retire</button>}
                            <button type="button" className="btn sm ghost" onClick={() => open({ kind: 'history', a })}>History</button>
                            <button
                              type="button"
                              className="btn sm danger"
                              disabled={a.status === 'Assigned'}
                              title={a.status === 'Assigned' ? 'Return asset before deleting' : 'Delete asset'}
                              onClick={() => open({ kind: 'delete', a })}
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    ),
                  },
                ]} />
              </Card>
            </>
          );
        }}
      </Async>
      {dlg?.kind === 'view' && (
        <Modal title={`Asset · ${dlg.a.code}`} onClose={close}>
          <KV
            rows={[
              ['Code', <span key="c" className="mono">{dlg.a.code}</span>],
              ['Type', dlg.a.type],
              ['Make & model', dlg.a.model],
              ['Serial number', <span key="s" className="mono">{dlg.a.serial}</span>],
              ['Purchase date', dlg.a.purchaseDate ? fdate(dlg.a.purchaseDate) : '—'],
              ...(hr ? [['Value', inr(dlg.a.valuePaise)] as [string, string]] : []),
              ['Status', <Pill key="st">{dlg.a.status}</Pill>],
              ['Assigned to', dlg.a.assignedTo?.name ? `${dlg.a.assignedTo.name}${dlg.a.assignedTo.code ? ` (${dlg.a.assignedTo.code})` : ''}` : '—'],
              ['Assigned on', dlg.a.assignedOn ? fdate(dlg.a.assignedOn) : '—'],
            ]}
          />
        </Modal>
      )}
      {dlg?.kind === 'new' && (
        <FormModal title="Add asset" onClose={close} initial={{ purchaseDate: todayIST() }}
          fields={[{ n: 'type', l: 'Type', t: 'select', o: ASSET_TYPES }, { n: 'model', l: 'Make and model', req: true }, { n: 'serial', l: 'Serial number', req: true }, { n: 'purchaseDate', l: 'Purchase date', t: 'date', max: todayIST(), req: true }, { n: 'value', l: 'Value (₹)', t: 'number', min: 0, req: true }]}
          onSubmit={(v) => act(() => post('/assets', { ...v, value: Number(v.value) }), 'Asset added')} />
      )}
      {dlg?.kind === 'edit' && (
        <FormModal
          title={`Edit asset · ${dlg.a.code}`}
          onClose={close}
          initial={{
            type: dlg.a.type,
            model: dlg.a.model,
            serial: dlg.a.serial,
            purchaseDate: dlg.a.purchaseDate || todayIST(),
            value: Math.round((dlg.a.valuePaise || 0) / 100),
          }}
          fields={[
            { n: 'type', l: 'Type', t: 'select', o: ASSET_TYPES, req: true },
            { n: 'model', l: 'Make and model', req: true },
            { n: 'serial', l: 'Serial number', req: true },
            { n: 'purchaseDate', l: 'Purchase date', t: 'date', max: todayIST(), req: true },
            { n: 'value', l: 'Value (₹)', t: 'number', min: 0, req: true },
          ]}
          onSubmit={(v) => act(() => patch(`/assets/${dlg.a._id}`, { ...v, value: Number(v.value) }), 'Asset updated')}
        />
      )}
      {dlg?.kind === 'assign' && (
        <FormModal title={`Assign ${dlg.a.code}`} onClose={close}
          fields={[{ n: 'employeeId', l: 'Employee', t: 'select', o: emps.opts('Choose…'), req: true }, { n: 'note', l: 'Note' }]}
          onSubmit={(v) => act(() => post(`/assets/${dlg.a._id}/assign`, v), 'Asset assigned')} />
      )}
      {dlg?.kind === 'return' && (
        <FormModal title={`Return ${dlg.a.code} from ${dlg.a.assignedTo?.name}`} onClose={close}
          intro={<p className="sm muted">Good → back in stock. Damaged → under repair. Lost → retired.</p>}
          fields={[{ n: 'condition', l: 'Condition', t: 'select', o: ['Good', 'Damaged', 'Lost'] }, { n: 'note', l: 'Note' }]}
          onSubmit={(v) => act(() => post(`/assets/${dlg.a._id}/return`, v), 'Return recorded')} />
      )}
      {dlg?.kind === 'retire' && (
        <FormModal title={`Retire ${dlg.a.code}`} ok="Retire" onClose={close} fields={[{ n: 'note', l: 'Reason', req: true }]}
          onSubmit={(v) => act(() => post(`/assets/${dlg.a._id}/retire`, v), 'Asset retired')} />
      )}
      {dlg?.kind === 'history' && (
        <Modal title={`History: ${dlg.a.code}`} onClose={close}>
          <Table rows={[...dlg.a.history].reverse()} cols={[{ h: 'Date', f: (h: any) => fdate(h.on) }, { h: 'Action', k: 'action' }, { h: 'Condition', f: (h: any) => h.condition || '—' }, { h: 'Note', f: (h: any) => h.note || '' }]} />
        </Modal>
      )}
      {dlg?.kind === 'delete' && (
        <Confirm
          title={`Delete asset ${dlg.a.code}?`}
          danger
          ok="Delete asset"
          onClose={close}
          message={`Are you sure you want to permanently delete ${dlg.a.type} ${dlg.a.model} (${dlg.a.serial})?`}
          onConfirm={() => act(() => del(`/assets/${dlg.a._id}`), 'Asset deleted')}
        />
      )}
    </>
  );
}
