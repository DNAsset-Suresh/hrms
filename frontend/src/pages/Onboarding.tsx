import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useSettings } from '../hooks/options';
import {
  Async,
  Card,
  Confirm,
  Empty,
  FormModal,
  KV,
  Kpi,
  Modal,
  PageHead,
  Pill,
  Progress,
  Table,
  useToast,
} from '../components/ui';
import { get, patch, post } from '../services/api';
import { fdate, fdt, todayIST } from '../services/format';

function canTick(me: any, ob: any, owner: string) {
  if (me.user.role === 'hr') return true;
  if (owner === 'Employee') return String(ob.employeeId?._id) === me.employee?.id;
  if (owner === 'IT') return me.employee?.dept === 'IT' || me.user.permissions?.includes('it');
  if (owner === 'Manager') return me.user.role === 'manager' && String(ob.employeeId?.managerId?._id || ob.employeeId?.managerId) === me.employee?.id;
  return false;
}

function statusTone(status?: string): 'good' | 'warn' | 'info' | undefined {
  if (status === 'Completed') return 'good';
  if (status === 'In Progress') return 'warn';
  return undefined;
}

function EmployeeOnboardingDetail({ employeeId }: { employeeId: string }) {
  const me = useMe();
  const hr = me.user.role === 'hr';
  const navigate = useNavigate();
  const q = useGet<any>(`/talent/onboarding/employee/${employeeId}`);
  const act = useAction();
  const toast = useToast();
  const [dlg, open, close] = useDialog<any>();
  const [showDone, setShowDone] = useState(true);
  const [filter, setFilter] = useState<'all' | 'mine' | 'pending' | 'overdue'>('all');
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [err, setErr] = useState('');

  const toggleTask = async (obId: string, taskId: string, done: boolean, reason?: string) => {
    if (busyTaskId) return;
    setBusyTaskId(taskId);
    setErr('');
    try {
      await act(
        () => post(`/talent/onboarding/${obId}/tasks/${taskId}`, { done, ...(reason ? { reason } : {}) }),
        done ? 'Onboarding task completed' : 'Onboarding task reopened',
      );
      await q.refetch();
    } catch (e: any) {
      const msg = e?.message || 'Could not update onboarding task.';
      setErr(msg);
      toast(msg);
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleToggleRequest = (obId: string, t: any, nextDone: boolean) => {
    if (!nextDone) {
      open({ kind: 'reopen', obId, task: t });
      return;
    }
    void toggleTask(obId, t._id, true);
  };

  const downloadTaskDoc = async (obId: string, taskId: string) => {
    const res = await get<any>(`/talent/onboarding/${obId}/tasks/${taskId}/document`);
    const a = document.createElement('a');
    a.href = `data:${res.contentType};base64,${res.dataBase64}`;
    a.download = res.filename;
    a.click();
  };

  const readBase64 = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const s = String(reader.result || '');
        const idx = s.indexOf('base64,');
        resolve(idx !== -1 ? s.slice(idx + 7) : s);
      };
      reader.onerror = () => reject(new Error('Failed to read file.'));
      reader.readAsDataURL(file);
    });

  return (
    <>
      <PageHead
        title={me.user.role === 'employee' ? 'Joining Checklist' : 'Employee Onboarding'}
        actions={
          <div className="inline">
            <button type="button" className="btn" onClick={() => navigate('/onboarding')}>
              ← Back to Onboarding
            </button>
            {hr && q.data && (
              <button type="button" className="btn primary" onClick={() => open({ kind: 'add', id: q.data._id })}>
                Add task
              </button>
            )}
          </div>
        }
      />

      {err && (
        <div className="form-err" role="alert">
          {err}
        </div>
      )}

      <Async q={q}>
        {(o) => {
          const emp = o.employeeId || {};
          const today = todayIST();
          const tasks: any[] = o.tasks || [];
          const total = o.progress?.total ?? tasks.length;
          const done = o.progress?.done ?? tasks.filter((t) => Boolean(t.doneAt)).length;
          const pending = o.progress?.pending ?? total - done;
          const overdueCount = o.progress?.overdue ?? tasks.filter((t) => !t.doneAt && t.dueDate && t.dueDate < today).length;
          const pct = o.progress?.pct ?? (total > 0 ? Math.round((done / total) * 100) : 0);
          const obStatus = o.onboardingStatus || (total > 0 && done === total ? 'Completed' : done > 0 ? 'In Progress' : 'Not Started');

          const visibleTasks = tasks.filter((t) => {
            const allowed = canTick(me, o, t.owner);
            const overdue = !t.doneAt && t.dueDate && t.dueDate < today;
            if (!showDone && t.doneAt) return false;
            if (filter === 'mine') return allowed;
            if (filter === 'pending') return !t.doneAt;
            if (filter === 'overdue') return overdue;
            return true;
          });

          return (
            <div className="stack">
              <div className="grid">
                <Card
                  title="Employee Information"
                  actions={<Pill kind={statusTone(obStatus)}>{obStatus}</Pill>}
                >
                  <KV
                    rows={[
                      ['Employee name', emp.name || '—'],
                      ['Employee ID', <span key="c" className="mono">{emp.code || '—'}</span>],
                      ['Department', emp.dept || '—'],
                      ['Designation', emp.designation || '—'],
                      ['Joining date', fdate(emp.doj)],
                      ['Assigned manager', emp.managerId?.name ? `${emp.managerId.name} (${emp.managerId.code})` : 'None'],
                      ['Onboarding status', obStatus],
                    ]}
                  />
                </Card>

                <Card title="Onboarding Progress">
                  <div className="kpis">
                    <Kpi label="Total Tasks" value={total} />
                    <Kpi label="Completed" value={done} />
                    <Kpi label="Pending" value={pending} />
                    <Kpi label="Overdue" value={overdueCount} />
                  </div>
                  <div className="stack" style={{ gap: 6 }}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="sm muted">Completion progress</span>
                      <b>{pct}%</b>
                    </div>
                    <Progress done={done} total={total} />
                  </div>
                </Card>
              </div>

              <Card
                title="Individual Onboarding Checklist"
                actions={
                  <div className="row">
                    <select
                      aria-label="Filter onboarding tasks"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value as any)}
                    >
                      <option value="all">All tasks</option>
                      <option value="mine">My action items</option>
                      <option value="pending">Pending only</option>
                      <option value="overdue">Overdue only</option>
                    </select>
                    <label className="chk">
                      <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
                      Show completed
                    </label>
                  </div>
                }
              >
                {visibleTasks.length === 0 ? (
                  <Empty>No tasks match the selected filter.</Empty>
                ) : (
                  <div>
                    {visibleTasks.map((t: any) => {
                      const allowed = canTick(me, o, t.owner);
                      const isBusy = busyTaskId === t._id;
                      const overdue = !t.doneAt && t.dueDate && t.dueDate < today;
                      const docSub = t.submittedDocument;
                      const canUploadDoc = hr || String(emp._id) === me.employee?.id;
                      const needsDocVerify = !!t.requiresDocument && !docSub?.verifiedAt;
                      return (
                        <div key={t._id} className={`check ${t.doneAt ? 'done' : ''} ${allowed ? 'is-actionable' : ''}`}>
                          <input
                            type="checkbox"
                            className="ob-checkbox"
                            id={`t-${t._id}`}
                            checked={!!t.doneAt}
                            disabled={!allowed || isBusy || (!t.doneAt && needsDocVerify)}
                            title={
                              !allowed
                                ? `Managed by ${t.owner}`
                                : !t.doneAt && needsDocVerify
                                  ? 'Document must be submitted and verified by HR first'
                                  : 'Click to toggle completion'
                            }
                            onChange={(e) => handleToggleRequest(o._id, t, e.target.checked)}
                          />
                          <label htmlFor={`t-${t._id}`} className="t">
                            <div className="row" style={{ gap: 6 }}>
                              <span>{t.title}</span>
                              {allowed && !t.doneAt && <Pill kind="info">Your task</Pill>}
                              {t.doneAt ? <Pill kind="good">Done</Pill> : <Pill kind={overdue ? 'bad' : 'warn'}>{overdue ? 'Overdue' : 'Pending'}</Pill>}
                              {t.requiresDocument && !docSub?.submittedAt && <Pill kind="warn">Document required</Pill>}
                              {docSub?.submittedAt && !docSub?.verifiedAt && <Pill kind="warn">Doc submitted</Pill>}
                              {docSub?.verifiedAt && <Pill kind="good">Doc verified</Pill>}
                            </div>
                            {t.description && <div className="sm">{t.description}</div>}
                            <div className="sm muted">
                              Owner: {t.owner}
                              {t.dueDate && ` · Due ${fdate(t.dueDate)}`}
                              {t.doneAt && ` · Completed ${fdt(t.doneAt)}${t.doneByName ? ` by ${t.doneByName}` : ''}`}
                              {docSub?.filename && ` · File: ${docSub.filename}`}
                            </div>
                            {t.remarks && <div className="sm muted">Remarks: {t.remarks}</div>}
                          </label>
                          <div className="row">
                            {canUploadDoc && (t.requiresDocument || docSub?.submittedAt) && !t.doneAt && (
                              <button
                                type="button"
                                className="btn sm"
                                onClick={() => open({ kind: 'uploadDoc', obId: o._id, task: t })}
                              >
                                {docSub?.submittedAt ? 'Replace Doc' : 'Upload Doc'}
                              </button>
                            )}
                            {docSub?.submittedAt && (
                              <button
                                type="button"
                                className="btn sm ghost"
                                onClick={() => void downloadTaskDoc(o._id, t._id)}
                              >
                                View Doc
                              </button>
                            )}
                            {hr && docSub?.submittedAt && !docSub?.verifiedAt && (
                              <button
                                type="button"
                                className="btn sm primary"
                                onClick={async () => {
                                  await act(() => post(`/talent/onboarding/${o._id}/tasks/${t._id}/verify-document`), 'Document verified');
                                  await q.refetch();
                                }}
                              >
                                Verify Doc
                              </button>
                            )}
                            {allowed && (
                              <>
                                <button
                                  type="button"
                                  className={`btn sm ${t.doneAt ? 'ghost' : 'primary'}`}
                                  disabled={isBusy || (!t.doneAt && needsDocVerify)}
                                  onClick={() => handleToggleRequest(o._id, t, !t.doneAt)}
                                >
                                  {isBusy ? 'Saving…' : t.doneAt ? 'Reopen' : 'Mark done'}
                                </button>
                                <button
                                  type="button"
                                  className="btn sm ghost"
                                  onClick={() => open({ kind: 'remarks', obId: o._id, task: t })}
                                >
                                  Remarks
                                </button>
                              </>
                            )}
                            {t.history?.length > 0 && (
                              <button
                                type="button"
                                className="btn sm ghost"
                                onClick={() => open({ kind: 'history', task: t })}
                              >
                                History
                              </button>
                            )}
                            {hr && (
                              <>
                                <button
                                  type="button"
                                  className="btn sm"
                                  onClick={() => open({ kind: 'edit', obId: o._id, task: t })}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  className="btn sm ghost"
                                  aria-label={`Delete ${t.title}`}
                                  title="Delete task"
                                  onClick={() => open({ kind: 'delete', obId: o._id, task: t })}
                                >
                                  ✕
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            </div>
          );
        }}
      </Async>

      {dlg?.kind === 'add' && (
        <FormModal
          title="Add onboarding task"
          onClose={close}
          fields={[
            { n: 'title', l: 'Task title', req: true },
            { n: 'description', l: 'Description', t: 'textarea' },
            { n: 'owner', l: 'Assigned owner', t: 'select', o: ['HR', 'Employee', 'Manager', 'IT', 'Finance'] },
            { n: 'dueDate', l: 'Due date', t: 'date' },
            { n: 'remarks', l: 'Comments / remarks', t: 'textarea' },
            { n: 'requiresDocument', l: 'Document verification', t: 'checkbox', help: 'Require employee document upload & HR verification before completion' },
          ]}
          onSubmit={async (v) => {
            await act(
              () =>
                post(`/talent/onboarding/${dlg.id}/tasks`, {
                  ...v,
                  dueDate: v.dueDate || undefined,
                  requiresDocument: !!v.requiresDocument,
                }),
              'Task added',
            );
            await q.refetch();
          }}
        />
      )}

      {dlg?.kind === 'edit' && (
        <FormModal
          title={`Edit task · ${dlg.task.title}`}
          onClose={close}
          intro={
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="sm muted">Update task details, owner, due date, or remarks.</span>
              <button
                type="button"
                className="btn sm danger"
                onClick={() => open({ kind: 'delete', obId: dlg.obId, task: dlg.task })}
              >
                Delete task
              </button>
            </div>
          }
          initial={{
            title: dlg.task.title,
            description: dlg.task.description || '',
            owner: dlg.task.owner,
            dueDate: dlg.task.dueDate || '',
            remarks: dlg.task.remarks || '',
            requiresDocument: !!dlg.task.requiresDocument,
          }}
          fields={[
            { n: 'title', l: 'Task title', req: true },
            { n: 'description', l: 'Description', t: 'textarea' },
            { n: 'owner', l: 'Assigned owner', t: 'select', o: ['HR', 'Employee', 'Manager', 'IT', 'Finance'] },
            { n: 'dueDate', l: 'Due date', t: 'date' },
            { n: 'remarks', l: 'Comments / remarks', t: 'textarea' },
            { n: 'requiresDocument', l: 'Document verification', t: 'checkbox', help: 'Require document upload & HR verification before completion' },
          ]}
          onSubmit={async (v) => {
            await act(
              () =>
                patch(`/talent/onboarding/${dlg.obId}/tasks/${dlg.task._id}`, {
                  title: v.title,
                  description: v.description || '',
                  owner: v.owner,
                  dueDate: v.dueDate || undefined,
                  remarks: v.remarks || '',
                  requiresDocument: !!v.requiresDocument,
                }),
              'Task updated',
            );
            await q.refetch();
          }}
        />
      )}

      {dlg?.kind === 'remarks' && (
        <FormModal
          title={`Remarks · ${dlg.task.title}`}
          onClose={close}
          initial={{ remarks: dlg.task.remarks || '' }}
          fields={[{ n: 'remarks', l: 'Comments / remarks', t: 'textarea' }]}
          onSubmit={async (v) => {
            await act(
              () => post(`/talent/onboarding/${dlg.obId}/tasks/${dlg.task._id}`, { remarks: v.remarks || '' }),
              'Remarks saved',
            );
            await q.refetch();
          }}
        />
      )}

      {dlg?.kind === 'delete' && (
        <Confirm
          title="Delete onboarding task?"
          message={`Are you sure you want to delete "${dlg.task.title}"? This will remove it from the employee's onboarding checklist.`}
          ok="Delete task"
          danger
          onClose={close}
          onConfirm={async () => {
            await act(() => patch(`/talent/onboarding/${dlg.obId}/tasks/${dlg.task._id}`, { remove: true }), 'Task deleted');
            await q.refetch();
          }}
        />
      )}

      {dlg?.kind === 'reopen' && (
        <FormModal
          title="Reopen this task?"
          ok="Reopen Task"
          onClose={close}
          intro={
            <p>
              This task will be moved back to Pending status. You can mark it as completed again once the required activity or document is verified.
            </p>
          }
          fields={[{ n: 'reason', l: 'Reason for reopening (recorded in audit history)', t: 'textarea' }]}
          onSubmit={(v) => toggleTask(dlg.obId, dlg.task._id, false, v.reason)}
        />
      )}

      {dlg?.kind === 'uploadDoc' && (
        <FormModal
          title={`Upload Document · ${dlg.task.title}`}
          ok="Submit Document"
          onClose={close}
          fields={[
            { n: 'file', l: 'Document / Certificate (PDF, JPG, PNG · max 5 MB)', t: 'file', accept: '.pdf,.jpg,.jpeg,.png,.webp', req: true, full: true },
          ]}
          onSubmit={async (v) => {
            const file: File = v.file;
            if (!file) throw new Error('Please choose a file.');
            const dataBase64 = await readBase64(file);
            await act(
              () =>
                post(`/talent/onboarding/${dlg.obId}/tasks/${dlg.task._id}/document`, {
                  filename: file.name,
                  contentType: file.type || 'application/pdf',
                  size: file.size,
                  dataBase64,
                }),
              'Document uploaded for HR verification',
            );
            await q.refetch();
          }}
        />
      )}

      {dlg?.kind === 'history' && (
        <Modal title={`Task History · ${dlg.task.title}`} wide onClose={close}>
          <Table
            rows={[...(dlg.task.history || [])].reverse()}
            empty="No history recorded yet."
            cols={[
              { h: 'When', f: (r: any) => fdt(r.at) },
              { h: 'Action', f: (r: any) => <Pill>{r.action}</Pill> },
              { h: 'By', f: (r: any) => r.byName || '—' },
              {
                h: 'Details',
                f: (r: any) =>
                  r.action === 'reopened'
                    ? `${r.reason || 'Reopened'}${r.originalDoneAt ? ` (originally completed ${fdt(r.originalDoneAt)}${r.originalDoneByName ? ` by ${r.originalDoneByName}` : ''})` : ''}`
                    : r.reason || '—',
              },
            ]}
          />
        </Modal>
      )}
    </>
  );
}

export function Onboarding() {
  const { employeeId } = useParams<{ employeeId?: string }>();
  if (employeeId) {
    return <EmployeeOnboardingDetail employeeId={employeeId} />;
  }

  const me = useMe();
  const navigate = useNavigate();
  const q = useGet<any>('/talent/onboarding');
  const settings = useSettings();
  const [search, setSearch] = useState('');
  const [dept, setDept] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [showDone, setShowDone] = useState(true);

  return (
    <>
      <PageHead
        title={me.user.role === 'employee' ? 'Joining Checklist' : 'Onboarding'}
        actions={
          <label className="chk">
            <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
            Show completed
          </label>
        }
      />

      <Async q={q}>
        {(d) => {
          const all: any[] = d.items || [];
          const rows = all.filter((o) => {
            const done = o.progress?.done ?? 0;
            const total = o.progress?.total ?? 0;
            const obStatus = o.onboardingStatus || (total > 0 && done === total ? 'Completed' : done > 0 ? 'In Progress' : 'Not Started');
            if (!showDone && obStatus === 'Completed') return false;
            if (dept && o.employeeId?.dept !== dept) return false;
            if (statusFilter && obStatus !== statusFilter) return false;
            if (search.trim()) {
              const s = search.trim().toLowerCase();
              const hit =
                o.employeeId?.name?.toLowerCase().includes(s) ||
                o.employeeId?.code?.toLowerCase().includes(s) ||
                o.employeeId?.dept?.toLowerCase().includes(s);
              if (!hit) return false;
            }
            return true;
          });

          const totalEmployees = all.length;
          const completedEmployees = all.filter((o) => (o.onboardingStatus || '') === 'Completed').length;
          const inProgressEmployees = all.filter((o) => (o.onboardingStatus || '') === 'In Progress').length;
          const notStartedEmployees = all.filter((o) => (o.onboardingStatus || '') === 'Not Started').length;

          return (
            <div className="stack">
              <div className="kpis">
                <Kpi label="Total Onboarding" value={totalEmployees} />
                <Kpi label="In Progress" value={inProgressEmployees} />
                <Kpi label="Not Started" value={notStartedEmployees} />
                <Kpi label="Completed" value={completedEmployees} />
              </div>

              <div className="filters">
                <input
                  type="search"
                  placeholder="Search employee name, ID, dept…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select aria-label="Filter by department" value={dept} onChange={(e) => setDept(e.target.value)}>
                  <option value="">All departments</option>
                  {(settings.data?.departments || []).map((dep: string) => (
                    <option key={dep} value={dep}>
                      {dep}
                    </option>
                  ))}
                </select>
                <select aria-label="Filter by onboarding status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="">All statuses</option>
                  <option value="In Progress">In Progress</option>
                  <option value="Not Started">Not Started</option>
                  <option value="Completed">Completed</option>
                </select>
              </div>

              {!rows.length ? (
                <Empty>No onboarding records match the selected filters.</Empty>
              ) : (
                <Card title="Employee Onboarding Directory">
                  <Table
                    rows={rows}
                    keyOf={(o: any) => o._id}
                    cols={[
                      {
                        h: 'Employee ID',
                        f: (o: any) => (
                          <Link className="link mono" to={`/onboarding/${o.employeeId?._id}`}>
                            {o.employeeId?.code || '—'}
                          </Link>
                        ),
                      },
                      {
                        h: 'Employee Name',
                        f: (o: any) => (
                          <Link className="link" to={`/onboarding/${o.employeeId?._id}`}>
                            <b>{o.employeeId?.name || '—'}</b>
                          </Link>
                        ),
                      },
                      { h: 'Department', f: (o: any) => o.employeeId?.dept || '—' },
                      { h: 'Joining Date', f: (o: any) => fdate(o.employeeId?.doj) },
                      {
                        h: 'Status',
                        f: (o: any) => <Pill kind={statusTone(o.onboardingStatus)}>{o.onboardingStatus}</Pill>,
                      },
                      { h: 'Total', f: (o: any) => o.progress?.total ?? 0, num: true },
                      { h: 'Completed', f: (o: any) => o.progress?.done ?? 0, num: true },
                      { h: 'Pending', f: (o: any) => o.progress?.pending ?? 0, num: true },
                      {
                        h: 'Progress',
                        f: (o: any) => (
                          <div className="inline" style={{ minWidth: 130 }}>
                            <Progress done={o.progress?.done ?? 0} total={o.progress?.total ?? 0} />
                            <span className="sm">{o.progress?.pct ?? 0}%</span>
                          </div>
                        ),
                      },
                      {
                        h: '',
                        f: (o: any) => (
                          <button
                            type="button"
                            className="btn sm primary"
                            onClick={() => navigate(`/onboarding/${o.employeeId?._id}`)}
                          >
                            View Checklist
                          </button>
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
    </>
  );
}
