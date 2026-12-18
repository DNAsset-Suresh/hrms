import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import {
  BellIcon,
  CalendarIcon,
  CheckCircle2Icon,
  ClipboardListIcon,
  ClockIcon,
  LifeBuoyIcon,
  MegaphoneIcon,
  TrendingUpIcon,
  UserCheckIcon,
} from './Icons';
import { useAction } from '../hooks/data';
import { del, get, post } from '../services/api';
import { fdt } from '../services/format';

export type NotificationItem = {
  id: string;
  _id: string;
  type:
    | 'task_assigned'
    | 'task_completed'
    | 'task_reminder'
    | 'onboarding_task'
    | 'leave_decision'
    | 'announcement'
    | 'hr_update'
    | 'work_progress'
    | 'work_issue';
  title: string;
  message: string;
  relatedEntity?: string;
  relatedId?: string;
  actionUrl?: string;
  metadata?: {
    taskTitle?: string;
    assignerName?: string;
    assignerRole?: string;
    assignedDate?: string;
    dueDate?: string;
  };
  read: boolean;
  createdAt: string;
};

export function NotificationTypeIcon({ type }: { type: NotificationItem['type'] }) {
  if (type === 'task_assigned') return <ClipboardListIcon size={16} />;
  if (type === 'task_completed') return <CheckCircle2Icon size={16} />;
  if (type === 'task_reminder') return <ClockIcon size={16} />;
  if (type === 'onboarding_task') return <UserCheckIcon size={16} />;
  if (type === 'leave_decision') return <CalendarIcon size={16} />;
  if (type === 'work_progress') return <TrendingUpIcon size={16} />;
  if (type === 'work_issue') return <LifeBuoyIcon size={16} />;
  return <MegaphoneIcon size={16} />;
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [ringing, setRinging] = useState(false);
  const ringTimerRef = useRef<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  const loc = useLocation();
  const act = useAction();
  const qc = useQueryClient();

  const countQuery = useQuery<{ unreadCount: number }>({
    queryKey: ['api', '/notifications/unread-count'],
    queryFn: () => get('/notifications/unread-count'),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  const listQuery = useQuery<{ items: NotificationItem[]; unreadCount: number }>({
    queryKey: ['api', '/notifications?limit=12'],
    queryFn: () => get('/notifications?limit=12'),
    enabled: open,
  });

  useEffect(() => {
    const socket = io({
      path: '/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });

    socket.on('notification:new', (payload: { notification: NotificationItem; unreadCount: number }) => {
      setRinging(true);
      if (ringTimerRef.current) window.clearTimeout(ringTimerRef.current);
      ringTimerRef.current = window.setTimeout(() => setRinging(false), 950);
      if (typeof payload?.unreadCount === 'number') {
        qc.setQueryData(['api', '/notifications/unread-count'], { unreadCount: payload.unreadCount });
      }
      if (payload?.notification) {
        qc.setQueryData<{ items: NotificationItem[]; unreadCount: number } | undefined>(
          ['api', '/notifications?limit=12'],
          (prev) => {
            if (!prev) return prev;
            const filtered = prev.items.filter((x) => x.id !== payload.notification.id);
            return {
              unreadCount: payload.unreadCount ?? prev.unreadCount + 1,
              items: [payload.notification, ...filtered].slice(0, 12),
            };
          },
        );
      }
      qc.invalidateQueries({ queryKey: ['api', '/notifications'] });
    });

    socket.on('notification:unread_count', (payload: { unreadCount: number }) => {
      if (typeof payload?.unreadCount === 'number') {
        qc.setQueryData(['api', '/notifications/unread-count'], { unreadCount: payload.unreadCount });
      }
      qc.invalidateQueries({ queryKey: ['api', '/notifications'] });
    });

    return () => {
      if (ringTimerRef.current) window.clearTimeout(ringTimerRef.current);
      socket.disconnect();
    };
  }, [qc]);

  useEffect(() => {
    setOpen(false);
  }, [loc.pathname]);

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
  const items = listQuery.data?.items || [];

  const handleOpenAction = async (n: NotificationItem) => {
    if (!n.read) {
      await act(() => post(`/notifications/${n.id}/read`));
    }
    setOpen(false);
    if (n.actionUrl) nav(n.actionUrl);
  };

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`icon-btn notif-btn ${ringing ? 'is-ringing' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        title="Notifications"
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
              <b>Notifications</b>
              {unreadCount > 0 && <span className="notif-count-tag">{unreadCount} unread</span>}
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                className="link sm"
                onClick={() => act(() => post('/notifications/read-all'), 'All notifications marked as read')}
              >
                Mark all as read
              </button>
            )}
          </div>

          <div className="notif-list">
            {listQuery.isLoading ? (
              <div className="loading" style={{ padding: 14 }}>
                <span className="spin" aria-hidden /> Loading…
              </div>
            ) : items.length === 0 ? (
              <div className="notif-empty muted sm">You are all caught up. No notifications yet.</div>
            ) : (
              items.map((n) => (
                <div key={n.id} className={`notif-item ${n.read ? 'is-read' : 'is-unread'}`}>
                  <div className={`notif-ic type-${n.type}`}>
                    <NotificationTypeIcon type={n.type} />
                  </div>
                  <div className="notif-body">
                    <div className="notif-title-row">
                      <b>{n.title}</b>
                      {!n.read && <span className="notif-unread-dot" title="Unread" />}
                    </div>
                    <p className="notif-msg">{n.message}</p>
                    <div className="notif-meta">
                      <span>{fdt(n.createdAt)}</span>
                      <div className="row">
                        {n.actionUrl && (
                          <button type="button" className="btn sm primary" onClick={() => void handleOpenAction(n)}>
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
                            className="btn sm ghost"
                            onClick={() => act(() => post(`/notifications/${n.id}/read`))}
                          >
                            Mark read
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn sm ghost"
                          aria-label={`Delete ${n.title}`}
                          title="Delete notification"
                          onClick={() => act(() => del(`/notifications/${n.id}`), 'Notification deleted')}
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
              View All Notifications
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
