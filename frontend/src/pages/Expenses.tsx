import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMe } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useStorage } from '../hooks/options';
import { Async, Card, ClampText, Confirm, FormModal, PageHead, Pill, Table, Tabs } from '../components/ui';
import { AddFilterBar, matchesAmount, matchesDateRange, type FilterValue } from '../components/AddFilter';
import { openFile, post, uploadFile } from '../services/api';
import { type FmsProjectionItem } from '../services/hrmsApi';
import { fdate, inr } from '../services/format';

type Tab = 'fms-boundary' | 'mine' | 'review' | 'payable';

export function Expenses() {
  const { t } = useI18n();
  const me = useMe();
  const role = me.user.role;
  const [tab, setTab] = useState<Tab>('fms-boundary');
  const [search, setSearch] = useState('');
  const [filterVal, setFilterVal] = useState<FilterValue>({});
  const fmsProj = useGet<FmsProjectionItem[]>(tab === 'fms-boundary' ? '/payroll/fms-projections' : null);
  const mine = useGet<any>(tab === 'mine' ? '/expenses?mine=1' : null);
  const review = useGet<any>(tab === 'review' ? '/expenses' : null);
  const payable = useGet<any>(tab === 'payable' ? '/expenses?status=Approved' : null);
  const policy = useGet<any>('/expenses/policy');
  const storage = useStorage();
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const tabs: [Tab, string][] = [['fms-boundary', 'BTP FMS Boundary (FMS-SCR-09)']];
  if (me.employee) tabs.push(['mine', 'Legacy: My claims']);
  if (role !== 'employee') tabs.push(['review', role === 'hr' ? 'Legacy: All claims' : 'Legacy: Team claims']);
  if (role === 'hr') tabs.push(['payable', 'Legacy: Approved']);
  const cats = Object.keys(policy.data?.limitsPaise || {});
  const filterExpenses = (items: any[]) => {
    const term = search.trim().toLowerCase();
    return (items || []).filter((r: any) => {
      if (!matchesDateRange(r.date, filterVal)) return false;
      if (filterVal.tags?.length && !filterVal.tags.includes(r.category)) return false;
      if (filterVal.statuses?.length && !filterVal.statuses.includes(r.status)) return false;
      if (!matchesAmount((r.amountPaise || 0) / 100, filterVal)) return false;
      if (
        term &&
        !String(r.description || '').toLowerCase().includes(term) &&
        !String(r.category || '').toLowerCase().includes(term) &&
        !String(r.employeeId?.name || '').toLowerCase().includes(term)
      ) {
        return false;
      }
      return true;
    });
  };

  const cols = (who: boolean) => [
    ...(who
      ? [
          {
            h: 'Employee',
            f: (r: any) => (
              <span className="nowrap">
                {r.employeeId?._id ? (
                  <Link to={`/employees/profiles/${r.employeeId._id}`}><b>{r.employeeId.name}</b></Link>
                ) : (
                  r.employeeId?.name
                )}{' '}
                <span className="muted sm">{r.employeeId?.code}</span>
              </span>
            ),
          },
        ]
      : []),
    { h: 'Date', f: (r: any) => fdate(r.date) },
    { h: 'Category', k: 'category' },
    { h: 'Description', f: (r: any) => <><ClampText text={r.description} title="Expense description" />{r.warnings?.map((w: string) => <div key={w} className="sm warn-text">⚠ {w}</div>)}</> },
    { h: 'Amount', f: (r: any) => inr(r.amountPaise, true), num: true },
    { h: 'Receipt', f: (r: any) => (r.receiptFileId ? <button className="btn sm ghost" onClick={() => act(() => openFile(r.receiptFileId._id))}>{r.receiptFileId.filename}</button> : <span className="muted">None</span>) },
    { h: 'Status', f: (r: any) => <><Pill>{r.status}</Pill>{r.payment?.via && <div className="sm muted">{r.payment.via === 'payroll' ? 'Paid via payroll' : r.payment.via === 'settlement' ? 'Paid in settlement' : `Ref ${r.payment.ref}`}</div>}{r.decisionReason && <div className="sm muted">{r.decisionReason}</div>}</> },
    {
      h: '',
      f: (r: any) => {
        const own = String(r.employeeId?._id || r.employeeId) === me.employee?.id;
        return (
          <div className="inline">
            {r.status === 'Submitted' && !own && <><button className="btn sm" onClick={() => act(() => post(`/expenses/${r._id}/approve`), 'Claim approved')}>Approve</button><button className="btn sm" onClick={() => open({ kind: 'reject', id: r._id })}>Reject</button></>}
            {r.status === 'Submitted' && own && <button className="btn sm ghost" onClick={() => act(() => post(`/expenses/${r._id}/cancel`), 'Claim withdrawn')}>Withdraw</button>}
            {r.status === 'Approved' && !r.payment?.via && role === 'hr' && !own && <button className="btn sm" onClick={() => open({ kind: 'pay', id: r._id, amount: r.amountPaise })}>Mark paid</button>}
          </div>
        );
      },
    },
  ];

  return (
    <>
      <PageHead
        title={t('fms.title')}
        desc={t('fms.desc')}
        actions={me.employee && tab !== 'fms-boundary' && <button className="btn primary" onClick={() => open({ kind: 'new' })}>Submit claim</button>}
      />
      <div className="alert info" role="status" style={{ marginBottom: 14 }}>
        <b>BTP FMS Integration Boundary (HR-FR-035 &amp; HR-FR-036):</b> Employee expense claims and branch finance submissions persist exclusively in <b>BTP FMS (F5 / FMS-SCR-09)</b>. HRMS provides employee, solid-line manager, and tokenised bank projections below and ingests <code>ExpenseApproved</code> events into the next payroll run.
      </div>
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'fms-boundary' && (
        <Card title="HRMS Projections Exposed to BTP FMS (Tokenised & Scoped)">
          <Async q={fmsProj}>
            {(rows) => (
              <Table<FmsProjectionItem>
                rows={rows}
                keyOf={(r) => r.employee_id}
                empty="No employee projections in current ABAC scope."
                cols={[
                  { h: 'Emp #', k: 'employee_number' },
                  { h: 'Branch ID', k: 'branch_id' },
                  { h: 'Solid Manager ID', f: (r) => r.solid_manager_employee_id || '—' },
                  { h: 'Bank Account', f: (r) => (r.account_last4 ? `••••${r.account_last4} (${r.ifsc_code || ''})` : '—') },
                  { h: 'AFO Role', f: (r) => <Pill kind={r.is_associate_finance_officer ? 'warn' : 'info'}>{r.is_associate_finance_officer ? 'AFO (Branch Scoped)' : 'Standard'}</Pill> },
                ]}
              />
            )}
          </Async>
        </Card>
      )}
      <AddFilterBar
        search={{ value: search, onChange: setSearch, placeholder: 'Search description, category, or employee…', ariaLabel: 'Search expenses' }}
        date={{ label: 'Claim date' }}
        tag={{ label: 'Category', options: cats.map((c) => ({ value: c, label: c })), multi: true }}
        status={{
          label: 'Status',
          multi: true,
          options: [
            { value: 'Submitted', label: 'Submitted' },
            { value: 'Approved', label: 'Approved' },
            { value: 'Rejected', label: 'Rejected' },
            { value: 'Cancelled', label: 'Cancelled' },
          ],
        }}
        amount={{ label: 'Amount', unit: '₹' }}
        value={filterVal}
        onApply={setFilterVal}
        onClear={() => setFilterVal({})}
      />
      {tab === 'mine' && <Card title="My claims"><Async q={mine}>{(d) => <Table rows={filterExpenses(d.items)} cols={cols(false)} empty="No claims yet." />}</Async></Card>}
      {tab === 'review' && <Card title="Claims"><Async q={review}>{(d) => <Table rows={filterExpenses(d.items)} cols={cols(true)} empty="No claims to review." />}</Async></Card>}
      {tab === 'payable' && <Card title="Approved and awaiting payment"><Async q={payable}>{(d) => <Table rows={filterExpenses(d.items.filter((x: any) => !x.payment?.via))} cols={cols(true)} empty="Nothing awaiting payment." />}</Async></Card>}
      <Card title="Policy limits per claim">
        <Table rows={Object.entries(policy.data?.limitsPaise || {})} cols={[{ h: 'Category', f: (r: any) => r[0] }, { h: 'Limit', f: (r: any) => inr(r[1]), num: true }]} />
      </Card>
      {dlg?.kind === 'new' && (
        <FormModal
          title="Submit expense claim"
          ok="Submit claim"
          onClose={close}
          intro={!storage?.enabled && <div className="alert warn">Receipt uploads are switched off because private file storage is not configured. You can submit without a receipt; the claim will be flagged for the approver.</div>}
          fields={[
            { n: 'category', l: 'Category', t: 'select', o: cats, req: true },
            { n: 'date', l: 'Expense date', t: 'date', req: true },
            { n: 'amount', l: 'Amount (₹)', t: 'number', min: 1, step: '0.01', req: true },
            { n: 'description', l: 'Description', t: 'textarea', req: true },
            { n: 'receipt', l: 'Receipt (PDF, JPG or PNG, up to 5 MB)', t: 'file', accept: '.pdf,.jpg,.jpeg,.png', disabled: !storage?.enabled, full: true },
          ]}
          onSubmit={async (v) => {
            const receiptFileId = v.receipt ? await uploadFile(v.receipt, 'receipt') : undefined;
            await act(() => post('/expenses', { category: v.category, date: v.date, amount: Number(v.amount), description: v.description, receiptFileId }), 'Claim submitted');
          }}
        />
      )}
      {dlg?.kind === 'reject' && <Confirm title="Reject claim" message="The reason is shown to the employee." ok="Reject" danger reason="required" onClose={close} onConfirm={(reason) => act(() => post(`/expenses/${dlg.id}/reject`, { reason }), 'Claim rejected')} />}
      {dlg?.kind === 'pay' && (
        <FormModal title="Mark claim as paid" ok="Record payment" onClose={close}
          intro={<p>Record a direct payment of <b>{inr(dlg.amount, true)}</b> made outside payroll. The claim will then be excluded from payroll so it cannot be paid twice.</p>}
          fields={[{ n: 'reference', l: 'Payment reference (e.g. UTR)', req: true }]}
          onSubmit={(v) => act(() => post(`/expenses/${dlg.id}/mark-paid`, v), 'Payment recorded')} />
      )}
    </>
  );
}
