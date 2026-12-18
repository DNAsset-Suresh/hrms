import { useState } from 'react';
import {
  Async,
  Card,
  Confirm,
  Empty,
  FormModal,
  KV,
  Modal,
  Pill,
  Progress,
  Table,
  Tabs,
  useToast,
} from '../../components/ui';
import { useMe } from '../../hooks/auth';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { useEmployeeOptions } from '../../hooks/options';
import { del, download, openFile, patch, post, uploadFile } from '../../services/api';
import { fdate, fdt, fmonth, inr } from '../../services/format';

const EXIT_DEPTS = ['IT', 'Manager', 'HR', 'Accounts', 'Asset Management'];
const DOC_TYPES = [
  'Resignation Letter',
  'Termination Letter',
  'Handover Confirmation',
  'Relieving Letter',
  'Experience Certificate',
  'F&F Settlement Statement',
];

function statusTone(s?: string): 'good' | 'warn' | 'bad' | 'info' | undefined {
  if (!s) return undefined;
  if (['Approved', 'Completed', 'Closed', 'Paid', 'Settled'].includes(s)) return 'good';
  if (['Rejected', 'Cancelled', 'Withdrawn'].includes(s)) return 'bad';
  if (['Pending', 'Initiated', 'Clearance Pending', 'F&F Pending', 'Notice Period', 'Submitted'].includes(s)) return 'warn';
  if (['In Progress', 'Ready to Close'].includes(s)) return 'info';
  return undefined;
}

function SettlementTab({
  x,
  hr,
  self,
  onChanged,
}: {
  x: any;
  hr: boolean;
  self: boolean;
  onChanged: () => void;
}) {
  const q = useGet<any>(hr ? `/exits/${x._id}/settlement` : null);
  const act = useAction();
  const toast = useToast();
  const [dlg, open, close] = useDialog<any>();
  const [confirmSettle, setConfirmSettle] = useState(false);

  const downloadPdf = async () => {
    try {
      await download(`/exits/${x._id}/settlement/pdf`, `${x.code}-settlement.pdf`);
    } catch (e: any) {
      toast(e?.message || 'Could not download PDF');
    }
  };

  if (!hr) {
    if (x.processStatus === 'Cancelled' || x.status === 'Withdrawn') {
      return <Empty>This separation was cancelled. Full & Final settlement processing is stopped.</Empty>;
    }
    if (self && x.status === 'Settled' && x.settlement) {
      return (
        <Card
          title="Your Full & Final Settlement"
          actions={
            <button type="button" className="btn sm" onClick={downloadPdf}>
              Download PDF
            </button>
          }
        >
          <KV
            rows={[
              ['Last working day', fdate(x.settlement.lwd)],
              ['Pending salary', inr(x.settlement.salaryPaise || 0)],
              ['Leave encashment', inr(x.settlement.leaveEncashment?.amountPaise || 0)],
              ['Gratuity', inr(x.settlement.gratuity?.amountPaise || 0)],
              ['Net payable', <b key="n">{inr(x.settlement.netPaise || 0)}</b>],
              ['Payment status', <Pill key="p" kind={statusTone(x.settlementPayment?.status)}>{x.settlementPayment?.status || 'Pending'}</Pill>],
              ...(x.settlementPayment?.ref ? [['Payment reference', x.settlementPayment.ref] as [string, string]] : []),
            ]}
          />
        </Card>
      );
    }
    return <Empty>Settlement details will be available once finalized by HR.</Empty>;
  }

  if (x.processStatus === 'Cancelled' || x.status === 'Withdrawn' || x.status === 'Rejected') {
    return <Empty>This separation was cancelled or rejected. Full & Final settlement processing is stopped.</Empty>;
  }

  return (
    <Async q={q}>
      {(s) => {
        const adj = s.adjustments || {};
        return (
          <Card
            title={s.final ? 'Final Settlement (Locked Snapshot)' : 'Full & Final Settlement Preview'}
            actions={
              <div className="inline">
                <Pill kind={s.final ? 'good' : 'warn'}>{s.final ? 'Settled' : 'Preview'}</Pill>
                <button type="button" className="btn sm" onClick={downloadPdf}>
                  Download PDF
                </button>
              </div>
            }
          >
            <Table
              rows={s.salaryMonths || []}
              empty="Salary up to the last working day is already covered by locked payroll."
              cols={[
                { h: 'Month', f: (m: any) => fmonth(m.period) },
                { h: 'Days', f: (m: any) => `${fdate(m.from)} – ${fdate(m.to)}` },
                { h: 'Paid days', k: 'paidDays', num: true },
                { h: 'LOP', k: 'lopDays', num: true },
                { h: 'Gross', f: (m: any) => inr(m.gross), num: true },
                { h: 'Deductions', f: (m: any) => inr(m.total), num: true },
              ]}
            />
            <KV
              rows={[
                ['Last working day', fdate(s.lwd)],
                ['Pending salary', inr(s.salaryPaise || 0)],
                ['Statutory deductions on salary', `− ${inr(s.salaryDeductionsPaise || 0)}`],
                [`Leave encashment (${s.leaveEncashment?.elDays ?? 0} EL days)`, inr(s.leaveEncashment?.amountPaise || 0)],
                [`Gratuity (${s.gratuity?.exactYears ?? 0} yrs${s.gratuity?.eligible ? '' : ', not yet eligible'})`, inr(s.gratuity?.amountPaise || 0)],
                ['Approved unpaid reimbursements', inr(s.reimbursements?.amountPaise || 0)],
                ['Arrears', inr(adj.arrearsPaise || 0)],
                ['Incentives', inr(adj.incentivesPaise || 0)],
                [
                  `Notice shortfall recovery (${s.notice?.shortfallDays ?? 0} of ${s.notice?.requiredDays ?? 0} days${s.notice?.waived ? ', waived' : ''})`,
                  `− ${inr(s.notice?.recoveryPaise || 0)}`,
                ],
                ['Advances & loans recovery', `− ${inr(adj.advancesLoansPaise || 0)}`],
                ['Asset recovery', `− ${inr(adj.assetRecoveryPaise || 0)}`],
                [
                  `Other adjustments${adj.otherAdjustmentsNote ? ` (${adj.otherAdjustmentsNote})` : ''}`,
                  adj.otherAdjustmentsPaise ? inr(adj.otherAdjustmentsPaise) : inr(0),
                ],
                ['Net payable', <b key="n">{inr(s.netPaise || 0)}</b>],
                [
                  'Payment status',
                  <span key="ps" className="inline">
                    <Pill kind={statusTone(x.settlementPayment?.status)}>{x.settlementPayment?.status || 'Pending'}</Pill>
                    {x.settlementPayment?.ref && <span className="sm muted">Ref: {x.settlementPayment.ref}</span>}
                  </span>,
                ],
              ]}
            />
            {s.pendingAssets?.length > 0 && (
              <div className="alert bad">
                <b>Assets still assigned</b>
                {s.pendingAssets.map((a: any) => (
                  <span key={a.id}>
                    {a.code} · {a.type} · {a.serial}
                  </span>
                ))}
              </div>
            )}
            <p className="sm muted">
              {s.ruleNote} Encashment basis: {s.leaveEncashment?.basis}.
            </p>
            {s.final && (
              <p className="sm muted">
                Settled {fdt(s.settledAt)}. This snapshot does not change if statutory rules or salary change later.
              </p>
            )}
            <div className="inline">
              {!s.final && x.status === 'Approved' && (
                <>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() =>
                      open({
                        kind: 'adj',
                        initial: {
                          arrears: Math.round((adj.arrearsPaise || 0) / 100),
                          incentives: Math.round((adj.incentivesPaise || 0) / 100),
                          advances: Math.round((adj.advancesLoansPaise || 0) / 100),
                          assetRecovery: Math.round((adj.assetRecoveryPaise || 0) / 100),
                          other: Math.round((adj.otherAdjustmentsPaise || 0) / 100),
                          otherNote: adj.otherAdjustmentsNote || '',
                        },
                      })
                    }
                  >
                    Edit adjustments
                  </button>
                  <button type="button" className="btn primary" onClick={() => setConfirmSettle(true)}>
                    Approve & complete settlement
                  </button>
                </>
              )}
              {s.final && (
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={() =>
                    open({
                      kind: 'payment',
                      initial: {
                        status: x.settlementPayment?.status || 'Approved',
                        ref: x.settlementPayment?.ref || '',
                      },
                    })
                  }
                >
                  Update payment status
                </button>
              )}
            </div>

            {dlg?.kind === 'adj' && (
              <FormModal
                title="Settlement adjustments (INR)"
                onClose={close}
                initial={dlg.initial}
                fields={[
                  { n: 'arrears', l: 'Arrears (₹)', t: 'number', min: 0 },
                  { n: 'incentives', l: 'Incentives (₹)', t: 'number', min: 0 },
                  { n: 'advances', l: 'Advances & loans recovery (₹)', t: 'number', min: 0 },
                  { n: 'assetRecovery', l: 'Asset recovery (₹)', t: 'number', min: 0 },
                  { n: 'other', l: 'Other adjustment (+ or − ₹)', t: 'number' },
                  { n: 'otherNote', l: 'Adjustment note', t: 'text' },
                ]}
                onSubmit={async (v) => {
                  await act(
                    () =>
                      patch(`/exits/${x._id}`, {
                        settlementAdjustments: {
                          arrearsPaise: Math.round((Number(v.arrears) || 0) * 100),
                          incentivesPaise: Math.round((Number(v.incentives) || 0) * 100),
                          advancesLoansPaise: Math.round((Number(v.advances) || 0) * 100),
                          assetRecoveryPaise: Math.round((Number(v.assetRecovery) || 0) * 100),
                          otherAdjustmentsPaise: Math.round((Number(v.other) || 0) * 100),
                          otherAdjustmentsNote: v.otherNote || '',
                        },
                      }),
                    'Adjustments saved',
                  );
                  onChanged();
                }}
              />
            )}

            {dlg?.kind === 'payment' && (
              <FormModal
                title="Update F&F payment"
                onClose={close}
                initial={dlg.initial}
                fields={[
                  { n: 'status', l: 'Payment status', t: 'select', o: ['Pending', 'Approved', 'Paid'], req: true },
                  { n: 'ref', l: 'Payment reference / UTR', t: 'text' },
                ]}
                onSubmit={async (v) => {
                  await act(() => post(`/exits/${x._id}/settlement/payment`, v), 'Payment status updated');
                  onChanged();
                }}
              />
            )}

            {confirmSettle && (
              <Confirm
                title="Complete full and final settlement"
                danger
                ok="Settle and exit employee"
                onClose={() => setConfirmSettle(false)}
                message={
                  <>
                    This locks the figures above as a permanent record, marks included reimbursements as paid, sets the employee to Exited, disables login, and revokes all sessions. Net payable: <b>{inr(s.netPaise)}</b>.
                  </>
                }
                onConfirm={async () => {
                  await act(() => post(`/exits/${x._id}/settle`), 'Settlement completed');
                  onChanged();
                }}
              />
            )}
          </Card>
        );
      }}
    </Async>
  );
}

export function ExitDetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const me = useMe();
  const hr = me.user.role === 'hr';
  const q = useGet<any>(`/exits/${id}`);
  const emps = useEmployeeOptions(hr);
  const act = useAction();
  const toast = useToast();
  const [dlg, open, close] = useDialog<any>();
  const [tab, setTab] = useState<'overview' | 'clearance' | 'settlement' | 'interview' | 'documents'>('overview');

  return (
    <Modal title="Separation Workspace" onClose={onClose} wide>
      <Async q={q}>
        {(x) => {
          const self = String(x.employeeId?._id) === me.employee?.id;
          const isMgr = String(x.employeeId?.managerId) === me.employee?.id;
          const tasks = x.tasks || [];
          const doneCount = tasks.filter((t: any) => t.doneAt || t.status === 'Completed').length;
          const isOpenPending = x.status === 'Submitted';
          const isApproved = x.status === 'Approved';

          return (
            <div className="stack">
              <div className="card-h">
                <div>
                  <div className="inline">
                    <b>{x.code}</b>
                    <Pill kind={statusTone(x.approvalStatus)}>Approval: {x.approvalStatus}</Pill>
                    <Pill kind={statusTone(x.processStatus)}>Process: {x.processStatus}</Pill>
                  </div>
                  <p className="sm muted" style={{ marginTop: 4 }}>
                    {x.employeeId?.name} ({x.employeeId?.code}) · {x.employeeId?.dept} · {x.type} · Initiated by {x.initiatedBy}
                  </p>
                </div>
              </div>

              <Tabs
                tabs={[
                  ['overview', 'Overview & Notice'],
                  ['clearance', `Clearance (${doneCount}/${tasks.length})`],
                  ['settlement', 'F&F Settlement'],
                  ['interview', 'Exit Interview'],
                  ['documents', 'Exit Documents'],
                ]}
                value={tab}
                onChange={setTab}
              />

              {tab === 'overview' && (
                <div className="stack">
                  <Card
                    title="Separation & Notice Period"
                    actions={
                      <div className="inline">
                        {isOpenPending && !self && (hr || isMgr) && (
                          <>
                            <button type="button" className="btn sm primary" onClick={() => open({ kind: 'decide', decision: 'approve' })}>
                              Approve
                            </button>
                            <button type="button" className="btn sm danger" onClick={() => open({ kind: 'decide', decision: 'reject' })}>
                              Reject
                            </button>
                          </>
                        )}
                        {isOpenPending && !self && isMgr && !hr && (
                          <button type="button" className="btn sm" onClick={() => open({ kind: 'recommend' })}>
                            Recommend
                          </button>
                        )}
                        {hr && isApproved && !self && (
                          <button type="button" className="btn sm" onClick={() => open({ kind: 'edit' })}>
                            Manage notice / LWD
                          </button>
                        )}
                        {hr && !self && !['Settled', 'Cancelled', 'Withdrawn', 'Rejected'].includes(x.status) && x.processStatus !== 'Cancelled' && x.processStatus !== 'Closed' && (
                          <button type="button" className="btn sm danger" onClick={() => open({ kind: 'cancel' })}>
                            Cancel Separation
                          </button>
                        )}
                        {hr && !self && (x.processStatus === 'Cancelled' || ['Withdrawn', 'Rejected'].includes(x.status)) && (
                          <button type="button" className="btn sm danger" onClick={() => open({ kind: 'delete' })}>
                            Delete Record
                          </button>
                        )}
                      </div>
                    }
                  >
                    <KV
                      rows={[
                        ['Initiation date', fdate(x.submittedOn)],
                        ['Notice period', `${x.noticeDays ?? 0} days${x.noticeWaived ? ' (Waived)' : ''}${x.earlyReleaseApproved ? ' · Early release approved' : ''}`],
                        ['Expected LWD', fdate(x.expectedLwd || x.proposedLwd)],
                        ['Proposed LWD', fdate(x.proposedLwd)],
                        ['Actual LWD', fdate(x.actualLwd || x.lwd)],
                        ['Reason', x.reason],
                        ...(x.remarks ? [['Remarks', x.remarks] as [string, string]] : []),
                        ...(x.managerRecommendation?.decision && x.managerRecommendation.decision !== 'None'
                          ? [['Manager recommendation', `${x.managerRecommendation.decision}${x.managerRecommendation.note ? ` — ${x.managerRecommendation.note}` : ''}`] as [string, string]]
                          : []),
                        ...(x.decisionReason ? [['Decision note', x.decisionReason] as [string, string]] : []),
                        ...(x.cancellationReason ? [['Cancellation reason', x.cancellationReason] as [string, string]] : []),
                        ...(x.cancelledAt ? [['Cancelled at', fdt(x.cancelledAt)] as [string, string]] : []),
                      ]}
                    />
                    {x.supportingFileIds?.length > 0 && (
                      <div className="inline">
                        <span className="sm muted">Supporting docs:</span>
                        {x.supportingFileIds.map((f: any) => (
                          <button key={f._id} type="button" className="link sm" onClick={() => openFile(f._id)}>
                            {f.originalName}
                          </button>
                        ))}
                      </div>
                    )}
                  </Card>

                  {hr && !self && (isApproved || x.status === 'Settled') && (
                    <Card
                      title="System Access & Session Control"
                      actions={
                        x.accessRevokedAt ? (
                          <Pill kind="bad">Access Revoked</Pill>
                        ) : (
                          <button type="button" className="btn sm danger" onClick={() => open({ kind: 'revoke' })}>
                            Deactivate login & revoke sessions
                          </button>
                        )
                      }
                    >
                      <p className="sm muted">
                        {x.accessRevokedAt
                          ? `Login disabled and active sessions revoked on ${fdt(x.accessRevokedAt)}. Historical employee records and audit logs remain preserved.`
                          : 'Deactivate the employee user account and revoke all active sessions immediately while preserving historical records.'}
                      </p>
                    </Card>
                  )}

                  {x.approvalHistory?.length > 0 && (
                    <Card title="Approval & Process History">
                      <Table
                        rows={[...x.approvalHistory].reverse()}
                        empty="No history yet."
                        cols={[
                          { h: 'Action', k: 'action' },
                          { h: 'By', f: (h: any) => `${h.byName || 'System'} (${h.role || '—'})` },
                          { h: 'When', f: (h: any) => fdt(h.at) },
                          { h: 'Note', f: (h: any) => h.note || '—' },
                        ]}
                      />
                    </Card>
                  )}
                </div>
              )}

              {tab === 'clearance' && (
                <Card
                  title="Department Exit Clearance"
                  actions={
                    <div className="inline">
                      <Pill kind={tasks.length > 0 && doneCount === tasks.length ? 'good' : 'warn'}>
                        {tasks.length > 0 && doneCount === tasks.length ? 'Approved' : `Pending (${doneCount}/${tasks.length})`}
                      </Pill>
                      {hr && isApproved && !self && (
                        <button type="button" className="btn sm primary" onClick={() => open({ kind: 'addTask' })}>
                          Add clearance task
                        </button>
                      )}
                    </div>
                  }
                >
                  {x.processStatus === 'Cancelled' || x.status === 'Withdrawn' ? (
                    <Empty>This separation was cancelled. Pending clearance activities are stopped and preserved for audit.</Empty>
                  ) : !isApproved && x.status !== 'Settled' ? (
                    <Empty>Clearance checklist becomes active once separation is approved.</Empty>
                  ) : (
                    <>
                      <Progress done={doneCount} total={tasks.length} />
                      <Table
                        rows={tasks}
                        keyOf={(t: any) => t.key}
                        empty="No clearance tasks."
                        cols={[
                          { h: 'Department', f: (t: any) => <Pill>{t.department || t.owner || 'HR'}</Pill> },
                          {
                            h: 'Task',
                            f: (t: any) => (
                              <div>
                                <b>{t.title}</b>
                                {t.note && <div className="sm muted">{t.note}</div>}
                                {t.supportingFileIds?.length > 0 && (
                                  <div className="inline">
                                    {t.supportingFileIds.map((f: any) => (
                                      <button key={f._id || f} type="button" className="link sm" onClick={() => openFile(f._id || f)}>
                                        {f.originalName || 'Attachment'}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ),
                          },
                          { h: 'Assigned', f: (t: any) => t.assignedTo?.name || t.owner || '—' },
                          { h: 'Due', f: (t: any) => (t.dueDate ? fdate(t.dueDate) : '—') },
                          {
                            h: 'Status',
                            f: (t: any) => (
                              <div>
                                <Pill kind={statusTone(t.doneAt ? 'Completed' : t.status || 'Pending')}>
                                  {t.doneAt ? 'Completed' : t.status || 'Pending'}
                                </Pill>
                                {t.doneAt && <div className="sm muted">{fdt(t.doneAt)}</div>}
                              </div>
                            ),
                          },
                          {
                            h: '',
                            f: (t: any) => {
                              const canUpdate =
                                isApproved &&
                                !self &&
                                (hr ||
                                  (isMgr && (t.department === 'Manager' || t.key === 'handover')) ||
                                  (me.employee?.dept === 'IT' && t.department === 'IT') ||
                                  (t.assignedTo?._id && String(t.assignedTo._id) === me.employee?.id));
                              if (!canUpdate) return null;
                              return (
                                <button type="button" className="btn sm" onClick={() => open({ kind: 'taskEdit', task: t })}>
                                  Update
                                </button>
                              );
                            },
                          },
                        ]}
                      />
                    </>
                  )}
                </Card>
              )}

              {tab === 'settlement' && <SettlementTab x={x} hr={hr && !self} self={self} onChanged={() => q.refetch()} />}

              {tab === 'interview' && (
                <Card
                  title="Exit Interview"
                  actions={
                    hr && isApproved && !self ? (
                      <button type="button" className="btn sm primary" onClick={() => open({ kind: 'interview' })}>
                        {x.exitInterview?.done ? 'Edit exit interview' : 'Record exit interview'}
                      </button>
                    ) : undefined
                  }
                >
                  {x.exitInterview?.done ? (
                    <KV
                      rows={[
                        ['Reason for leaving', x.exitInterview.reasonForLeaving || '—'],
                        ['Employee feedback', x.exitInterview.feedback || x.exitInterview.summary || '—'],
                        ...(hr ? [['HR remarks', x.exitInterview.hrRemarks || '—'] as [string, string]] : []),
                        ['Recorded at', fdt(x.exitInterview.at)],
                      ]}
                    />
                  ) : (
                    <Empty>Exit interview has not been recorded yet.</Empty>
                  )}
                </Card>
              )}

              {tab === 'documents' && (
                <div className="stack">
                  <Card title="Generate Official Exit PDFs">
                    <div className="inline">
                      {DOC_TYPES.map((dt) => {
                        const restrictedForSelf = self && !hr && ['Relieving Letter', 'Experience Certificate', 'F&F Settlement Statement'].includes(dt) && x.status !== 'Settled';
                        return (
                          <button
                            key={dt}
                            type="button"
                            className="btn sm"
                            disabled={restrictedForSelf}
                            title={restrictedForSelf ? 'Available after settlement' : `Download ${dt}`}
                            onClick={async () => {
                              try {
                                await download(`/exits/${x._id}/documents/${encodeURIComponent(dt)}/pdf`, `${x.code}-${dt.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`);
                              } catch (e: any) {
                                toast(e?.message || 'Could not generate document');
                              }
                            }}
                          >
                            {dt}
                          </button>
                        );
                      })}
                    </div>
                  </Card>

                  <Card
                    title="Uploaded Exit Documents"
                    actions={
                      (hr || self) && (
                        <button type="button" className="btn sm primary" onClick={() => open({ kind: 'uploadDoc' })}>
                          Upload document
                        </button>
                      )
                    }
                  >
                    <Table
                      rows={x.exitDocuments || []}
                      empty="No exit documents uploaded yet."
                      cols={[
                        { h: 'Type', k: 'docType' },
                        { h: 'Title', f: (d: any) => d.title || d.docType },
                        { h: 'Uploaded', f: (d: any) => fdt(d.uploadedAt) },
                        {
                          h: '',
                          f: (d: any) =>
                            d.fileId ? (
                              <button type="button" className="btn sm" onClick={() => openFile(d.fileId._id || d.fileId)}>
                                Download
                              </button>
                            ) : null,
                        },
                      ]}
                    />
                  </Card>
                </div>
              )}

              {dlg?.kind === 'decide' && (
                <FormModal
                  title={dlg.decision === 'approve' ? 'Approve separation' : 'Reject resignation'}
                  ok={dlg.decision === 'approve' ? 'Approve' : 'Reject'}
                  onClose={close}
                  initial={{ lwd: x.proposedLwd, noticeWaived: false }}
                  fields={
                    dlg.decision === 'approve'
                      ? [
                          { n: 'lwd', l: 'Approved last working day', t: 'date', min: x.submittedOn, req: true },
                          ...(hr ? [{ n: 'noticeWaived', l: 'Notice', t: 'checkbox' as const, help: 'Waive notice shortfall recovery' }] : []),
                          { n: 'reason', l: 'Remarks', t: 'textarea' },
                        ]
                      : [{ n: 'reason', l: 'Rejection reason', t: 'textarea', req: true }]
                  }
                  onSubmit={(v) =>
                    act(
                      () =>
                        post(`/exits/${x._id}/decide`, {
                          decision: dlg.decision,
                          lwd: v.lwd,
                          noticeWaived: !!v.noticeWaived,
                          reason: v.reason,
                        }),
                      dlg.decision === 'approve' ? 'Separation approved' : 'Resignation rejected',
                    )
                  }
                />
              )}

              {dlg?.kind === 'recommend' && (
                <FormModal
                  title="Manager recommendation"
                  onClose={close}
                  initial={{ decision: 'Recommend Approve' }}
                  fields={[
                    { n: 'decision', l: 'Recommendation', t: 'select', o: ['Recommend Approve', 'Recommend Reject'], req: true },
                    { n: 'note', l: 'Comments', t: 'textarea' },
                  ]}
                  onSubmit={(v) => act(() => post(`/exits/${x._id}/recommend`, v), 'Recommendation recorded')}
                />
              )}

              {dlg?.kind === 'edit' && (
                <FormModal
                  title="Notice Period & Last Working Day"
                  onClose={close}
                  initial={{
                    lwd: x.actualLwd || x.lwd,
                    noticeDays: x.noticeDays ?? 60,
                    noticeWaived: !!x.noticeWaived,
                    earlyReleaseApproved: !!x.earlyReleaseApproved,
                    remarks: x.remarks || '',
                  }}
                  fields={[
                    { n: 'lwd', l: 'Actual last working day', t: 'date', req: true },
                    { n: 'noticeDays', l: 'Notice period (days)', t: 'number', min: 0, max: 365 },
                    { n: 'noticeWaived', l: 'Notice waiver', t: 'checkbox', help: 'Waive notice shortfall recovery' },
                    { n: 'earlyReleaseApproved', l: 'Early release', t: 'checkbox', help: 'Approve early release before policy LWD' },
                    { n: 'remarks', l: 'Remarks', t: 'textarea' },
                  ]}
                  onSubmit={(v) =>
                    act(
                      () =>
                        patch(`/exits/${x._id}`, {
                          actualLwd: v.lwd,
                          noticeDays: Number(v.noticeDays) || 0,
                          noticeWaived: !!v.noticeWaived,
                          earlyReleaseApproved: !!v.earlyReleaseApproved,
                          remarks: v.remarks,
                        }),
                      'Notice & LWD updated',
                    )
                  }
                />
              )}

              {dlg?.kind === 'cancel' && (
                <FormModal
                  title="Confirm Cancel Separation"
                  ok="Confirm Cancellation"
                  onClose={close}
                  intro={
                    <p className="sm muted">
                      Cancelling this separation will stop all pending clearance activities and prevent Full & Final settlement processing. The employee record and account remain active, and all history is preserved.
                    </p>
                  }
                  fields={[{ n: 'reason', l: 'Cancellation reason', t: 'textarea', req: true }]}
                  onSubmit={(v) => act(() => post(`/exits/${x._id}/cancel`, v), 'Separation cancelled')}
                />
              )}

              {dlg?.kind === 'delete' && (
                <Confirm
                  title={`Delete separation ${x.code}?`}
                  danger
                  ok="Delete record"
                  onClose={close}
                  message="This permanently removes the cancelled separation record from Offboarding. Employee profile and audit logs remain preserved."
                  onConfirm={async () => {
                    await act(() => del(`/exits/${x._id}`), 'Separation record deleted');
                    onClose();
                  }}
                />
              )}

              {dlg?.kind === 'revoke' && (
                <Confirm
                  title="Revoke system access"
                  danger
                  ok="Disable login & revoke sessions"
                  onClose={close}
                  message="This disables the employee's login and signs out all active sessions immediately. Historical employee records and audit logs are preserved."
                  onConfirm={() => act(() => post(`/exits/${x._id}/revoke-access`), 'System access revoked')}
                />
              )}

              {dlg?.kind === 'addTask' && (
                <FormModal
                  title="Add clearance task"
                  onClose={close}
                  initial={{ department: 'IT' }}
                  fields={[
                    { n: 'title', l: 'Task title', t: 'text', req: true },
                    { n: 'department', l: 'Department', t: 'select', o: EXIT_DEPTS, req: true },
                    { n: 'assignedTo', l: 'Assigned person', t: 'select', o: emps.opts('Unassigned') },
                    { n: 'dueDate', l: 'Due date', t: 'date' },
                    { n: 'note', l: 'Remarks', t: 'textarea' },
                  ]}
                  onSubmit={(v) =>
                    act(
                      () =>
                        post(`/exits/${x._id}/tasks`, {
                          title: v.title,
                          department: v.department,
                          assignedTo: v.assignedTo || undefined,
                          dueDate: v.dueDate || undefined,
                          note: v.note,
                        }),
                      'Clearance task added',
                    )
                  }
                />
              )}

              {dlg?.kind === 'taskEdit' && (
                <FormModal
                  title={`Update clearance · ${dlg.task.title}`}
                  onClose={close}
                  initial={{
                    status: dlg.task.doneAt ? 'Completed' : dlg.task.status || 'Pending',
                    assignedTo: dlg.task.assignedTo?._id || dlg.task.assignedTo || '',
                    dueDate: dlg.task.dueDate || '',
                    note: dlg.task.note || '',
                  }}
                  fields={[
                    { n: 'status', l: 'Status', t: 'select', o: ['Pending', 'In Progress', 'Completed'], req: true },
                    ...(hr ? [{ n: 'assignedTo', l: 'Assigned person', t: 'select' as const, o: emps.opts('Unassigned') }] : []),
                    ...(hr ? [{ n: 'dueDate', l: 'Due date', t: 'date' as const }] : []),
                    { n: 'note', l: 'Remarks', t: 'textarea' },
                    { n: 'file', l: 'Supporting document (PDF/JPG/PNG)', t: 'file', accept: '.pdf,.jpg,.jpeg,.png' },
                  ]}
                  onSubmit={async (v) => {
                    const fid = v.file ? await uploadFile(v.file, 'exit') : undefined;
                    await act(
                      () =>
                        post(`/exits/${x._id}/tasks/${dlg.task.key}`, {
                          status: v.status,
                          note: v.note,
                          ...(hr ? { assignedTo: v.assignedTo || undefined, dueDate: v.dueDate || undefined } : {}),
                          ...(fid ? { supportingFileIds: [fid] } : {}),
                        }),
                      'Clearance updated',
                    );
                  }}
                />
              )}

              {dlg?.kind === 'interview' && (
                <FormModal
                  title="Exit interview"
                  onClose={close}
                  initial={{
                    reasonForLeaving: x.exitInterview?.reasonForLeaving || '',
                    feedback: x.exitInterview?.feedback || x.exitInterview?.summary || '',
                    hrRemarks: x.exitInterview?.hrRemarks || '',
                  }}
                  fields={[
                    { n: 'reasonForLeaving', l: 'Primary reason for leaving', t: 'text', req: true },
                    { n: 'feedback', l: 'Employee feedback', t: 'textarea', req: true },
                    { n: 'hrRemarks', l: 'HR remarks', t: 'textarea' },
                  ]}
                  onSubmit={(v) => act(() => patch(`/exits/${x._id}`, { exitInterview: v }), 'Exit interview saved')}
                />
              )}

              {dlg?.kind === 'uploadDoc' && (
                <FormModal
                  title="Upload exit document"
                  onClose={close}
                  initial={{ docType: hr ? 'Relieving Letter' : 'Resignation Letter' }}
                  fields={[
                    {
                      n: 'docType',
                      l: 'Document type',
                      t: 'select',
                      o: hr ? [...DOC_TYPES, 'Other'] : ['Resignation Letter', 'Handover Confirmation', 'Other'],
                      req: true,
                    },
                    { n: 'title', l: 'Title', t: 'text' },
                    { n: 'file', l: 'File (PDF/JPG/PNG)', t: 'file', accept: '.pdf,.jpg,.jpeg,.png', req: true },
                  ]}
                  onSubmit={async (v) => {
                    const fileId = await uploadFile(v.file, 'exit');
                    await act(() => post(`/exits/${x._id}/documents`, { docType: v.docType, title: v.title, fileId }), 'Document uploaded');
                  }}
                />
              )}
            </div>
          );
        }}
      </Async>
    </Modal>
  );
}
