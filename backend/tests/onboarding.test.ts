import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '../src/config/db.js';
import { onboardingTasks, settings } from '../src/db/schema/index.js';
import { disconnect, login, person, resetDb, world, type Agent } from './helpers.js';

let w: Awaited<ReturnType<typeof world>>;
let hr: Agent, mgr: Agent, e1: Agent;

beforeAll(async () => {
  await resetDb();
  w = await world();
  [hr, mgr, e1] = await Promise.all([
    login(w.hr.email),
    login(w.mgr.email),
    login(w.e1.email),
  ]);
});
afterAll(disconnect);

describe('Onboarding checklist checkboxes, progress & permissions', () => {
  it('saves employee task completion, updates progress, persists on reload, and allows unchecking', async () => {
    const before = await e1.get('/talent/onboarding');
    expect(before.status).toBe(200);
    const ob = before.body.items.find((x: any) => String(x.employeeId?._id) === w.e1.id);
    expect(ob).toBeTruthy();
    expect(ob.progress.done).toBe(0);
    const total = ob.progress.total;
    const empTask = ob.tasks.find((t: any) => t.owner === 'Employee');
    expect(empTask).toBeTruthy();

    // Check task -> doneAt saved, progress incremented
    const checked = await e1.post(`/talent/onboarding/${ob._id}/tasks/${empTask._id}`, { done: true });
    expect(checked.status).toBe(200);
    expect(checked.body.progress.done).toBe(1);
    expect(checked.body.progress.total).toBe(total);

    // Reload -> saved state remains
    const reloaded = await e1.get('/talent/onboarding');
    const obReloaded = reloaded.body.items.find((x: any) => String(x._id) === String(ob._id));
    expect(obReloaded.progress.done).toBe(1);
    expect(obReloaded.tasks.find((t: any) => String(t._id) === String(empTask._id)).doneAt).toBeTruthy();

    // Duplicate toggle idempotency
    const dup = await e1.post(`/talent/onboarding/${ob._id}/tasks/${empTask._id}`, { done: true });
    expect(dup.status).toBe(200);
    expect(dup.body.progress.done).toBe(1);

    // Uncheck task -> doneAt cleared, progress decremented to 0
    const unchecked = await e1.post(`/talent/onboarding/${ob._id}/tasks/${empTask._id}`, { done: false });
    expect(unchecked.status).toBe(200);
    expect(unchecked.body.progress.done).toBe(0);

    const [afterUncheckTask] = await getDb()
      .select()
      .from(onboardingTasks)
      .where(and(eq(onboardingTasks.onboardingId, String(ob._id)), eq(onboardingTasks.id, String(empTask._id))))
      .limit(1);
    expect(afterUncheckTask?.doneAt).toBeFalsy();
  });

  it('enforces role-based permissions for HR, Manager, and Employee tasks', async () => {
    const list = await hr.get('/talent/onboarding');
    const obE1 = list.body.items.find((x: any) => String(x.employeeId?._id) === w.e1.id);
    const obOther = list.body.items.find((x: any) => String(x.employeeId?._id) === w.other.id);

    const hrTask = obE1.tasks.find((t: any) => t.owner === 'HR');
    const itTask = obE1.tasks.find((t: any) => t.owner === 'IT');
    const mgrTask = obE1.tasks.find((t: any) => t.owner === 'Manager');
    const otherEmpTask = obOther.tasks.find((t: any) => t.owner === 'Employee');

    // Employee cannot tick HR/IT/Manager tasks or another employee's tasks
    expect((await e1.post(`/talent/onboarding/${obE1._id}/tasks/${hrTask._id}`, { done: true })).status).toBe(403);
    expect((await e1.post(`/talent/onboarding/${obE1._id}/tasks/${itTask._id}`, { done: true })).status).toBe(403);
    expect((await e1.post(`/talent/onboarding/${obE1._id}/tasks/${mgrTask._id}`, { done: true })).status).toBe(403);
    expect((await e1.post(`/talent/onboarding/${obOther._id}/tasks/${otherEmpTask._id}`, { done: true })).status).toBe(403);

    // Manager can tick Manager tasks for direct report e1, but not HR tasks or non-report tasks
    const mgrOk = await mgr.post(`/talent/onboarding/${obE1._id}/tasks/${mgrTask._id}`, { done: true });
    expect(mgrOk.status).toBe(200);
    expect(mgrOk.body.progress.done).toBe(1);
    expect((await mgr.post(`/talent/onboarding/${obE1._id}/tasks/${hrTask._id}`, { done: true })).status).toBe(403);
    expect((await mgr.post(`/talent/onboarding/${obOther._id}/tasks/${otherEmpTask._id}`, { done: true })).status).toBe(403);

    // HR can complete and uncheck all tasks (including HR and IT tasks)
    const hrOk = await hr.post(`/talent/onboarding/${obE1._id}/tasks/${hrTask._id}`, { done: true });
    expect(hrOk.status).toBe(200);
    expect(hrOk.body.progress.done).toBe(2);
    const hrUncheck = await hr.post(`/talent/onboarding/${obE1._id}/tasks/${hrTask._id}`, { done: false });
    expect(hrUncheck.status).toBe(200);
    expect(hrUncheck.body.progress.done).toBe(1);
  });

  it('allows IT department users to view and complete IT-assigned onboarding tasks (including overdue tasks)', async () => {
    await getDb()
      .update(settings)
      .set({ departments: sql`array_append(${settings.departments}, 'IT')` })
      .where(eq(settings.id, 'company'));
    const itPerson = await person({ name: 'Isha IT', email: 'isha.it@example.in', role: 'employee', dept: 'IT' });
    const itAgent = await login(itPerson.email);

    const list = await itAgent.get('/talent/onboarding');
    expect(list.status).toBe(200);
    const obE1 = list.body.items.find((x: any) => String(x.employeeId?._id) === w.e1.id);
    expect(obE1).toBeTruthy();

    const itTask = obE1.tasks.find((t: any) => t.owner === 'IT');
    const hrTask = obE1.tasks.find((t: any) => t.owner === 'HR');
    expect(itTask).toBeTruthy();

    // IT user can complete overdue IT task
    const doneRes = await itAgent.post(`/talent/onboarding/${obE1._id}/tasks/${itTask._id}`, { done: true });
    expect(doneRes.status).toBe(200);
    expect(doneRes.body.tasks.find((t: any) => String(t._id) === String(itTask._id)).doneAt).toBeTruthy();

    // IT user cannot complete HR task
    expect((await itAgent.post(`/talent/onboarding/${obE1._id}/tasks/${hrTask._id}`, { done: true })).status).toBe(403);

    // IT user can uncheck their IT task
    const undoRes = await itAgent.post(`/talent/onboarding/${obE1._id}/tasks/${itTask._id}`, { done: false });
    expect(undoRes.status).toBe(200);
    expect(undoRes.body.tasks.find((t: any) => String(t._id) === String(itTask._id)).doneAt).toBeFalsy();
  });
});
