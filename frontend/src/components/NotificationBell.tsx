import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAction } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { del, get, post } from '../services/api';
import { fdt } from '../services/format';
import { BellIcon, CheckCircle2Icon } from './icons/ActionIcons';
import {
  CalendarIcon,
  ClipboardListIcon,
  ClockIcon,
  LifeBuoyIcon,
  MegaphoneIcon,
  TrendingUpIcon,
  UserCheckIcon,
} from './icons/DomainIcons';

export interface NotificationItem {
  readonly id: string;
  readonly _id: string;
  readonly type:
    | 'task_assigned'
    | 'task_completed'
    | 'task_reminder'
    | 'onboarding_task'
    | 'leave_decision'
    | 'announcement'
    | 'hr_update'
    | 'work_progress'
    | 'work_issue';
  readonly title: string;
  readonly message: string;
  readonly relatedEntity?: string | null;
  readonly relatedId?: string | null;
  readonly actionUrl?: string | null;
  readonly read: boolean;
  readonly createdAt: string;
}

const POLL_INTERVAL_MS = 30_000;

export function NotificationTypeIcon({ type }: { readonly type: NotificationItem['type'] }) {
  if (type === 'task_assigned') return <ClipboardListIcon size={16} />;
  if (type === 'task_completed') return <CheckCircle2Icon size={16} />;
  if (type === 'task_reminder') return <ClockIcon size={16} />;
  if (type === 'onboarding_task') return <UserCheckIcon size={16} />;
  if (type === 'leave_decision') return <CalendarIcon size={16} />;
  if (type === 'work_progress') return <TrendingUpIcon size={16} />;
  if (type === 'work_issue') return <LifeBuoyIcon size={16} />;
  return <MegaphoneIcon size={16} />;
}

export function NotificationActionLabel(item: NotificationItem): string {
  if (item.type === 'task_assigned' || item.type === 'task_completed' || item.type === 'task_reminder') {
    return 'View Task';
  }
  if (item.type === 'work_progress' || item.type === 'work_issue' || item.relatedEntity === 'WorkReport') {
    return 'View Details';
  }
  return 'Open';
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const runAction = useAction();
  const { t } = useI18n();

  const countQuery = useQuery<{ unreadCount: number }>({
    queryKey: ['api', '/notifications/unread-count'],
    queryFn: () => get<{ unreadCount: number }>('/notifications/unread-count'),
    refetchInterval: POLL_INTERVAL_MS,
    refetchOnWindowFocus: true,
  });

  const listQuery = useQuery<{ items: NotificationItem[]; unreadCount: number }>({
    queryKey: ['api', '/notifications', 'bell'],
    queryFn: () =>
      get<{ items: NotificationItem[]; unreadCount: number }>('/notifications?limit=12&offset=0&include_read=true'),
    enabled: open,
  });

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const unreadCount = listQuery.data?.unreadCount ?? countQuery.data?.unreadCount ?? 0;
  const items = listQuery.data?.items ?? [];

  const handleOpenAction = async (item: NotificationItem) => {
    if (!item.read) {
      await runAction(() => post(`/notifications/${item.id}/read`));
    }
    setOpen(false);
    if (item.actionUrl) navigate(item.actionUrl);
  };

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className="icon-btn notif-btn"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        title={t('notif.title', 'Notifications')}
      >
        <BellIcon size={18} />
        {unreadCount > 0 && (
          <span className="notif-badge" aria-hidden="true">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="notif-panel" role="region" aria-label="Notifications">
          <div className="notif-head">
            <div className="row">
              <b>{t('notif.title', 'Notifications')}</b>
              {unreadCount > 0 && <span className="notif-count-tag">{unreadCount} unread</span>}
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                className="link sm"
                onClick={() => void runAction(() => post('/notifications/read-all'), 'All notifications marked as read')}
              >
                {t('notif.markAllRead', 'Mark all as read')}
              </button>
            )}
          </div>

          <div className="notif-list">
            {listQuery.isLoading ? (
              <div className="loading" style={{ padding: 14 }}>
                <span className="spin" aria-hidden /> Loading…
              </div>
            ) : items.length === 0 ? (
              <div className="notif-empty muted sm">{t('notif.empty', 'You are all caught up. No notifications yet.')}</div>
            ) : (
              items.map((item) => (
                <div key={item.id} className={`notif-item ${item.read ? 'is-read' : 'is-unread'}`}>
                  <div className={`notif-ic type-${item.type}`}>
                    <NotificationTypeIcon type={item.type} />
                  </div>
                  <div className="notif-body">
                    <div className="notif-title-row">
                      <b>{item.title}</b>
                      {!item.read && <span className="notif-unread-dot" title="Unread" />}
                    </div>
                    <p className="notif-msg">{item.message}</p>
                    <div className="notif-meta">
                      <span>{fdt(item.createdAt)}</span>
                      <div className="row">
                        {item.actionUrl && (
                          <button type="button" className="btn sm primary" onClick={() => void handleOpenAction(item)}>
                            {NotificationActionLabel(item)}
                          </button>
                        )}
                        {!item.read && (
                          <button
                            type="button"
                            className="btn sm ghost"
                            onClick={() => void runAction(() => post(`/notifications/${item.id}/read`))}
                          >
                            Mark read
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn sm ghost"
                          aria-label={`Delete ${item.title}`}
                          title="Delete notification"
                          onClick={() => void runAction(() => del(`/notifications/${item.id}`), 'Notification deleted')}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="notif-foot">
            <Link className="btn sm" to="/notifications" onClick={() => setOpen(false)}>
              {t('notif.viewAll', 'View All Notifications')}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
