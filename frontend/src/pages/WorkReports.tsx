import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Async, Card, FormModal, PageHead, Pill, Table } from '../components/ui';
import { AddFilterBar, matchesDateRange, type FilterValue } from '../components/AddFilter';
import {
  ArrowUpRightIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  ClockIcon,
  FileTextIcon,
  HistoryIcon,
  ListTodoIcon,
} from '../components/Icons';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useStorage } from '../hooks/options';
import { openFile, post, uploadFile } from '../services/api';
import { fdate, fdt, initials } from '../services/format';

const ISSUE_CATEGORIES = [
  'Work Issue',
  'Blocker / Delay',
  'Resource / Material',
  'Technical Support',
  'Assistance Needed',
];

function ReportCompletionRing({ pct, resolved }: { pct: number; resolved: boolean }) {
  const safePct = Math.max(0, Math.min(100, Math.round(pct)));
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(safePct));
    return () => cancelAnimationFrame(id);
  }, [safePct]);
  const r = 28;
  const c = 2 * Math.PI * r;
  const offset = c - (shown / 100) * c;
  return (
    <div className="wrd-ring" data-complete={resolved || safePct >= 100 ? 'true' : 'false'}>
      <svg viewBox="0 0 72 72" aria-hidden="true">
        <circle className="wrd-ring-track" cx="36" cy="36" r={r} />
        <circle
          className="wrd-ring-fill"
          cx="36"
          cy="36"
          r={r}
          strokeDasharray={c}
          strokeDashoffset={offset}
        />
      </svg>
      <div className="wrd-ring-center">
        <b>{safePct}%</b>
        {resolved && <span>Done</span>}
      </div>
    </div>
  );
}

function ReportDetail({ id }: { id: string }) {
  const me = useMe();
  const isHr = me.user.role === 'hr' || me.user.role === 'manager';
  const q = useGet<any>(`/work-reports/${id}`);
  const act = useAction();
  const [status, setStatus] = useState<'Pending' | 'In Progress' | 'Resolved'>('In Progress');
  const [comment, setComment] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <>
      <Async q={q}>
        {(r) => {
          const empName = r.employeeId?.name || 'Employee';
          const empCode = r.employeeId?.code || 'Report';
          const empDept = r.employeeId?.dept || '—';
          const isResolved = r.status === 'Resolved';
          const ringPct =
            r.kind === 'progress' && typeof r.completionPct === 'number'
              ? r.completionPct
              : isResolved
                ? 100
                : r.status === 'In Progress'
                  ? 50
                  : 0;
          const reportTitle =
            r.kind === 'progress'
              ? r.taskTitle || 'Work Progress Update'
              : r.title || r.issueCategory || 'Work Issue';
          const lastUpdated =
            r.responses?.length > 0
              ? r.responses[r.responses.length - 1].at
              : r.resolvedAt || r.updatedAt || r.createdAt;

          return (
            <div className="wrd-wrap">
              <nav className="wrd-crumb" aria-label="Breadcrumb">
                <span>Work Management</span>
                <ChevronRightIcon size={13} />
                <Link to="/work-reports">Reports</Link>
                <ChevronRightIcon size={13} />
                <span className="wrd-crumb-cur">{empCode}</span>
              </nav>

              <div className="wrd-head">
                <div className="wrd-head-l">
                  <h1>Work Report Details</h1>
                  <Pill>{r.status}</Pill>
                </div>
                <Link className="btn" to="/work-reports">All reports</Link>
              </div>

              <div className="wrd-grid">
                <div className="wrd-left">
                  <section className="wrd-card wrd-hero">
                    <div className="wrd-hero-top">
                      <div className="wrd-hero-info">
                        <span className="wrd-eyebrow">
                          {r.kind === 'progress' ? 'Work Progress Update' : `Issue · ${r.issueCategory || 'Work Issue'}`}
                        </span>
                        <h2>{reportTitle}</h2>
                        <div className="wrd-meta-row">
                          <div>
                            <span>Report Date</span>
                            <b>{fdate(r.reportDate)}</b>
                          </div>
                          <div>
                            <span>Submitted</span>
                            <b>{fdt(r.createdAt)}</b>
                          </div>
                        </div>
                      </div>
                      <ReportCompletionRing pct={ringPct} resolved={isResolved} />
                    </div>

                    <div className="wrd-emp-foot">
                      <div className="wrd-emp-id">
                        <span className="wrd-avatar" aria-hidden="true">{initials(empName)}</span>
                        <div>
                          <b>{empName}</b>
                          <small>{empCode}</small>
                        </div>
                      </div>
                      <div className="wrd-badges">
                        <span className="wrd-tag">{empDept}</span>
                        <span className="wrd-tag gold">
                          {r.kind === 'progress' ? 'Progress' : r.issueCategory || 'Issue'}
                        </span>
                      </div>
                    </div>
                  </section>

                  <section className="wrd-card">
                    <div className="wrd-card-h">
                      <FileTextIcon size={17} />
                      <h3>Description</h3>
                    </div>
                    {r.title && r.kind !== 'progress' && <div className="wrd-sub-title">{r.title}</div>}
                    <p className="wrd-desc">{r.description || 'No description provided.'}</p>
                    {r.attachmentFileId && (
                      <div>
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => act(() => openFile(r.attachmentFileId._id))}
                        >
                          📎 {r.attachmentFileId.filename}
                        </button>
                      </div>
                    )}
                  </section>

                  {(r.remarks || r.taskId || r.taskTitle) && (
                    <section className="wrd-card">
                      <div className="wrd-card-h">
                        <ListTodoIcon size={17} />
                        <h3>Remarks &amp; Task Reference</h3>
                      </div>
                      <div className="wrd-rem-grid">
                        {r.remarks && (
                          <div>
                            <span className="wrd-lbl">Remarks</span>
                            <p className="wrd-rem-val">{r.remarks}</p>
                          </div>
                        )}
                        {(r.taskId || r.taskTitle) && (
                          <div>
                            <span className="wrd-lbl">Task / Project</span>
                            <div style={{ marginTop: 4 }}>
                              {r.taskId ? (
                                <Link className="wrd-task-link" to={`/tasks/${r.taskId}`}>
                                  <span>{r.taskTitle || 'View linked task'}</span>
                                  <ArrowUpRightIcon size={14} />
                                </Link>
                              ) : (
                                <span className="wrd-tag gold">{r.taskTitle}</span>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </section>
                  )}
                </div>

                <aside className="wrd-panel-dark" aria-label="HR Review and Responses">
                  <div className="wrd-dark-h">
                    <span className="wrd-dark-title">
                      <HistoryIcon size={17} />
                      <span>HR Review &amp; Responses</span>
                    </span>
                    <span className="wrd-dark-count">
                      {r.responses?.length || 0} {r.responses?.length === 1 ? 'response' : 'responses'}
                    </span>
                  </div>

                  {!r.responses?.length ? (
                    <p style={{ color: 'var(--side-muted)', fontSize: '.85rem' }}>No HR responses yet.</p>
                  ) : (
                    <>
                      <div className="wrd-timeline">
                        {r.responses.map((resp: any, idx: number) => (
                          <div key={resp._id || idx} className="wrd-tl-item is-hr" style={{ animationDelay: `${idx * 50}ms` }}>
                            <span className="wrd-tl-dot is-gold" aria-hidden="true" />
                            <div className="wrd-tl-card is-gold">
                              <div className="wrd-tl-top">
                                <span className="wrd-tl-who">
                                  <span className="wrd-tl-av is-gold">{initials(resp.byName || 'HR')}</span>
                                  <span>
                                    <b>{resp.byName}</b>
                                    <small>{resp.byRole?.toUpperCase() || 'HR'}</small>
                                  </span>
                                </span>
                                <time>{fdt(resp.at)}</time>
                              </div>
                              <p className="wrd-tl-msg">{resp.text}</p>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className={`wrd-res-status ${isResolved ? 'is-resolved' : 'is-pending'}`}>
                        {isResolved ? <CheckCircle2Icon size={17} /> : <ClockIcon size={17} />}
                        <div>
                          <b>{r.status}</b>
                          <small>Updated {fdt(lastUpdated)}</small>
                        </div>
                      </div>
                    </>
                  )}

                  {isHr && String(r.employeeId?._id ?? r.employeeId) !== me.employee?.id && (
                    <form
                      className="wrd-dark-form"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setErr('');
                        setBusy(true);
                        try {
                          await act(
                            () => post(`/work-reports/${r.id}/respond`, { status, comment }),
                            'Response saved and employee notified',
                          );
                          setComment('');
                        } catch (ex: any) {
                          setErr(ex?.message || 'Could not submit response.');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <div className="fld">
                        <label htmlFor="hr-wr-status">Update status</label>
                        <select
                          id="hr-wr-status"
                          value={status}
                          onChange={(e) => setStatus(e.target.value as any)}
                          disabled={busy}
                        >
                          <option value="Pending">Pending</option>
                          <option value="In Progress">In Progress</option>
                          <option value="Resolved">Resolved</option>
                        </select>
                      </div>
                      <div className="fld">
                        <label htmlFor="hr-wr-comment">HR comment / response</label>
                        <textarea
                          id="hr-wr-comment"
                          rows={3}
                          value={comment}
                          onChange={(e) => setComment(e.target.value)}
                          placeholder="Add feedback, next steps, or resolution details…"
                          disabled={busy}
                        />
                      </div>
                      {err && <div className="form-err" role="alert">{err}</div>}
                      <button type="submit" className="btn primary" disabled={busy}>
                        {busy ? 'Saving…' : 'Save HR response'}
                      </button>
                    </form>
                  )}
                </aside>
              </div>
            </div>
          );
        }}
      </Async>
    </>
  );
}

function ReportList() {
  const me = useMe();
  const [sp, setSp] = useSearchParams();
  const isHr = me.user.role === 'hr' || me.user.role === 'manager';
  const storage = useStorage();
  const act = useAction();

  const [kind, setKind] = useState<'all' | 'progress' | 'issue'>('all');
  const [status, setStatus] = useState('All');
  const [filterVal, setFilterVal] = useState<FilterValue>({});
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [dlg, open, close] = useDialog<any>();

  const myTasksQuery = useGet<any>(me.employee ? '/tasks?mine=1' : null);

  useEffect(() => {
    const taskId = sp.get('taskId');
    const reqKind = sp.get('kind');
    if (taskId && me.employee) {
      open({ kind: reqKind === 'issue' ? 'issue' : 'progress', taskId });
      setSp({}, { replace: true });
    }
  }, [sp, setSp, me.employee, open]);

  const params = new URLSearchParams({
    page: String(page),
    limit: '25',
    kind,
    status,
    ...(isHr && search.trim() ? { q: search.trim() } : {}),
  });
  const q = useGet<any>(`/work-reports?${params.toString()}`);

  const taskOpts: [string, string][] = [
    ['', 'General / No specific task'],
    ...((myTasksQuery.data?.items || []).map((t: any) => [t.id, `${t.title} (${t.status})`] as [string, string])),
  ];

  return (
    <>
      <PageHead
        title="Work Progress"

        actions={
          me.employee && (
            <>
              <button type="button" className="btn" onClick={() => open({ kind: 'issue' })}>
                Report issue / requirement
              </button>
              <button type="button" className="btn primary" onClick={() => open({ kind: 'progress' })}>
                Submit work progress
              </button>
            </>
          )
        }
      />

      <AddFilterBar
        search={
          isHr
            ? {
              value: search,
              onChange: (v) => { setSearch(v); setPage(1); },
              placeholder: 'Search employee, task, or issue…',
              ariaLabel: 'Search work reports',
            }
            : undefined
        }
        date={{ label: 'Report date' }}
        tag={{
          label: 'Type',
          multi: false,
          options: [
            { value: 'progress', label: 'Work progress updates' },
            { value: 'issue', label: 'Issues & requirements' },
          ],
        }}
        status={{
          label: 'Status',
          multi: false,
          options: [
            { value: 'Pending', label: 'Pending' },
            { value: 'In Progress', label: 'In Progress' },
            { value: 'Resolved', label: 'Resolved' },
          ],
        }}
        value={filterVal}
        onApply={(next) => {
          setFilterVal(next);
          setKind((next.tags?.[0] as any) || 'all');
          setStatus(next.statuses?.[0] || 'All');
          setPage(1);
        }}
        onClear={() => {
          setFilterVal({});
          setKind('all');
          setStatus('All');
          setPage(1);
        }}
      />

      <Async q={q}>
        {(d) => {
          const filteredRows = (d.items || []).filter((r: any) => matchesDateRange(r.reportDate, filterVal));
          return (
            <Card title={isHr ? 'Employee work progress' : 'My submissions'}>
              <Table
                rows={filteredRows}
                keyOf={(r: any) => r.id}
                empty="No work progress updates or issue reports yet."
                cols={[
                  ...(isHr
                    ? [
                      {
                        h: 'Employee',
                        f: (r: any) => (
                          <>
                            <b>{r.employeeId?.name || 'Employee'}</b>
                            <div className="sm muted">{r.employeeId?.code} · {r.employeeId?.dept}</div>
                          </>
                        ),
                      },
                    ]
                    : []),
                  { h: 'Date', f: (r: any) => <span className="nowrap">{fdate(r.reportDate)}</span> },
                  {
                    h: 'Type',
                    f: (r: any) => (
                      <Pill kind={r.kind === 'progress' ? 'info' : 'warn'}>
                        {r.kind === 'progress' ? 'Progress' : r.issueCategory || 'Issue'}
                      </Pill>
                    ),
                  },
                  {
                    h: 'Summary',
                    f: (r: any) => (
                      <>
                        <b>{r.kind === 'progress' ? r.taskTitle || 'Daily work progress' : r.title}</b>
                        <div className="sm muted">
                          {r.description.length > 90 ? `${r.description.slice(0, 87)}...` : r.description}
                        </div>
                      </>
                    ),
                  },
                  {
                    h: 'Progress',
                    f: (r: any) =>
                      r.kind === 'progress' && typeof r.completionPct === 'number' ? `${r.completionPct}%` : '—',
                    num: true,
                  },
                  { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
                  { h: 'Responses', f: (r: any) => r.responses?.length || 0, num: true },
                  { h: '', f: (r: any) => <Link className="btn sm" to={`/work-reports/${r.id}`}>View Details</Link> },
                ]}
              />
              <div className="pager">
                <span className="sm muted">{d.total} total</span>
                <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <span className="sm">Page {page} of {Math.max(1, Math.ceil((d.total || 0) / (d.limit || 25)))}</span>
                <button className="btn sm" disabled={page * (d.limit || 25) >= (d.total || 0)} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            </Card>
          );
        }}
      </Async>

      {dlg?.kind === 'progress' && (
        <FormModal
          title="Submit daily work progress"
          ok="Submit to HR"
          onClose={close}
          initial={{ taskId: dlg.taskId || '', completionPct: 50, taskStatus: '' }}
          fields={[
            { n: 'taskId', l: 'Assigned task (optional)', t: 'select', o: taskOpts },
            { n: 'taskTitle', l: 'Project / task name (optional)' },
            { n: 'completionPct', l: 'Completion percentage (%)', t: 'number', min: 0, max: 100, req: true },
            {
              n: 'taskStatus',
              l: 'Update linked task status',
              t: 'select',
              o: [
                ['', 'Keep current status'],
                ['Open', 'Open'],
                ['In Progress', 'In Progress'],
                ['Completed', 'Completed'],
              ],
            },
            { n: 'description', l: 'Work description', t: 'textarea', req: true },
            { n: 'remarks', l: 'Comments / remarks', t: 'textarea' },
          ]}
          onSubmit={(v) =>
            act(
              () =>
                post('/work-reports/progress', {
                  ...v,
                  completionPct: Number(v.completionPct),
                }),
              'Work progress submitted to HR',
            )
          }
        />
      )}

      {dlg?.kind === 'issue' && (
        <FormModal
          title="Report issue / additional requirement"
          ok="Submit report"
          onClose={close}
          intro={
            !storage?.enabled && (
              <div className="alert info">File attachments are disabled because object storage is not configured.</div>
            )
          }
          initial={{ issueCategory: 'Work Issue', taskId: dlg.taskId || '' }}
          fields={[
            { n: 'issueCategory', l: 'Category', t: 'select', o: ISSUE_CATEGORIES, req: true },
            { n: 'taskId', l: 'Related task (optional)', t: 'select', o: taskOpts },
            { n: 'title', l: 'Issue / requirement title', req: true, full: true },
            { n: 'taskTitle', l: 'Project / task name (if not listed)', full: true },
            { n: 'description', l: 'Detailed description', t: 'textarea', req: true },
            {
              n: 'file',
              l: 'Optional attachment (PDF, JPG, PNG up to 5 MB)',
              t: 'file',
              accept: '.pdf,.jpg,.jpeg,.png',
              disabled: !storage?.enabled,
              full: true,
            },
          ]}
          onSubmit={async (v) => {
            const attachmentFileId = v.file ? await uploadFile(v.file, 'work_report') : undefined;
            await act(
              () =>
                post('/work-reports/issues', {
                  issueCategory: v.issueCategory,
                  title: v.title,
                  taskId: v.taskId || undefined,
                  taskTitle: v.taskTitle || '',
                  description: v.description,
                  attachmentFileId,
                }),
              'Issue report submitted to HR',
            );
          }}
        />
      )}
    </>
  );
}

export function WorkReports() {
  const { id } = useParams();
  if (id) return <ReportDetail id={id} />;
  return <ReportList />;
}
