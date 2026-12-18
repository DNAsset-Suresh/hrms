import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Async, Card, Confirm, FormModal, KV, PageHead, Pill, Table } from '../components/ui';
import { AddFilterBar, matchesDateRange, type FilterValue } from '../components/AddFilter';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useEmployeeOptions } from '../hooks/options';
import { del, patch, post } from '../services/api';
import { fdate, fdt, todayIST } from '../services/format';

export function Tasks() {
  const me = useMe();
  const { id } = useParams();
  const nav = useNavigate();
  const canAssign = me.user.role === 'hr' || me.user.role === 'manager';
  const [priorityFilter, setPriorityFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [filterVal, setFilterVal] = useState<FilterValue>({});
  const [dlg, open, close] = useDialog<{ kind: 'new' } | { kind: 'edit' | 'delete'; task: any }>();
  const act = useAction();

  const { opts } = useEmployeeOptions(canAssign);
  const listQuery = useGet<any>(`/tasks?priority=${priorityFilter}`);
  const detailQuery = useGet<any>(id ? `/tasks/${id}` : null);

  const dialogs = (
    <>
      {dlg?.kind === 'new' && (
        <FormModal
          title="Assign task"
          ok="Assign task"
          onClose={close}
          initial={{ dueDate: todayIST(), priority: 'Medium' }}
          fields={[
            { n: 'title', l: 'Task title', req: true },
            { n: 'assignedTo', l: 'Assign to employee', t: 'select', o: opts(), req: true },
            { n: 'dueDate', l: 'Deadline', t: 'date', req: true },
            { n: 'priority', l: 'Priority', t: 'select', o: ['Low', 'Medium', 'High'] },
            { n: 'description', l: 'Description', t: 'textarea' },
          ]}
          onSubmit={(v) => act(() => post('/tasks', v), 'Task assigned')}
        />
      )}
      {dlg?.kind === 'edit' && (
        <FormModal
          title="Edit task"
          ok="Save changes"
          onClose={close}
          initial={{
            title: dlg.task.title,
            assignedTo: String(dlg.task.assignedTo?._id || dlg.task.assignedTo || ''),
            dueDate: dlg.task.dueDate,
            priority: dlg.task.priority,
            description: dlg.task.description || '',
          }}
          fields={[
            { n: 'title', l: 'Task title', req: true },
            { n: 'assignedTo', l: 'Assign to employee', t: 'select', o: opts(), req: true },
            { n: 'dueDate', l: 'Deadline', t: 'date', req: true },
            { n: 'priority', l: 'Priority', t: 'select', o: ['Low', 'Medium', 'High'] },
            { n: 'description', l: 'Description', t: 'textarea' },
          ]}
          onSubmit={(v) => act(() => patch(`/tasks/${dlg.task.id}`, v), 'Task updated')}
        />
      )}
      {dlg?.kind === 'delete' && (
        <Confirm
          title="Delete task?"
          message={`Permanently delete "${dlg.task.title}"?`}
          ok="Delete"
          danger
          onClose={close}
          onConfirm={async () => {
            await act(() => del(`/tasks/${dlg.task.id}`), 'Task deleted');
            if (id) nav('/tasks');
          }}
        />
      )}
    </>
  );

  if (id) {
    return (
      <>
        <PageHead
          title="Task details"
          actions={<Link className="btn" to="/tasks">All tasks</Link>}
        />
        <Async q={detailQuery}>
          {(t) => (
            <Card
              title={t.title}
              actions={<Pill>{t.status}</Pill>}
            >
              <KV
                rows={[
                  ['Assigned to', t.assignedTo ? `${t.assignedTo.name} (${t.assignedTo.code})` : '—'],
                  ['Assigned by', `${t.assignedByName} (${t.assignedByRole === 'hr' ? 'HR' : 'Manager'})`],
                  ['Assigned date', fdate(t.assignedDate)],
                  ['Deadline', fdate(t.dueDate)],
                  ['Priority', <Pill key="p" kind={t.priority === 'High' ? 'bad' : t.priority === 'Medium' ? 'warn' : 'info'}>{t.priority}</Pill>],
                  ['Status', <Pill key="s">{t.status}</Pill>],
                  ...(t.completedAt ? ([['Completed at', fdt(t.completedAt)]] as [string, any][]) : []),
                  ['Description', t.description || '—'],
                ]}
              />
              <div className="row">
                <Link className="btn" to={`/work-reports?taskId=${t.id}`}>
                  Submit progress / report issue
                </Link>
                {t.status !== 'In Progress' && t.status !== 'Completed' && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => act(() => patch(`/tasks/${t.id}/status`, { status: 'In Progress' }), 'Task marked In Progress')}
                  >
                    Start task
                  </button>
                )}
                {t.status !== 'Completed' ? (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => act(() => patch(`/tasks/${t.id}/status`, { status: 'Completed' }), 'Task completed')}
                  >
                    Mark completed
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => act(() => patch(`/tasks/${t.id}/status`, { status: 'Open' }), 'Task reopened')}
                  >
                    Reopen
                  </button>
                )}
                {canAssign && (
                  <>
                    <button type="button" className="btn" onClick={() => open({ kind: 'edit', task: t })}>
                      Edit
                    </button>
                    <button type="button" className="btn danger" onClick={() => open({ kind: 'delete', task: t })}>
                      Delete
                    </button>
                  </>
                )}
              </div>
            </Card>
          )}
        </Async>
        {dialogs}
      </>
    );
  }

  return (
    <>
      <PageHead
        title="Tasks"

        actions={
          canAssign && (
            <button type="button" className="btn primary" onClick={() => open({ kind: 'new' })}>
              Assign task
            </button>
          )
        }
      />

      <AddFilterBar
        search={{ value: search, onChange: setSearch, placeholder: 'Search task or assignee…', ariaLabel: 'Search tasks' }}
        date={{ label: 'Deadline' }}
        tag={{
          label: 'Priority',
          multi: true,
          options: [
            { value: 'High', label: 'High' },
            { value: 'Medium', label: 'Medium' },
            { value: 'Low', label: 'Low' },
          ],
        }}
        value={filterVal}
        onApply={(next) => {
          setFilterVal(next);
          setPriorityFilter(next.tags?.length === 1 ? next.tags[0] : 'All');
        }}
        onClear={() => {
          setFilterVal({});
          setPriorityFilter('All');
        }}
      />

      <Async q={listQuery}>
        {(d) => {
          const term = search.trim().toLowerCase();
          const rows = (d.items || []).filter((t: any) => {
            if (filterVal.tags?.length && !filterVal.tags.includes(t.priority)) return false;
            if (!matchesDateRange(t.dueDate, filterVal)) return false;
            if (term && !String(t.title || '').toLowerCase().includes(term) && !String(t.assignedTo?.name || '').toLowerCase().includes(term)) return false;
            return true;
          });
          return (
          <Card title="Assigned tasks">
            <Table
              rows={rows}
              keyOf={(t: any) => t.id}
              empty="No tasks found."
              cols={[
                { h: 'Task', f: (t: any) => <Link to={`/tasks/${t.id}`}><b>{t.title}</b></Link> },
                { h: 'Assignee', f: (t: any) => t.assignedTo ? `${t.assignedTo.name} (${t.assignedTo.code})` : '—' },
                { h: 'Assigned by', f: (t: any) => `${t.assignedByName} (${t.assignedByRole === 'hr' ? 'HR' : 'Manager'})` },
                { h: 'Assigned', f: (t: any) => <span className="nowrap">{fdate(t.assignedDate)}</span> },
                { h: 'Deadline', f: (t: any) => <span className="nowrap">{fdate(t.dueDate)}</span> },
                { h: 'Priority', f: (t: any) => <Pill kind={t.priority === 'High' ? 'bad' : t.priority === 'Medium' ? 'warn' : 'info'}>{t.priority}</Pill> },
                { h: 'Status', f: (t: any) => <Pill>{t.status}</Pill> },
                { h: '', f: (t: any) => <Link className="btn sm" to={`/tasks/${t.id}`}>View</Link> },
              ]}
            />
          </Card>
          );
        }}
      </Async>

      {dialogs}
    </>
  );
}
