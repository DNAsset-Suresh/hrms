import { useState } from 'react';
import { useAction, useDialog, useGet } from '../hooks/data';
import { Async, ClampText, Confirm, FormModal, PageHead, Pill, Table, Tabs } from '../components/ui';
import { AddFilterBar, matchesDateRange, type FilterValue } from '../components/AddFilter';
import { post } from '../services/api';
import { fdt } from '../services/format';

const PATH: Record<string, string> = { leave: '/leave', expense: '/expenses', correction: '/attendance/corrections' };

export function Approvals() {
  const [tab, setTab] = useState<'Pending' | 'Decided'>('Pending');
  const [search, setSearch] = useState('');
  const [filterVal, setFilterVal] = useState<FilterValue>({});
  const q = useGet<any>(`/approvals?status=${tab}`);
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const approve = (r: any) =>
    r.kind === 'resignation'
      ? open({ kind: 'resign', r })
      : r.kind === 'leave'
        ? open({ kind: 'approve_leave', r })
        : r.kind === 'profile_change'
          ? act(() => post(`/employees/${r.employeeId}/change-requests/${r.id}/decide`, { decision: 'approve' }), 'Profile change approved')
          : act(() => post(`${PATH[r.kind]}/${r.id}/approve`), 'Approved');
  return (
    <>
      <PageHead title="Approvals" desc="" />
      <Tabs tabs={[['Pending', 'Pending'], ['Decided', 'History']]} value={tab} onChange={setTab} />
      {tab === 'Decided' && (
        <AddFilterBar
          search={{ value: search, onChange: setSearch, placeholder: 'Search requester, summary, or detail…', ariaLabel: 'Search approval history' }}
          date={{ label: 'Submitted date' }}
          tag={{
            label: 'Type',
            multi: true,
            options: [
              { value: 'leave', label: 'Leave' },
              { value: 'expense', label: 'Expense' },
              { value: 'correction', label: 'Correction' },
              { value: 'resignation', label: 'Resignation' },
              { value: 'profile_change', label: 'Profile change' },
            ],
          }}
          status={{
            label: 'Status',
            multi: true,
            options: [
              { value: 'Approved', label: 'Approved' },
              { value: 'Rejected', label: 'Rejected' },
            ],
          }}
          value={filterVal}
          onApply={setFilterVal}
          onClear={() => setFilterVal({})}
        />
      )}
      <Async q={q}>
        {(d) => {
          const term = tab === 'Decided' ? search.trim().toLowerCase() : '';
          const rows =
            tab === 'Decided'
              ? (d.items || []).filter((r: any) => {
                  if (!matchesDateRange(r.submittedAt, filterVal)) return false;
                  if (filterVal.tags?.length && !filterVal.tags.includes(r.kind)) return false;
                  if (filterVal.statuses?.length && !filterVal.statuses.includes(r.status)) return false;
                  if (
                    term &&
                    !String(r.requester?.name || '').toLowerCase().includes(term) &&
                    !String(r.requester?.code || '').toLowerCase().includes(term) &&
                    !String(r.summary || '').toLowerCase().includes(term) &&
                    !String(r.detail || '').toLowerCase().includes(term)
                  ) {
                    return false;
                  }
                  return true;
                })
              : d.items;
          return (
          <Table
            rows={rows}
            keyOf={(r: any) => r.kind + r.id}
            empty={tab === 'Pending' ? 'Nothing waiting for you.' : 'No decisions yet.'}
            cols={[
              { h: 'Type', f: (r: any) => <span className="tag">{r.kind}</span> },
              { h: 'Requester', f: (r: any) => <span className="nowrap">{r.requester.name} <span className="muted sm">{r.requester.code}</span></span> },
              { h: 'Details', f: (r: any) => <><div className="nowrap">{r.summary}</div>{r.detail && <ClampText text={r.detail} title={`${r.requester?.name || 'Request'} · Details`} sub />}{r.warnings?.map((w: string) => <div key={w} className="sm" style={{ color: 'var(--warn)' }}>⚠ {w}</div>)}</> },
              { h: 'Submitted', f: (r: any) => <span className="sm nowrap">{fdt(r.submittedAt)}</span> },
              { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
              { h: '', f: (r: any) => (['Pending', 'Submitted'].includes(r.status) ? <div className="inline" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}><button className="btn sm primary" onClick={() => approve(r)}>Approve</button><button className="btn sm" onClick={() => open({ kind: 'reject', r })}>Reject</button></div> : null) },
            ]}
          />
          );
        }}
      </Async>
      {dlg?.kind === 'approve_leave' && (
        <Confirm
          title="Approve leave request?"
          message={<>{dlg.r.requester.name}: {dlg.r.summary}</>}
          ok="Approve"
          onClose={close}
          onConfirm={() => act(() => post(`/leave/${dlg.r.id}/approve`), 'Leave approved')}
        />
      )}
      {dlg?.kind === 'reject' && (
        <Confirm title={`Reject ${dlg.r.kind}`} message={<>{dlg.r.requester.name}: {dlg.r.summary}</>} ok="Reject" danger reason="required" onClose={close}
          onConfirm={(reason) =>
            act(
              () =>
                dlg.r.kind === 'resignation'
                  ? post(`/exits/${dlg.r.id}/decide`, { decision: 'reject', reason })
                  : dlg.r.kind === 'profile_change'
                    ? post(`/employees/${dlg.r.employeeId}/change-requests/${dlg.r.id}/decide`, { decision: 'reject', note: reason })
                    : post(`${PATH[dlg.r.kind]}/${dlg.r.id}/reject`, { reason }),
              'Rejected',
            )
          } />
      )}
      {dlg?.kind === 'resign' && (
        <FormModal title={`Approve resignation · ${dlg.r.requester.name}`} onClose={close} ok="Approve"
          fields={[{ n: 'lwd', l: 'Approved last working day', t: 'date', req: true, help: 'Defaults to the date the employee proposed.' }, { n: 'reason', l: 'Note (optional)', t: 'textarea' }]}
          initial={{ lwd: (dlg.r.summary.match(/\d{4}-\d{2}-\d{2}/) || [''])[0] }}
          onSubmit={(v) => act(() => post(`/exits/${dlg.r.id}/decide`, { decision: 'approve', lwd: v.lwd, reason: v.reason || undefined }), 'Resignation approved')} />
      )}
    </>
  );
}
