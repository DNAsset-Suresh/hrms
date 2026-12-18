import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '../src/config/db.js';
import { notifications, onboardings } from '../src/db/schema/index.js';
import { todayIST } from '../src/utils/dates.js';
import { disconnect, login, resetDb, world, type Agent } from './helpers.js';

let w: Awaited<ReturnType<typeof world>>;
let hr: Agent, mgr: Agent, e1: Agent, e2: Agent, other: Agent;

beforeAll(async () => {
  await resetDb();
  w = await world();
  [hr, mgr, e1, e2, other] = await Promise.all([
    login(w.hr.email),
    login(w.mgr.email),
    login(w.e1.email),
    login(w.e2.email),
    login(w.other.email),
  ]);
});
afterAll(disconnect);

describe('HR and Manager Task Assignment & Notifications', () => {
  let e1TaskId = '';
  let e1NotifId = '';
  let e2NotifId = '';

  it('HR assigns a task to Employee A -> only Employee A receives "New Task Assigned" with View Task URL', async () => {
    const due = todayIST();
    const res = await hr.post('/tasks', {
      title: 'Submit Q4 compliance checklist',
      description: 'Upload signed declaration before deadline.',
      assignedTo: w.e1.id,
      dueDate: due,
      priority: 'High',
    });
    expect(res.status).toBe(201);
    e1TaskId = res.body.id;

    // Employee A sees unread count = 1 (plus no unrelated notifications)
    const countA = await e1.get('/notifications/unread-count');
    expect(countA.status).toBe(200);
    expect(countA.body.unreadCount).toBeGreaterThanOrEqual(1);

    const listA = await e1.get('/notifications');
    expect(listA.status).toBe(200);
    const assignedNotif = listA.body.items.find((n: any) => n.type === 'task_assigned' && n.relatedId === e1TaskId);
    expect(assignedNotif).toBeTruthy();
    expect(assignedNotif.title).toBe('New Task Assigned');
    expect(assignedNotif.message).toContain('Submit Q4 compliance checklist');
    expect(assignedNotif.message).toContain('Hema HR');
    expect(assignedNotif.message).toContain('(HR)');
    expect(assignedNotif.actionUrl).toBe(`/tasks/${e1TaskId}`);
    expect(assignedNotif.metadata.assignerRole).toBe('HR');
    expect(assignedNotif.metadata.dueDate).toBe(due);
    e1NotifId = assignedNotif.id;

    // Employee B must not receive Employee A's notification
    const listB = await e2.get('/notifications');
    expect(listB.status).toBe(200);
    expect(listB.body.items.some((n: any) => n.relatedId === e1TaskId)).toBe(false);

    // Employee A clicks "View Task" -> opens correct task
    const taskDetail = await e1.get(`/tasks/${e1TaskId}`);
    expect(taskDetail.status).toBe(200);
    expect(taskDetail.body.title).toBe('Submit Q4 compliance checklist');

    // Employee B cannot view Employee A's task
    expect((await e2.get(`/tasks/${e1TaskId}`)).status).toBe(404);
  });

  it('Manager assigns a task to direct report Employee B -> Employee B receives Manager notification; Manager blocked for outsider', async () => {
    // Manager cannot assign to outsider (not a direct report)
    const blocked = await mgr.post('/tasks', {
      title: 'Unauthorized task',
      assignedTo: w.other.id,
      dueDate: todayIST(),
      priority: 'Low',
    });
    expect(blocked.status).toBe(403);

    // Employee cannot assign tasks
    expect(
      (await e1.post('/tasks', { title: 'Self assign', assignedTo: w.e2.id, dueDate: todayIST() })).status,
    ).toBe(403);

    // Manager assigns to direct report Employee B (e2)
    const res = await mgr.post('/tasks', {
      title: 'Prepare sprint demo',
      description: 'Demo new module on Friday.',
      assignedTo: w.e2.id,
      dueDate: todayIST(),
      priority: 'Medium',
    });
    expect(res.status).toBe(201);
    const e2TaskId = res.body.id;

    const listB = await e2.get('/notifications');
    const nB = listB.body.items.find((n: any) => n.type === 'task_assigned' && n.relatedId === e2TaskId);
    expect(nB).toBeTruthy();
    expect(nB.title).toBe('New Task Assigned');
    expect(nB.message).toContain('Prepare sprint demo');
    expect(nB.message).toContain('Manoj Manager');
    expect(nB.message).toContain('(Manager)');
    expect(nB.metadata.assignerRole).toBe('Manager');
    e2NotifId = nB.id;

    // Employee A must not receive Employee B's notification
    const listA = await e1.get('/notifications');
    expect(listA.body.items.some((n: any) => n.relatedId === e2TaskId)).toBe(false);
  });

  it('validates notification ownership on mark-read, decrements unread count, and avoids duplicate reminders', async () => {
    // Employee A cannot mark Employee B's notification as read
    expect((await e1.post(`/notifications/${e2NotifId}/read`)).status).toBe(404);

    const before = (await e1.get('/notifications/unread-count')).body.unreadCount;
    const marked = await e1.post(`/notifications/${e1NotifId}/read`);
    expect(marked.status).toBe(200);
    expect(marked.body.read).toBe(true);
    expect(marked.body.unreadCount).toBe(before - 1);

    // Calling notifications again does not duplicate the task_reminder for e1TaskId
    await e1.get('/notifications').expect(200);
    await e1.get('/notifications').expect(200);
    const [remRow] = await getDb()
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(
        and(
          eq(notifications.recipientEmployeeId, w.e1.id),
          eq(notifications.type, 'task_reminder'),
          eq(notifications.relatedId, e1TaskId),
        ),
      );
    expect(remRow?.n).toBe(1);

    // Mark all read clears remaining unread count
    const allRead = await e1.post('/notifications/read-all');
    expect(allRead.status).toBe(200);
    expect(allRead.body.unreadCount).toBe(0);
  });

  it('generates notifications on task completion, onboarding task assignment, leave decision, and HR announcement', async () => {
    // Task completed -> assigner (HR) notified
    await e1.patch(`/tasks/${e1TaskId}/status`, { status: 'Completed' }).expect(200);
    const hrNotifs = await hr.get('/notifications');
    expect(hrNotifs.body.items.some((n: any) => n.type === 'task_completed' && n.relatedId === e1TaskId)).toBe(true);

    // Onboarding task assigned by HR -> employee notified
    const [ob] = await getDb().select().from(onboardings).where(eq(onboardings.employeeId, w.e1.id)).limit(1);
    expect(ob).toBeTruthy();
    await hr
      .post(`/talent/onboarding/${ob!.id}/tasks`, {
        title: 'Upload degree certificate',
        owner: 'Employee',
        dueDate: todayIST(),
      })
      .expect(200);
    const e1AfterOb = await e1.get('/notifications');
    expect(e1AfterOb.body.items.some((n: any) => n.type === 'onboarding_task' && n.message.includes('Upload degree certificate'))).toBe(true);

    // Leave approved -> requesting employee notified
    const lv = await e2.post('/leave', { type: 'CL', from: '2026-12-22', to: '2026-12-22', reason: 'Personal' }).expect(201);
    await mgr.post(`/leave/${lv.body._id}/approve`).expect(200);
    const e2AfterLeave = await e2.get('/notifications');
    expect(e2AfterLeave.body.items.some((n: any) => n.type === 'leave_decision' && n.relatedId === lv.body._id)).toBe(true);

    // HR Announcement (non-HR blocked)
    expect((await mgr.post('/notifications/announce', { kind: 'announcement', title: 'No', message: 'No' })).status).toBe(403);
    const ann = await hr.post('/notifications/announce', {
      kind: 'announcement',
      title: 'Annual Townhall',
      message: 'Join us on Friday at 4 PM.',
    });
    expect(ann.status).toBe(201);
    const otherList = await other.get('/notifications');
    expect(otherList.body.items.some((n: any) => n.type === 'announcement' && n.title === 'Annual Townhall')).toBe(true);
  });
});
