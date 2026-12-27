import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  NotificationActionLabel,
  NotificationTypeIcon,
  type NotificationItem,
} from '../components/NotificationBell';
import { Async, Card, Empty, PageHead, Pill } from '../components/ui';
import { useAction, useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { del, post } from '../services/api';
import { fdt } from '../services/format';

const PAGE_SIZE = 20;

interface NotificationInboxResponse {
  readonly items: readonly NotificationItem[];
  readonly unreadCount: number;
}

export function Notifications() {
  const navigate = useNavigate();
  const runAction = useAction();
  const { t } = useI18n();
  const [includeRead, setIncludeRead] = useState<'true' | 'false'>('true');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [offset, setOffset] = useState(0);

  const inboxQuery = useGet<NotificationInboxResponse>(
    `/notifications?limit=${PAGE_SIZE}&offset=${offset}&include_read=${includeRead}`,
  );

  const handleOpen = async (item: NotificationItem) => {
    if (!item.read) {
      await runAction(() => post(`/notifications/${item.id}/read`));
    }
    if (item.actionUrl) navigate(item.actionUrl);
  };

  return (
    <>
      <PageHead
        title={t('notif.title', 'Notifications')}
        actions={
          (inboxQuery.data?.unreadCount ?? 0) > 0 ? (
            <button
              type="button"
              className="btn"
              onClick={() => void runAction(() => post('/notifications/read-all'), 'All notifications marked as read')}
            >
              {t('notif.markAllRead', 'Mark all as read')}
            </button>
          ) : null
        }
      />

      <div className="filters">
        <select
          aria-label="Filter read status"
          value={includeRead}
          onChange={(e) => {
            setIncludeRead(e.target.value === 'false' ? 'false' : 'true');
            setOffset(0);
          }}
        >
          <option value="true">All notifications</option>
          <option value="false">Unread only</option>
        </select>
        <select
          aria-label="Filter notification type"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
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

      <Async q={inboxQuery}>
        {(data) => {
          const visibleItems =
            categoryFilter === 'all'
              ? data.items
              : data.items.filter((item) => item.type === categoryFilter);

          if (visibleItems.length === 0) {
            return <Empty>No notifications match these filters.</Empty>;
          }

          return (
            <Card title={`Inbox (${data.unreadCount} unread)`}>
              <div className="notif-page-list">
                {visibleItems.map((item) => (
                  <div key={item.id} className={`notif-item ${item.read ? 'is-read' : 'is-unread'}`}>
                    <div className={`notif-ic type-${item.type}`}>
                      <NotificationTypeIcon type={item.type} />
                    </div>
                    <div className="notif-body">
                      <div className="notif-title-row">
                        <div className="row">
                          <b>{item.title}</b>
                          {!item.read && <Pill kind="warn">Unread</Pill>}
                        </div>
                        <span className="sm muted">{fdt(item.createdAt)}</span>
                      </div>
                      <p className="notif-msg">{item.message}</p>
                      <div className="row">
                        {item.actionUrl && (
                          <button type="button" className="btn sm primary" onClick={() => void handleOpen(item)}>
                            {NotificationActionLabel(item)}
                          </button>
                        )}
                        {!item.read && (
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => void runAction(() => post(`/notifications/${item.id}/read`))}
                          >
                            Mark as read
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn sm ghost"
                          onClick={() => void runAction(() => del(`/notifications/${item.id}`), 'Notification deleted')}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="pager">
                <button
                  type="button"
                  className="btn sm"
                  disabled={offset === 0}
                  onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                >
                  Previous
                </button>
                <span className="sm">Page {Math.floor(offset / PAGE_SIZE) + 1}</span>
                <button
                  type="button"
                  className="btn sm"
                  disabled={data.items.length < PAGE_SIZE}
                  onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                >
                  Next
                </button>
              </div>
            </Card>
          );
        }}
      </Async>
    </>
  );
}
