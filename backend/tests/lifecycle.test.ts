import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { getDb } from '../src/config/db.js';
import {
  assets,
  benefitEnrollments,
  employees,
  enrollments,
  exits,
  onboardings,
  requisitions,
  sessions,
  users,
} from '../src/db/schema/index.js';
import { disconnect, getApp, login, person, resetDb, world, PASSWORD, type Agent } from './helpers.js';
import { addDays, todayIST } from '../src/utils/dates.js';

let w: Awaited<ReturnType<typeof world>>;
let hr: Agent, hr2: Agent, mgr: Agent;
beforeAll(async () => {
  await resetDb();
  w = await world();
  [hr, hr2, mgr] = await Promise.all([login(w.hr.email), login(w.hr2.email), login(w.mgr.email)]);
});
afterAll(disconnect);

async function candidateWithAcceptedOffer(reqId: string, name: string, email: string) {
  const c = await hr.post('/talent/candidates', { requisitionId: reqId, name, email, expectedCtc: 1500000 });
  expect(c.status).toBe(201);
  for (const s of ['Screening', 'Interview', 'Offer']) await hr.post(`/talent/candidates/${c.body._id}/stage`, { stage: s }).expect(200);
  const o = await hr.post('/talent/offers', { candidateId: c.body._id, template: 'engineering', designation: 'Engineer', joiningDate: addDays(todayIST(), 14), ctc: 1500000 });
  expect(o.status).toBe(201);
  expect(o.body.versions[0].body).toContain(name);
  await hr.post(`/talent/offers/${o.body._id}/status`, { status: 'Sent' }).expect(200);
  await hr.post(`/talent/offers/${o.body._id}/status`, { status: 'Accepted' }).expect(200);
  return c.body._id as string;
}

describe('recruitment and hire', () => {
  it('enforces the candidate stage machine and offer prerequisites', async () => {
    const r = await hr.post('/talent/requisitions', { title: 'QA', dept: 'Engineering', openings: 1 });
    const c = await hr.post('/talent/candidates', { requisitionId: r.body._id, name: 'Quinn', email: 'quinn@example.in' });
    expect((await hr.post(`/talent/candidates/${c.body._id}/stage`, { stage: 'Offer' })).status).toBe(422);
    expect((await hr.post(`/talent/candidates/${c.body._id}/hire`, { state: 'Karnataka' })).status).toBe(422);
    expect((await hr.post('/talent/offers', { candidateId: c.body._id, template: 'general', designation: 'QA', joiningDate: addDays(todayIST(), 10), ctc: 800000 })).status).toBe(422);
  });
  it('AI polishing fails safely when not configured and keeps the draft', async () => {
    const r = await hr.post('/talent/requisitions', { title: 'Analyst', dept: 'Finance', openings: 1 });
    const c = await hr.post('/talent/candidates', { requisitionId: r.body._id, name: 'Anu', email: 'anu@example.in' });
    for (const s of ['Screening', 'Interview', 'Offer']) await hr.post(`/talent/candidates/${c.body._id}/stage`, { stage: s });
    const o = await hr.post('/talent/offers', { candidateId: c.body._id, template: 'finance', designation: 'Analyst', joiningDate: addDays(todayIST(), 10), ctc: 900000 });
    const p = await hr.post(`/talent/offers/${o.body._id}/polish`);
    expect(p.status).toBe(503);
    const after = await hr.get('/talent/offers');
    expect(after.body.items.find((x: any) => x._id === o.body._id).versions).toHaveLength(1);
  });
  it('cannot overfill a requisition under concurrent hires', async () => {
    const r = await hr.post('/talent/requisitions', { title: 'Backend', dept: 'Engineering', openings: 1 });
    const a = await candidateWithAcceptedOffer(r.body._id, 'Aarav Candidate', 'aarav@example.in');
    const b = await candidateWithAcceptedOffer(r.body._id, 'Bela Candidate', 'bela@example.in');
    const [x, y] = await Promise.all([hr.post(`/talent/candidates/${a}/hire`, { state: 'Karnataka', managerId: w.mgr.id }), hr2.post(`/talent/candidates/${b}/hire`, { state: 'Karnataka', managerId: w.mgr.id })]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const [reqRow] = await getDb().select().from(requisitions).where(eq(requisitions.id, r.body._id)).limit(1);
    expect(reqRow!.filled).toBe(1);
    expect(reqRow!.status).toBe('Filled');
    const [empCnt] = await getDb()
      .select({ n: sql<number>`count(*)::int` })
      .from(employees)
      .where(inArray(employees.email, ['aarav@example.in', 'bela@example.in']));
    expect(empCnt?.n).toBe(1);
  });
  it('hires a candidate exactly once and creates every linked record', async () => {
    const r = await hr.post('/talent/requisitions', { title: 'Frontend', dept: 'Engineering', openings: 3 });
    const c = await candidateWithAcceptedOffer(r.body._id, 'Chitra Candidate', 'chitra@example.in');
    const res = await Promise.all([hr.post(`/talent/candidates/${c}/hire`, { state: 'Karnataka' }), hr2.post(`/talent/candidates/${c}/hire`, { state: 'Karnataka' })]);
    const ok = res.find((x) => x.status === 201)!;
    expect(res.map((x) => x.status).sort()).toEqual([201, 409]);
    const [reqRow2] = await getDb().select().from(requisitions).where(eq(requisitions.id, r.body._id)).limit(1);
    expect(reqRow2!.filled).toBe(1);
    const [emp] = await getDb().select().from(employees).where(eq(employees.id, ok.body.employeeId)).limit(1);
    expect(emp!.ctcPaise).toBe(150000000);
    const [obRow] = await getDb().select({ id: onboardings.id }).from(onboardings).where(eq(onboardings.employeeId, emp!.id)).limit(1);
    const [benRow] = await getDb().select({ id: benefitEnrollments.id }).from(benefitEnrollments).where(eq(benefitEnrollments.employeeId, emp!.id)).limit(1);
    const [enrRow] = await getDb().select({ id: enrollments.id }).from(enrollments).where(eq(enrollments.employeeId, emp!.id)).limit(1);
    expect(obRow).toBeTruthy();
    expect(benRow).toBeTruthy();
    expect(enrRow).toBeTruthy();
    // The one-time setup link works once.
    const token = new URL(ok.body.setupUrl).searchParams.get('token');
    const s1 = await request(getApp()).post('/api/v1/auth/setup').send({ token, password: 'Fresh-start-2026a' });
    expect(s1.status).toBe(200);
    const s2 = await request(getApp()).post('/api/v1/auth/setup').send({ token, password: 'Fresh-start-2026b' });
    expect(s2.status).toBeGreaterThanOrEqual(400);
    await login('chitra@example.in', 'Fresh-start-2026a');
  });
});

describe('assets', () => {
  it('registers each serial once and assigns an asset to one person at a time', async () => {
    const a = await hr.post('/assets', { type: 'Laptop', model: 'ThinkPad', serial: 'SN-123', purchaseDate: '2026-01-10', value: 80000 });
    expect(a.status).toBe(201);
    expect((await hr.post('/assets', { type: 'Laptop', model: 'ThinkPad', serial: 'sn-123', purchaseDate: '2026-01-10', value: 80000 })).status).toBe(409);
    const [x, y] = await Promise.all([hr.post(`/assets/${a.body._id}/assign`, { employeeId: w.e1.id }), hr2.post(`/assets/${a.body._id}/assign`, { employeeId: w.e2.id })]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    const e1 = await login(w.e1.email);
    const e2 = await login(w.e2.email);
    const seen = (await e1.get('/assets')).body.items.length + (await e2.get('/assets')).body.items.length;
    expect(seen).toBe(1);
    expect((await e1.get('/assets')).body.items[0]?.valuePaise).toBeUndefined();
  });
});

describe('offboarding and settlement', () => {
  it('blocks settlement until clearance is complete, then exits the employee and revokes access', async () => {
    const leaver = await person({ name: 'Lata Leaver', email: 'lata@example.in', role: 'employee', managerId: w.mgr.id, doj: '2023-01-02' });
    const me = await login(leaver.email);
    const other = await login(leaver.email); // a second device
    const lwd = todayIST();
    const r = await me.post('/exits/resign', { reason: 'Moving cities', proposedLwd: lwd });
    expect(r.status).toBe(201);
    expect((await me.post('/exits/resign', { reason: 'again', proposedLwd: lwd })).status).toBe(409);
    expect((await me.post(`/exits/${r.body._id}/decide`, { decision: 'approve' })).status).toBe(403);
    await mgr.post(`/exits/${r.body._id}/decide`, { decision: 'approve', lwd }).expect(200);
    const [leaverEmp] = await getDb().select().from(employees).where(eq(employees.id, leaver.id)).limit(1);
    expect(leaverEmp!.status).toBe('Notice');

    const asset = await hr.post('/assets', { type: 'Phone', model: 'Pixel', serial: 'PX-9', purchaseDate: '2026-02-01', value: 30000 });
    await hr.post(`/assets/${asset.body._id}/assign`, { employeeId: leaver.id }).expect(200);

    const pv = await hr.get(`/exits/${r.body._id}/settlement`);
    expect(pv.status).toBe(200);
    expect(pv.body.final).toBe(false);
    expect(pv.body.pendingAssets).toHaveLength(1);
    expect(pv.body.gratuity.eligible).toBe(false);
    expect(pv.body.notice.shortfallDays).toBeGreaterThan(0);
    expect((await hr.post(`/exits/${r.body._id}/settle`)).status).toBe(422);

    expect((await hr.post(`/exits/${r.body._id}/tasks/assets`, { done: true })).status).toBe(422);
    await hr.post(`/assets/${asset.body._id}/return`, { condition: 'Good' }).expect(200);
    await mgr.post(`/exits/${r.body._id}/tasks/handover`, { done: true }).expect(200);
    expect((await mgr.post(`/exits/${r.body._id}/tasks/nodues`, { done: true })).status).toBe(403);
    await hr.post(`/exits/${r.body._id}/tasks/assets`, { done: true }).expect(200);
    await hr.post(`/exits/${r.body._id}/tasks/nodues`, { done: true }).expect(200);
    expect((await hr.post(`/exits/${r.body._id}/tasks/interview`, { done: true })).status).toBe(422);
    await hr.patch(`/exits/${r.body._id}`, { exitInterview: 'Relocating; positive experience.' }).expect(200);
    await hr.post(`/exits/${r.body._id}/tasks/interview`, { done: true }).expect(200);
    await hr.post(`/exits/${r.body._id}/tasks/access`, { done: true }).expect(200);

    // Access revoked: both devices are signed out and login is refused.
    expect((await me.get('/auth/me')).status).toBe(401);
    expect((await other.get('/auth/me')).status).toBe(401);
    const [sessCnt] = await getDb().select({ n: sql<number>`count(*)::int` }).from(sessions).where(eq(sessions.userId, leaver.userId));
    expect(sessCnt?.n).toBe(0);
    const again = await request(getApp()).post('/api/v1/auth/login').send({ email: leaver.email, password: PASSWORD });
    expect(again.status).toBe(401);

    const [s1, s2] = await Promise.all([hr.post(`/exits/${r.body._id}/settle`), hr2.post(`/exits/${r.body._id}/settle`)]);
    expect([s1.status, s2.status].sort()).toEqual([200, 409]);
    const [x] = await getDb().select().from(exits).where(eq(exits.id, r.body._id)).limit(1);
    expect(x!.status).toBe('Settled');
    expect((x!.settlement as any).netPaise).toBeTypeOf('number');
    const [exitedEmp] = await getDb().select().from(employees).where(eq(employees.id, leaver.id)).limit(1);
    const [disabledUser] = await getDb().select().from(users).where(eq(users.id, leaver.userId)).limit(1);
    expect(exitedEmp!.status).toBe('Exited');
    expect(disabledUser!.status).toBe('disabled');

    // The snapshot is immutable: later salary changes do not alter it.
    const snap = JSON.stringify(x!.settlement);
    await getDb().update(employees).set({ ctcPaise: 999900000 }).where(eq(employees.id, leaver.id));
    const fin = await hr.get(`/exits/${r.body._id}/settlement`);
    expect(fin.body.final).toBe(true);
    expect(fin.body.netPaise).toBe(JSON.parse(snap).netPaise);
    const [assetCnt] = await getDb().select({ n: sql<number>`count(*)::int` }).from(assets).where(eq(assets.assignedTo, leaver.id));
    expect(assetCnt?.n).toBe(0);
  });
});
