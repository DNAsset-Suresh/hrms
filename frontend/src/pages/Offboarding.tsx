import { useState } from 'react';
import {
  Async,
  Card,
  Confirm,
  Empty,
  FormModal,
  Kpi,
  PageHead,
  Pill,
  Table,
  Tabs,
  useToast,
} from '../components/ui';
import { ExitDetailModal } from '../features/offboarding/ExitDetailModal';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useEmployeeOptions } from '../hooks/options';
import { download, post, del, uploadFile } from '../services/api';
import { addDaysIso, fdate, todayIST } from '../services/format';

function statusTone(s?: string): 'good' | 'warn' | 'bad' | 'info' | undefined {
  if (!s) return undefined;
  if (['Approved', 'Closed', 'Settled'].includes(s)) return 'good';
  if (['Rejected', 'Cancelled', 'Withdrawn'].includes(s)) return 'bad';
  if (['Pending', 'Initiated', 'Clearance Pending', 'F&F Pending', 'Notice Period', 'Submitted'].includes(s)) return 'warn';
  if (['Ready to Close'].includes(s)) return 'info';
  return undefined;
}

export function Offboarding() {
  const me = useMe();
  const hr = me.user.role === 'hr';
  const toast = useToast();
  const q = useGet<any>('/exits');
  const settings = useGet<any>('/admin/settings');
  const emps = useEmployeeOptions(hr);
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const [tab, setTab] = useState<'open' | 'closed' | 'cancelled'>('open');
  const [search, setSearch] = useState('');
  const [processFilter, setProcessFilter] = useState('');
  const [approvalFilter, setApprovalFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');

  const notice = settings.data?.noticeDays ?? 60;

  const exportCsv = async () => {
    try {
      await download('/exits/export', 'offboarding-separations.csv');
    } catch (e: any) {
      toast(e?.message || 'Could not export separations');
    }
  };

  return (
    <>
      <PageHead
        title="Offboarding"
        actions={
          <div className="inline">
            {hr && (
              <button type="button" className="btn" onClick={exportCsv}>
                Export CSV
              </button>
            )}
            {me.employee && (
              <button type="button" className="btn" onClick={() => open({ kind: 'resign' })}>
                Resign
              </button>
            )}
            {hr && (
              <button type="button" className="btn primary" onClick={() => open({ kind: 'initiate' })}>
                Initiate separation
              </button>
            )}
          </div>
        }
      />

      <Async q={q}>
        {(d) => {
          const sum = d.summary || {
            total: d.items.length,
            inProgress: 0,
            pendingApproval: 0,
            pendingClearance: 0,
            ffPending: 0,
            closed: 0,
          };

          const allItems: any[] = d.items || [];
          const isCancelledItem = (x: any) => x.processStatus === 'Cancelled' || ['Withdrawn', 'Rejected'].includes(x.status);
          const isClosedItem = (x: any) => !isCancelledItem(x) && (x.processStatus === 'Closed' || x.status === 'Settled');
          const cancelledCount = allItems.filter(isCancelledItem).length;
          const tabFiltered = allItems.filter((x) => {
            if (tab === 'cancelled') return isCancelledItem(x);
            if (tab === 'closed') return isClosedItem(x);
            return !isCancelledItem(x) && !isClosedItem(x);
          });

          const rows = tabFiltered.filter((x) => {
            if (processFilter && x.processStatus !== processFilter) return false;
            if (approvalFilter && x.approvalStatus !== approvalFilter) return false;
            if (typeFilter && x.type !== typeFilter) return false;
            if (search.trim()) {
              const s = search.trim().toLowerCase();
              const hit =
                x.code?.toLowerCase().includes(s) ||
                x.employeeId?.name?.toLowerCase().includes(s) ||
                x.employeeId?.code?.toLowerCase().includes(s) ||
                x.employeeId?.dept?.toLowerCase().includes(s);
              if (!hit) return false;
            }
            return true;
          });

          return (
            <div className="stack">
              <div className="kpis kpis-6">
                <Kpi label="Total Separations" value={sum.total} />
                <Kpi label="In Progress" value={sum.inProgress} />
                <Kpi label="Pending Approval" value={sum.pendingApproval} />
                <Kpi label="Pending Clearance" value={sum.pendingClearance} />
                <Kpi label="F&F Pending" value={sum.ffPending} />
                <Kpi label="Closed" value={sum.closed} />
              </div>

              <Tabs
                tabs={[
                  ['open', 'In progress'],
                  ['closed', 'Closed'],
                  ['cancelled', `Cancelled${cancelledCount ? ` (${cancelledCount})` : ''}`],
                ]}
                value={tab}
                onChange={setTab}
              />

              <div className="filters">
                <input
                  type="search"
                  placeholder="Search code, employee, dept…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select aria-label="Filter by process status" value={processFilter} onChange={(e) => setProcessFilter(e.target.value)}>
                  <option value="">All process statuses</option>
                  {['Initiated', 'Notice Period', 'Clearance Pending', 'F&F Pending', 'Ready to Close', 'Closed', 'Cancelled'].map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <select aria-label="Filter by approval status" value={approvalFilter} onChange={(e) => setApprovalFilter(e.target.value)}>
                  <option value="">All approval statuses</option>
                  {['Pending', 'Approved', 'Rejected'].map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <select aria-label="Filter by separation type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                  <option value="">All types</option>
                  {['Resignation', 'Termination', 'Retirement', 'Contract End', 'Absconding'].map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              {!rows.length ? (
                <Empty>
                  {tab === 'open'
                    ? 'No separations match the current filters.'
                    : tab === 'cancelled'
                      ? 'No cancelled separations match the current filters.'
                      : 'No closed separations match the current filters.'}
                </Empty>
              ) : (
                <Card title="Separations">
                  <Table
                    rows={rows}
                    keyOf={(x: any) => x._id}
                    cols={[
                      {
                        h: 'Code',
                        f: (x: any) => (
                          <button type="button" className="link" onClick={() => open({ kind: 'view', id: x._id })}>
                            {x.code}
                          </button>
                        ),
                      },
                      {
                        h: 'Employee',
                        f: (x: any) => (
                          <>
                            {x.employeeId?.name} <span className="muted sm">{x.employeeId?.code} · {x.employeeId?.dept}</span>
                          </>
                        ),
                      },
                      { h: 'Type', k: 'type' },
                      { h: 'Initiated', f: (x: any) => fdate(x.submittedOn) },
                      { h: 'Last day', f: (x: any) => fdate(x.actualLwd || x.lwd || x.proposedLwd) },
                      {
                        h: 'Clearance',
                        f: (x: any) => `${(x.tasks || []).filter((t: any) => t.doneAt || t.status === 'Completed').length}/${(x.tasks || []).length}`,
                      },
                      { h: 'Approval', f: (x: any) => <Pill kind={statusTone(x.approvalStatus)}>{x.approvalStatus}</Pill> },
                      { h: 'Process', f: (x: any) => <Pill kind={statusTone(x.processStatus)}>{x.processStatus}</Pill> },
                      {
                        h: '',
                        f: (x: any) => (
                          <div className="inline">
                            <button type="button" className="btn sm" onClick={() => open({ kind: 'view', id: x._id })}>
                              Open
                            </button>
                            {String(x.employeeId?._id) === me.employee?.id && x.status === 'Submitted' && (
                              <button type="button" className="btn sm ghost" onClick={() => open({ kind: 'withdraw', id: x._id })}>
                                Withdraw
                              </button>
                            )}
                            {hr && String(x.employeeId?._id) !== me.employee?.id && isCancelledItem(x) && (
                              <button type="button" className="btn sm danger" onClick={() => open({ kind: 'delete', id: x._id, code: x.code })}>
                                Delete
                              </button>
                            )}
                          </div>
                        ),
                      },
                    ]}
                  />
                </Card>
              )}
            </div>
          );
        }}
      </Async>

      {dlg?.kind === 'view' && <ExitDetailModal id={dlg.id} onClose={close} />}

      {dlg?.kind === 'resign' && (
        <FormModal
          title="Submit resignation"
          ok="Submit resignation"
          onClose={close}
          initial={{ proposedLwd: addDaysIso(todayIST(), notice) }}
          intro={
            <p>
              Your manager and HR will review this request. Policy last working day is {fdate(addDaysIso(todayIST(), notice))} ({notice} days). A shorter notice may be recovered in F&F settlement unless waived.
            </p>
          }
          fields={[
            { n: 'proposedLwd', l: 'Proposed last working day', t: 'date', min: todayIST(), req: true },
            { n: 'reason', l: 'Reason', t: 'textarea', req: true },
            { n: 'remarks', l: 'Additional remarks', t: 'textarea' },
            { n: 'file', l: 'Supporting document (PDF/JPG/PNG)', t: 'file', accept: '.pdf,.jpg,.jpeg,.png' },
          ]}
          onSubmit={async (v) => {
            const fid = v.file ? await uploadFile(v.file, 'exit') : undefined;
            await act(
              () =>
                post('/exits/resign', {
                  proposedLwd: v.proposedLwd,
                  reason: v.reason,
                  remarks: v.remarks,
                  ...(fid ? { supportingFileIds: [fid] } : {}),
                }),
              'Resignation submitted',
            );
          }}
        />
      )}

      {dlg?.kind === 'initiate' && (
        <FormModal
          title="Initiate separation"
          onClose={close}
          initial={{
            type: 'Termination',
            initiationDate: todayIST(),
            noticeDays: notice,
            lwd: addDaysIso(todayIST(), notice),
          }}
          fields={[
            {
              n: 'employeeId',
              l: 'Employee',
              t: 'select',
              o: emps.opts('Choose…').filter(([id]) => id !== me.employee?.id),
              req: true,
            },
            {
              n: 'type',
              l: 'Separation type',
              t: 'select',
              o: ['Resignation', 'Termination', 'Retirement', 'Contract End', 'Absconding'],
              req: true,
            },
            { n: 'initiationDate', l: 'Initiation date', t: 'date', req: true },
            { n: 'noticeDays', l: 'Notice period (days)', t: 'number', min: 0, max: 365 },
            { n: 'lwd', l: 'Last working day', t: 'date', req: true },
            { n: 'noticeWaived', l: 'Notice', t: 'checkbox', help: 'Waive notice shortfall recovery' },
            { n: 'reason', l: 'Reason', t: 'textarea', req: true },
            { n: 'remarks', l: 'Additional remarks', t: 'textarea' },
            { n: 'file', l: 'Supporting document (PDF/JPG/PNG)', t: 'file', accept: '.pdf,.jpg,.jpeg,.png' },
          ]}
          onSubmit={async (v) => {
            const fid = v.file ? await uploadFile(v.file, 'exit') : undefined;
            await act(
              () =>
                post('/exits', {
                  employeeId: v.employeeId,
                  type: v.type,
                  initiationDate: v.initiationDate,
                  noticeDays: Number(v.noticeDays) || 0,
                  lwd: v.lwd,
                  noticeWaived: !!v.noticeWaived,
                  reason: v.reason,
                  remarks: v.remarks,
                  ...(fid ? { supportingFileIds: [fid] } : {}),
                }),
              'Separation initiated',
            );
          }}
        />
      )}

      {dlg?.kind === 'withdraw' && (
        <Confirm
          title="Withdraw resignation"
          message="Withdraw your resignation? This is only possible before an approval decision."
          onClose={close}
          onConfirm={() => act(() => post(`/exits/${dlg.id}/withdraw`), 'Resignation withdrawn')}
        />
      )}

      {dlg?.kind === 'delete' && (
        <Confirm
          title={`Delete separation ${dlg.code}?`}
          danger
          ok="Delete record"
          message="This permanently removes the cancelled separation record from Offboarding. Employee profile and audit logs remain preserved."
          onClose={close}
          onConfirm={() => act(() => del(`/exits/${dlg.id}`), 'Separation record deleted')}
        />
      )}
    </>
  );
}
