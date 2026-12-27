import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Confirm, PageHead, Pill, Table, Tabs, useToast } from '../components/ui';
import { ApplyLeaveModal, MedicalDocumentModal } from '../features/leave/LeaveApplyAndDocsModal';
import { Balances } from '../features/leave/LeaveBalances';
import { LeaveTypesAndPoliciesPanel } from '../features/leave/LeaveTypesAndPoliciesPanel';
import { useMe } from '../hooks/auth';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { ApiError } from '../services/api';
import type { EmployeeOptionOut } from '../services/api/employees';
import { toQueryString } from '../services/api/queryString';
import {
  cancelLeave,
  decideLeave,
  recommendLeave,
  type LeaveRequestOut,
  type LeaveTypeOut,
} from '../services/api/time';
import { fdate } from '../services/format';

type LeaveTab = 'mine' | 'team' | 'admin';

export function Leave() {
  const me = useMe();
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();

  const canManage =
    me.user.role === 'hr' ||
    me.user.permissions.some((p) => p === 'leave.manage' || p === 'leave.approve');
  const canReview =
    canManage ||
    me.user.role === 'manager' ||
    me.user.permissions.includes('leave.recommend');

  const [tab, setTab] = useState<LeaveTab>(me.employee ? 'mine' : 'team');
  const [applyOpen, setApplyOpen] = useState(false);
  const [medOpen, setMedOpen] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<LeaveRequestOut | null>(null);
  const [actionError, setActionError] = useState('');

  const typesQ = useGet<LeaveTypeOut[]>('/leave/types');
  const employeesQ = useGet<EmployeeOptionOut[]>(canReview ? '/employees?view=options' : null);
  const myRequestsQ = useGet<LeaveRequestOut[]>(
    tab === 'mine' && me.employee?.id
      ? `/leave/requests${toQueryString({ employee_id: me.employee.id })}`
      : null,
  );
  const teamRequestsQ = useGet<LeaveRequestOut[]>(
    canReview && tab === 'team' ? '/leave/requests' : null,
  );

  const leaveTypes = typesQ.data ?? [];
  const employees = employeesQ.data ?? [];

  const leaveTypeNameOf = (id: string) =>
    leaveTypes.find((lt) => lt.leave_type_id === id)?.leave_name ?? id;
  const empLabelOf = (id: string) => {
    const emp = employees.find((e) => e.employee_id === id);
    return emp ? `${emp.display_name} (${emp.employee_number})` : id;
  };

  const runDecision = async (fn: () => Promise<unknown>, success: string) => {
    setActionError('');
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast(success);
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Leave workflow action failed.');
    }
  };

  const tabs: [LeaveTab, string][] = [
    ...(me.employee ? ([['mine', 'My Leave']] as [LeaveTab, string][]) : []),
    ...(canReview ? ([['team', 'Approvals Queue']] as [LeaveTab, string][]) : []),
    ...(canManage ? ([['admin', 'Types & Policies']] as [LeaveTab, string][]) : []),
  ];

  return (
    <>
      <PageHead
        title={t('lv.title', 'Leave')}
        desc={t('lv.desc', 'HR-SCR-10 · Ledger balances, leave approvals, and purpose-audited medical certificates.')}
        actions={
          <div className="inline">
            <button type="button" className="btn" onClick={() => setMedOpen(true)}>
              Verify medical doc
            </button>
            {me.employee && (
              <button type="button" className="btn primary" onClick={() => setApplyOpen(true)}>
                Apply leave
              </button>
            )}
          </div>
        }
      />

      {actionError && <div className="form-err" role="alert">{actionError}</div>}

      <Tabs<LeaveTab> tabs={tabs} value={tab} onChange={setTab} />

      {tab === 'mine' && me.employee && (
        <div className="stack">
          <Card title="My Leave Ledger Balances">
            <Balances employeeId={me.employee.id} />
          </Card>

          <Card title="My Leave Requests">
            <Async q={myRequestsQ}>
              {(rows) => (
                <Table<LeaveRequestOut>
                  rows={[...rows]}
                  keyOf={(r) => r.leave_request_id}
                  empty="No leave requests submitted yet."
                  cols={[
                    { h: 'Leave Type', f: (r) => <b>{leaveTypeNameOf(r.leave_type_id)}</b> },
                    { h: 'Dates', f: (r) => `${fdate(r.from_date)} – ${fdate(r.to_date)}` },
                    { h: 'Days', f: (r) => String(r.days_requested), num: true },
                    { h: 'Reason', f: (r) => r.reason ?? '—' },
                    {
                      h: 'LOP',
                      f: (r) => (r.is_loss_of_pay ? <Pill kind="warn">LOP</Pill> : <span className="sm muted">—</span>),
                    },
                    { h: 'Status', f: (r) => <Pill>{r.request_status}</Pill> },
                    {
                      h: 'Actions',
                      f: (r) =>
                        r.request_status === 'PENDING' || r.request_status === 'RECOMMENDED' ? (
                          <button
                            type="button"
                            className="btn sm ghost"
                            onClick={() => void runDecision(() => cancelLeave(r.leave_request_id), 'Leave request cancelled')}
                          >
                            Cancel
                          </button>
                        ) : (
                          <span className="sm muted">—</span>
                        ),
                    },
                  ]}
                />
              )}
            </Async>
          </Card>
        </div>
      )}

      {tab === 'team' && canReview && (
        <Card title="Team Leave Approval & Recommendation Queue">
          <Async q={teamRequestsQ}>
            {(rows) => (
              <Table<LeaveRequestOut>
                rows={[...rows]}
                keyOf={(r) => r.leave_request_id}
                empty="No team leave requests found."
                cols={[
                  { h: 'Employee', f: (r) => <b>{empLabelOf(r.employee_id)}</b> },
                  { h: 'Leave Type', f: (r) => leaveTypeNameOf(r.leave_type_id) },
                  { h: 'Dates', f: (r) => `${fdate(r.from_date)} – ${fdate(r.to_date)}` },
                  { h: 'Reason', f: (r) => r.reason ?? '—' },
                  { h: 'Status', f: (r) => <Pill>{r.request_status}</Pill> },
                  {
                    h: 'Actions',
                    f: (r) => {
                      const isOwn = r.employee_id === me.employee?.id;
                      if (isOwn) return <span className="sm muted">Self</span>;
                      if (r.request_status !== 'PENDING' && r.request_status !== 'RECOMMENDED') {
                        return <span className="sm muted">Closed</span>;
                      }
                      return (
                        <div className="inline">
                          {r.request_status === 'PENDING' && (
                            <button
                              type="button"
                              className="btn sm"
                              onClick={() =>
                                void runDecision(
                                  () => recommendLeave(r.leave_request_id, { decision: 'RECOMMENDED' }),
                                  'Leave recommended',
                                )
                              }
                            >
                              Recommend
                            </button>
                          )}
                          {canManage && (
                            <>
                              <button
                                type="button"
                                className="btn sm primary"
                                onClick={() =>
                                  void runDecision(
                                    () => decideLeave(r.leave_request_id, { decision: 'APPROVED' }),
                                    'Leave approved',
                                  )
                                }
                              >
                                Approve leave
                              </button>
                              <button
                                type="button"
                                className="btn sm danger"
                                onClick={() => setRejectTarget(r)}
                              >
                                Reject
                              </button>
                            </>
                          )}
                        </div>
                      );
                    },
                  },
                ]}
              />
            )}
          </Async>
        </Card>
      )}

      {tab === 'admin' && canManage && (
        <LeaveTypesAndPoliciesPanel leaveTypes={leaveTypes} employees={employees} />
      )}

      {applyOpen && (
        <ApplyLeaveModal leaveTypes={leaveTypes} onClose={() => setApplyOpen(false)} />
      )}

      {medOpen && <MedicalDocumentModal onClose={() => setMedOpen(false)} />}

      {rejectTarget && (
        <Confirm
          title="Reject leave request?"
          message="The employee will see your rejection reason."
          ok="Reject leave"
          danger
          reason="required"
          onClose={() => setRejectTarget(null)}
          onConfirm={(comment) =>
            runDecision(
              () => decideLeave(rejectTarget.leave_request_id, { decision: 'REJECTED', comment }),
              'Leave request rejected',
            )
          }
        />
      )}
    </>
  );
}
