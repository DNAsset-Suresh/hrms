import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth, useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { Async, Card, FormModal, KV, PageHead, Pill, useToast } from '../components/ui';
import { patch, post, put } from '../services/api';
import { fdate, inr, ROLE_LABEL } from '../services/format';
import { Balances } from '../features/leave/LeaveBalances';

export function MyWorkspace() {
  const me = useMe();
  const { refresh } = useAuth();
  const q = useGet<any>(me.employee ? '/employees/me' : null);
  const exits = useGet<any>(me.employee ? '/exits' : null);
  const policies = useGet<any>(me.employee ? '/admin/policies' : null);
  const act = useAction();
  const toast = useToast();
  const [dlg, open, close] = useDialog<string>();
  const [ids, setIds] = useState<any>(null);
  const settings = useGet<any>('/admin/settings');
  return (
    <>
      <PageHead title="My workspace" actions={<button className="btn" onClick={() => open('password')}>Change password</button>} />
      {!me.employee && <div className="alert info"><b>No employee record is linked to this account.</b><span>This is an administrator-only login (for example the first HR account created by the bootstrap script). Create your own employee record in Employees if you also need payslips, leave and attendance.</span></div>}
      {me.employee && <Async q={q}>
        {(e) => (
          <div className="grid">
            <Card title="Profile" actions={<button className="btn sm" onClick={() => open('profile')}>Update contact</button>}>
              <KV rows={[['Employee ID', <span className="mono" key="c">{e.code}</span>], ['Name', e.name], ['Designation', e.designation], ['Department', e.dept], ['Manager', e.manager?.name], ['Role', ROLE_LABEL[e.role]], ['Email', e.email], ['Mobile', e.phone], ['Joined', fdate(e.doj)], ['Date of birth', fdate(e.dob)], ['Address', e.address], ['Status', <Pill key="s">{e.status}</Pill>]]} />
            </Card>
            <Card title="Pay and statutory details" actions={<button className="btn sm" onClick={() => open('bank')}>Update bank details</button>}>
              <KV rows={[['Annual CTC', inr(e.ctcPaise)], ['PAN', ids?.pan ?? e.pan], ['UAN', ids?.uan ?? e.uan], ['ESI IP', ids?.esic ?? e.esic], ['Bank account', ids?.bankAccount ?? e.bankAccount], ['IFSC', e.ifsc]]} />
              <span>
                <button
                  type="button"
                  className="btn sm"
                  onClick={async () => {
                    if (ids) setIds(null);
                    else setIds(await act(() => post(`/employees/${e.id}/reveal`)));
                  }}
                >
                  {ids ? 'Hide numbers' : 'Show full numbers'}
                </button>
              </span>
              <div className="row"><Link className="btn sm" to="/payroll">My payslips</Link><Link className="btn sm" to="/compensation">My compensation</Link></div>
            </Card>
            <Card title="Leave balance"><Balances /><Link className="btn sm" to="/leave">Apply or view requests</Link></Card>
            <Card title="HR Policies & Acknowledgements">
              <Async q={policies}>
                {(pd) =>
                  !pd.items?.length ? (
                    <p className="sm muted">No active HR policies published.</p>
                  ) : (
                    <div style={{ display: 'grid', gap: 10 }}>
                      {pd.items.map((p: any) => (
                        <div key={p.id} style={{ borderBottom: '1px solid var(--line)', paddingBottom: 8, display: 'grid', gap: 4 }}>
                          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                            <strong>{p.title} <span className="sm muted">v{p.version}</span></strong>
                            <Pill>{p.acknowledgedByMe ? 'Acknowledged' : p.requiresAcknowledgement ? 'Pending' : 'Info'}</Pill>
                          </div>
                          {p.summary && <p className="sm muted" style={{ margin: 0 }}>{p.summary}</p>}
                          {p.content && (
                            <details>
                              <summary className="sm" style={{ cursor: 'pointer' }}>Read full policy</summary>
                              <div className="sm" style={{ whiteSpace: 'pre-wrap', marginTop: 6, padding: 8, borderRadius: 6, background: 'var(--sunk)' }}>
                                {p.content}
                              </div>
                            </details>
                          )}
                          {p.requiresAcknowledgement && !p.acknowledgedByMe && (
                            <div>
                              <button
                                type="button"
                                className="btn sm primary"
                                onClick={async () => {
                                  try {
                                    await act(() => post(`/admin/policies/${p.id}/acknowledge`), 'Policy acknowledged');
                                  } catch (err: any) {
                                    toast(err?.message || 'Could not acknowledge policy.');
                                  }
                                }}
                              >
                                Acknowledge Policy
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )
                }
              </Async>
            </Card>
            <Card title="Separation">
              <Async q={exits}>
                {(d) => {
                  const open_ = d.items.find((x: any) => ['Submitted', 'Approved'].includes(x.status));
                  return open_ ? (
                    <>
                      <p>{open_.type} · <Pill>{open_.status}</Pill></p>
                      <p className="sm">Proposed last day {fdate(open_.proposedLwd)}{open_.lwd ? ` · approved last day ${fdate(open_.lwd)}` : ''}</p>
                      {open_.status === 'Submitted' && <span><button className="btn sm" onClick={() => act(() => post(`/exits/${open_._id}/withdraw`), 'Resignation withdrawn')}>Withdraw resignation</button></span>}
                    </>
                  ) : (
                    <>
                      <p className="sm muted">Notice period per policy: {settings.data?.noticeDays ?? '—'} days.</p>
                      <span><button className="btn sm" onClick={() => open('resign')}>Submit resignation</button></span>
                    </>
                  );
                }}
              </Async>
            </Card>
          </div>
        )}
      </Async>}
      {dlg === 'password' && (
        <FormModal title="Change password" onClose={close} ok="Change password"
          fields={[{ n: 'currentPassword', l: 'Current password', t: 'password', req: true }, { n: 'newPassword', l: 'New password', t: 'password', req: true, help: 'At least 10 characters with letters and numbers. Other devices will be signed out.' }, { n: 'confirm', l: 'Confirm new password', t: 'password', req: true }]}
          onSubmit={async (v) => { if (v.newPassword !== v.confirm) throw new Error('Passwords do not match.'); await act(() => post('/auth/password', v), 'Password changed'); await refresh(); }} />
      )}
      {dlg === 'profile' && <FormModal title="Update contact details" onClose={close} initial={{ phone: q.data?.phone, address: q.data?.address }} fields={[{ n: 'phone', l: 'Mobile', ph: '10 digits' }, { n: 'address', l: 'Address', t: 'textarea' }]} onSubmit={(v) => act(() => patch('/employees/me/profile', v), 'Contact details updated')} />}
      {dlg === 'bank' && <FormModal title="Update bank details" onClose={close} intro={<p className="sm muted">For your security, confirm with your password. The change is audited.</p>} fields={[{ n: 'bankAccount', l: 'Account number', req: true }, { n: 'ifsc', l: 'IFSC', req: true }, { n: 'password', l: 'Your password', t: 'password', req: true }]} onSubmit={(v) => act(() => put('/employees/me/bank', v), 'Bank details updated')} />}
      {dlg === 'resign' && <FormModal title="Submit resignation" onClose={close} ok="Submit" fields={[{ n: 'proposedLwd', l: 'Proposed last working day', t: 'date', req: true, help: `Policy notice: ${settings.data?.noticeDays ?? '—'} days. Shortfall may be recovered unless waived by HR.` }, { n: 'reason', l: 'Reason', t: 'textarea', req: true }]} onSubmit={(v) => act(() => post('/exits/resign', v), 'Resignation submitted for approval')} />}
    </>
  );
}
