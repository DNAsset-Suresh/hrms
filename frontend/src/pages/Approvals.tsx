import { useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { AddFilterBar, matchesDateRange, type FilterValue } from '../components/AddFilter';
import { ClampText, Confirm, Loading, PageHead, Pill, Table, Tabs, useToast } from '../components/ui';
import {
  dispatchApprovalAction,
  normalizeApprovalItems,
  type ApprovalItem,
} from '../features/approvals/approvalQueues';
import { useMe } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';
import { ApiError } from '../services/api';
import { listChangeRequests, listEmployeeOptions } from '../services/api/employees';
import { listRoleMappings } from '../services/api/governance';
import { listLifecycleEvents } from '../services/api/lifecycle';
import { listRequisitions } from '../services/api/talent';
import { listLeaveRequests, listRegularisations } from '../services/api/time';
import { fdt } from '../services/format';

type QueueMode = 'Pending' | 'Decided';
type PendingDialog =
  | { readonly action: 'APPROVE' | 'RECOMMEND' | 'REJECT'; readonly item: ApprovalItem }
  | null;

async function safeQueueFetch<T>(enabled: boolean, fn: () => Promise<T[]>): Promise<T[]> {
  if (!enabled) return [];
  try {
    return await fn();
  } catch (err: unknown) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      return [];
    }
    throw err;
  }
}

export function Approvals() {
  const me = useMe();
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<QueueMode>('Pending');
  const [search, setSearch] = useState('');
  const [filterVal, setFilterVal] = useState<FilterValue>({});
  const [dialog, setDialog] = useState<PendingDialog>(null);
  const [actionError, setActionError] = useState('');

  const isHr = me.user.role === 'hr';
  const perms = me.user.permissions;
  const canLeave = isHr || me.user.role === 'manager' || perms.some((p) => p.startsWith('leave.'));
  const canReg = isHr || me.user.role === 'manager' || perms.some((p) => p.startsWith('attendance.'));
  const canChange = isHr || perms.includes('employee.change.approve');
  const canReq = isHr || perms.includes('talent.requisition.approve');
  const canLifecycle = isHr || perms.includes('lifecycle.approve');
  const canGov = isHr || perms.includes('governance.manage');

  const [empQ, leaveQ, regQ, changeQ, reqQ, lifeQ, mapQ] = useQueries({
    queries: [
      { queryKey: ['api', 'approvals', 'employees'], queryFn: () => safeQueueFetch(true, () => listEmployeeOptions()) },
      { queryKey: ['api', 'approvals', 'leaves'], queryFn: () => safeQueueFetch(canLeave, () => listLeaveRequests()), enabled: canLeave },
      { queryKey: ['api', 'approvals', 'regs'], queryFn: () => safeQueueFetch(canReg, () => listRegularisations()), enabled: canReg },
      { queryKey: ['api', 'approvals', 'changes'], queryFn: () => safeQueueFetch(canChange, () => listChangeRequests()), enabled: canChange },
      { queryKey: ['api', 'approvals', 'reqs'], queryFn: () => safeQueueFetch(canReq, () => listRequisitions()), enabled: canReq },
      { queryKey: ['api', 'approvals', 'life'], queryFn: () => safeQueueFetch(canLifecycle, () => listLifecycleEvents()), enabled: canLifecycle },
      { queryKey: ['api', 'approvals', 'maps'], queryFn: () => safeQueueFetch(canGov, () => listRoleMappings()), enabled: canGov },
    ],
  });

  const isLoading = [empQ, leaveQ, regQ, changeQ, reqQ, lifeQ, mapQ].some((q) => q.isLoading);
  const firstError = [empQ, leaveQ, regQ, changeQ, reqQ, lifeQ, mapQ].find((q) => q.error)?.error;

  const allItems = normalizeApprovalItems({
    employees: empQ.data ?? [],
    leaves: leaveQ.data ?? [],
    regularisations: regQ.data ?? [],
    changeRequests: changeQ.data ?? [],
    requisitions: reqQ.data ?? [],
    lifecycleEvents: lifeQ.data ?? [],
    roleMappings: mapQ.data ?? [],
  });

  const term = tab === 'Decided' ? search.trim().toLowerCase() : '';
  const visibleRows = allItems.filter((item) => {
    if (tab === 'Pending') return item.isPending;
    if (item.isPending) return false;
    if (item.submittedAt && !matchesDateRange(item.submittedAt, filterVal)) return false;
    if (filterVal.tags?.length && !filterVal.tags.includes(item.kind)) return false;
    if (filterVal.statuses?.length && !filterVal.statuses.includes(item.status)) return false;
    if (
      term &&
      !item.requesterName.toLowerCase().includes(term) &&
      !item.requesterCode.toLowerCase().includes(term) &&
      !item.summary.toLowerCase().includes(term) &&
      !item.detail.toLowerCase().includes(term)
    ) {
      return false;
    }
    return true;
  });

  const handleConfirm = async (reason: string) => {
    if (!dialog) return;
    setActionError('');
    try {
      await dispatchApprovalAction(dialog.item, dialog.action, reason);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast(
        dialog.action === 'APPROVE'
          ? 'Approved'
          : dialog.action === 'RECOMMEND'
            ? 'Recommended'
            : 'Rejected',
      );
    } catch (err: unknown) {
      setActionError(err instanceof ApiError ? err.message : 'Approval action failed.');
    }
  };

  return (
    <>
      <PageHead
        title={t('app.title', 'Approvals')}
        desc={t('app.desc', 'Unified FastAPI approvals for leave, regularisations, profile changes, requisitions, lifecycle moves & governance.')}
      />

      <Tabs<QueueMode>
        tabs={[
          ['Pending', 'Pending'],
          ['Decided', 'History'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {actionError && (
        <div className="alert bad" role="alert">
          <b>Approval blocked</b>
          <span>{actionError}</span>
        </div>
      )}

      {firstError && (
        <div className="alert bad" role="alert">
          <b>Failed to load some queues</b>
          <span>{firstError instanceof ApiError ? firstError.message : 'Retry loading approvals.'}</span>
        </div>
      )}

      {tab === 'Decided' && (
        <AddFilterBar
          search={{
            value: search,
            onChange: setSearch,
            placeholder: 'Search requester, summary, or detail…',
            ariaLabel: 'Search approval history',
          }}
          date={{ label: 'Submitted date' }}
          tag={{
            label: 'Type',
            multi: true,
            options: [
              { value: 'leave', label: 'Leave' },
              { value: 'regularisation', label: 'Regularisation' },
              { value: 'change_request', label: 'Profile change' },
              { value: 'requisition', label: 'Requisition' },
              { value: 'lifecycle', label: 'Lifecycle' },
              { value: 'role_mapping', label: 'Role mapping' },
            ],
          }}
          status={{
            label: 'Status',
            multi: true,
            options: [
              { value: 'APPROVED', label: 'Approved' },
              { value: 'REJECTED', label: 'Rejected' },
              { value: 'CANCELLED', label: 'Cancelled' },
            ],
          }}
          value={filterVal}
          onApply={setFilterVal}
          onClear={() => setFilterVal({})}
        />
      )}

      {isLoading ? (
        <Loading skeleton />
      ) : (
        <Table
          rows={visibleRows}
          keyOf={(r) => r.key}
          empty={tab === 'Pending' ? 'Nothing waiting for your decision.' : 'No decided approvals yet.'}
          cols={[
            { h: 'Type', f: (r) => <span className="tag">{r.kind}</span> },
            {
              h: 'Requester',
              f: (r) => (
                <span className="nowrap">
                  {r.requesterName} {r.requesterCode && <span className="muted sm">{r.requesterCode}</span>}
                </span>
              ),
            },
            {
              h: 'Details',
              f: (r) => (
                <>
                  <div className="nowrap">{r.summary}</div>
                  {r.detail && <ClampText text={r.detail} title={`${r.requesterName} · Details`} sub />}
                </>
              ),
            },
            { h: 'Submitted', f: (r) => <span className="sm nowrap">{r.submittedAt ? fdt(r.submittedAt) : '—'}</span> },
            { h: 'Status', f: (r) => <Pill>{r.status}</Pill> },
            {
              h: 'Actions',
              f: (r) =>
                r.isPending ? (
                  <div className="inline" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                    {r.canRecommend && (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => setDialog({ action: 'RECOMMEND', item: r })}
                      >
                        Recommend
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn sm primary"
                      onClick={() => setDialog({ action: 'APPROVE', item: r })}
                    >
                      Approve
                    </button>
                    {r.kind !== 'role_mapping' && (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => setDialog({ action: 'REJECT', item: r })}
                      >
                        Reject
                      </button>
                    )}
                  </div>
                ) : null,
            },
          ]}
        />
      )}

      {dialog && (
        <Confirm
          title={`${dialog.action === 'APPROVE' ? 'Approve' : dialog.action === 'RECOMMEND' ? 'Recommend' : 'Reject'} ${dialog.item.kind}`}
          message={
            <>
              {dialog.item.requesterName}: {dialog.item.summary}
            </>
          }
          ok={dialog.action === 'APPROVE' ? 'Approve' : dialog.action === 'RECOMMEND' ? 'Recommend' : 'Reject'}
          danger={dialog.action === 'REJECT'}
          reason={dialog.action === 'REJECT' ? 'required' : 'optional'}
          onClose={() => setDialog(null)}
          onConfirm={handleConfirm}
        />
      )}
    </>
  );
}
