import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '../src/config/db.js';
import { tasks } from '../src/db/schema/index.js';
import { todayIST } from '../src/utils/dates.js';
import { disconnect, login, resetDb, world, type Agent } from './helpers.js';

let w: Awaited<ReturnType<typeof world>>;
let hr: Agent, mgr: Agent, e1: Agent, e2: Agent;

beforeAll(async () => {
  await resetDb();
  w = await world();
  [hr, mgr, e1, e2] = await Promise.all([
    login(w.hr.email),
    login(w.mgr.email),
    login(w.e1.email),
    login(w.e2.email),
  ]);
});
afterAll(disconnect);

describe('Work Progress Reporting workflow with HR notifications', () => {
  let assignedTaskId = '';
  let progressReportId = '';
  let issueReportId = '';

  it('employee submits work progress, updates task status, and HR receives View Details notification', async () => {
    const taskRes = await hr.post('/tasks', {
      title: 'Finalize onboarding playbook',
      assignedTo: w.e1.id,
      dueDate: todayIST(),
      priority: 'High',
    });
    expect(taskRes.status).toBe(201);
    assignedTaskId = taskRes.body.id;

    const progRes = await e1.post('/work-reports/progress', {
      taskId: assignedTaskId,
      completionPct: 65,
      taskStatus: 'In Progress',
      description: 'Completed sections 1 and 2; drafting checklist.',
      remarks: 'On track for today.',
    });
    expect(progRes.status).toBe(201);
    progressReportId = progRes.body.id;
    expect(progRes.body.completionPct).toBe(65);
    expect(progRes.body.status).toBe('Pending');

    // Assigned task status updated
    const [updatedTask] = await getDb().select().from(tasks).where(eq(tasks.id, assignedTaskId)).limit(1);
    expect(updatedTask?.status).toBe('In Progress');

    // HR receives work_progress notification with employee name, code, task, and View Details URL
    const hrNotifs = await hr.get('/notifications');
    expect(hrNotifs.status).toBe(200);
    const n = hrNotifs.body.items.find((x: any) => x.type === 'work_progress' && x.relatedId === progressReportId);
    expect(n).toBeTruthy();
    expect(n.title).toBe('Work Progress Update');
    expect(n.message).toContain(w.e1.code);
    expect(n.message).toContain('Esha One');
    expect(n.message).toContain('Finalize onboarding playbook');
    expect(n.actionUrl).toBe(`/work-reports/${progressReportId}`);

    // Other employee does NOT receive HR notification
    const e2Notifs = await e2.get('/notifications');
    expect(e2Notifs.body.items.some((x: any) => x.relatedId === progressReportId)).toBe(false);

    // HR clicks View Details and reviews submission
    const detail = await hr.get(`/work-reports/${progressReportId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.completionPct).toBe(65);

    const rev = await hr.post(`/work-reports/${progressReportId}/respond`, {
      status: 'Resolved',
      comment: 'Great progress, thank you!',
    });
    expect(rev.status).toBe(200);
    expect(rev.body.status).toBe('Resolved');
    expect(rev.body.responses).toHaveLength(1);
  });

  it('employee reports an issue/requirement, HR gets notified, updates status, and employee sees response', async () => {
    const issueRes = await e1.post('/work-reports/issues', {
      issueCategory: 'Resource / Material',
      title: 'Need test device for QA',
      taskId: assignedTaskId,
      description: 'Require an Android test handset to verify mobile flows.',
    });
    expect(issueRes.status).toBe(201);
    issueReportId = issueRes.body.id;
    expect(issueRes.body.status).toBe('Pending');

    // HR receives work_issue notification
    const hrNotifs = await hr.get('/notifications');
    const n = hrNotifs.body.items.find((x: any) => x.type === 'work_issue' && x.relatedId === issueReportId);
    expect(n).toBeTruthy();
    expect(n.title).toContain('Resource / Material');
    expect(n.message).toContain(w.e1.code);
    expect(n.actionUrl).toBe(`/work-reports/${issueReportId}`);

    // Non-HR cannot respond/update issue status
    expect((await e1.post(`/work-reports/${issueReportId}/respond`, { status: 'Resolved' })).status).toBe(403);
    expect((await mgr.post(`/work-reports/${issueReportId}/respond`, { status: 'Resolved' })).status).toBe(403);

    // Employee B cannot view Employee A's report
    expect((await e2.get(`/work-reports/${issueReportId}`)).status).toBe(404);

    // HR updates status to In Progress then Resolved with comment
    await hr.post(`/work-reports/${issueReportId}/respond`, {
      status: 'In Progress',
      comment: 'Coordinating with IT inventory.',
    }).expect(200);

    await hr.post(`/work-reports/${issueReportId}/respond`, {
      status: 'Resolved',
      comment: 'Test device issued from IT desk.',
    }).expect(200);

    // Employee sees HR responses and Resolved status
    const e1View = await e1.get(`/work-reports/${issueReportId}`);
    expect(e1View.status).toBe(200);
    expect(e1View.body.status).toBe('Resolved');
    expect(e1View.body.responses).toHaveLength(2);
    expect(e1View.body.responses[1].text).toBe('Test device issued from IT desk.');

    const e1Notifs = await e1.get('/notifications');
    expect(e1Notifs.body.items.some((x: any) => x.type === 'hr_update' && x.relatedId === issueReportId)).toBe(true);
  });
});
