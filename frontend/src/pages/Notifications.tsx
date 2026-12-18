import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Async, Card, Empty, FormModal, PageHead, Pill } from '../components/ui';
import { NotificationTypeIcon, type NotificationItem } from '../components/NotificationBell';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { del, post } from '../services/api';
import { fdt } from '../services/format';

export function Notifications() {
  const me = useMe();
  const isHr = me.user.role === 'hr';
  const nav = useNavigate();
  const act = useAction();
  const [unreadOnly, setUnreadOnly] = useState<'0' | '1'>('0');
  const [type, setType] = useState('all');
  const [page, setPage] = useState(1);
  const [dlg, open, close] = useDialog<boolean>();

  const q = useGet<{ items: NotificationItem[]; unreadCount: number; total: number; limit: number }>(
    `/notifications?page=${page}&limit=25&unreadOnly=${unreadOnly}&type=${type}`,
  );

  const handleOpen = async (n: NotificationItem) => {
    if (!n.read) await act(() => post(`/notifications/${n.id}/read`));
    if (n.actionUrl) nav(n.actionUrl);
  };

  return (
    <>
      <PageHead
        title="Notifications"

        actions={
          <>
            {isHr && (
              <button type="button" className="btn primary" onClick={() => open(true)}>
                Send announcement
              </button>
            )}
            {(q.data?.unreadCount ?? 0) > 0 && (
              <button
                type="button"
                className="btn"
                onClick={() => act(() => post('/notifications/read-all'), 'All notifications marked as read')}
              >
                Mark all as read
              </button>
            )}
            {(q.data?.total ?? 0) > 0 && (
              <button
                type="button"
                className="btn"
                onClick={() => act(() => del('/notifications/clear-read'), 'Read notifications cleared')}
              >
                Clear read
              </button>
            )}
          </>
        }
      />

      <div className="filters">
        <select
          aria-label="Filter read status"
          value={unreadOnly}
          onChange={(e) => { setUnreadOnly(e.target.value as '0' | '1'); setPage(1); }}
        >
          <option value="0">All notifications</option>
          <option value="1">Unread only</option>
        </select>
        <select
          aria-label="Filter notification type"
          value={type}
          onChange={(e) => { setType(e.target.value); setPage(1); }}
        >
          <option value="all">All categories</option>
          <option value="task_assigned">Task Assigned</option>
          <option value="task_reminder">Deadline Reminders</option>
          <option value="task_completed">Task Completed</option>
          <option value="onboarding_task">Onboarding Tasks</option>
          <option value="work_progress">Work Progress Updates</option>
          <option value="work_issue">Issue &amp; Requirement Reports</option>
          <option value="leave_decision">Leave Updates</option>
          <option value="announcement">Company Announcements</option>
          <option value="hr_update">HR Updates</option>
        </select>
      </div>

      <Async q={q}>
        {(d) =>
          !d.items.length ? (
            <Empty>No notifications match these filters.</Empty>
          ) : (
            <Card title={`Inbox (${d.unreadCount} unread)`}>
              <div className="notif-page-list">
                {d.items.map((n) => (
                  <div key={n.id} className={`notif-item ${n.read ? 'is-read' : 'is-unread'}`}>
                    <div className={`notif-ic type-${n.type}`}>
                      <NotificationTypeIcon type={n.type} />
                    </div>
                    <div className="notif-body">
                      <div className="notif-title-row">
                        <div className="row">
                          <b>{n.title}</b>
                          {!n.read && <Pill kind="warn">Unread</Pill>}
                        </div>
                        <span className="sm muted">{fdt(n.createdAt)}</span>
                      </div>
                      <p className="notif-msg">{n.message}</p>
                      <div className="row">
                        {n.actionUrl && (
                          <button type="button" className="btn sm primary" onClick={() => void handleOpen(n)}>
                            {n.type === 'task_assigned' || n.type === 'task_completed' || n.type === 'task_reminder'
                              ? 'View Task'
                              : n.type === 'work_progress' || n.type === 'work_issue' || n.relatedEntity === 'WorkReport'
                                ? 'View Details'
                                : 'Open'}
                          </button>
                        )}
                        {!n.read && (
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => act(() => post(`/notifications/${n.id}/read`))}
                          >
                            Mark as read
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn sm ghost"
                          onClick={() => act(() => del(`/notifications/${n.id}`), 'Notification deleted')}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="pager">
                <span className="sm muted">{d.total} total</span>
                <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <span className="sm">Page {page} of {Math.max(1, Math.ceil(d.total / (d.limit || 25)))}</span>
                <button className="btn sm" disabled={page * (d.limit || 25) >= d.total} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            </Card>
          )
        }
      </Async>

      {dlg && (
        <FormModal
          title="Send company announcement / HR update"
          ok="Send notification"
          onClose={close}
          fields={[
            { n: 'kind', l: 'Category', t: 'select', o: [['announcement', 'Company announcement'], ['hr_update', 'Important HR update']] },
            { n: 'title', l: 'Title', req: true },
            { n: 'message', l: 'Message', t: 'textarea', req: true },
          ]}
          onSubmit={(v) => act(() => post('/notifications/announce', v), 'Announcement sent to active employees')}
        />
      )}
    </>
  );
}
