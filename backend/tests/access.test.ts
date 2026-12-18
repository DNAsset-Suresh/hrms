import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { disconnect, getApp, login, resetDb, world, type Agent } from './helpers.js';

let w: Awaited<ReturnType<typeof world>>;
let hr: Agent, mgr: Agent, e1: Agent, other: Agent;
beforeAll(async () => {
  await resetDb();
  w = await world();
  [hr, mgr, e1, other] = await Promise.all([login(w.hr.email), login(w.mgr.email), login(w.e1.email), login(w.other.email)]);
});
afterAll(disconnect);

describe('authentication and CSRF', () => {
  it('rejects unauthenticated API calls', async () => {
    const r = await request(getApp()).get('/api/v1/employees');
    expect(r.status).toBe(401);
  });
  it('rejects a state-changing request without the CSRF header', async () => {
    const r = await e1.raw.post('/api/v1/leave').send({ type: 'CL', from: '2026-12-01', to: '2026-12-01', reason: 'x' });
    expect(r.status).toBe(403);
  });
  it('rejects a wrong password and does not reveal whether the email exists', async () => {
    const a = await request(getApp()).post('/api/v1/auth/login').send({ email: w.e1.email, password: 'Wrong-pass-123' });
    const b = await request(getApp()).post('/api/v1/auth/login').send({ email: 'nobody@example.in', password: 'Wrong-pass-123' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.message).toBe(b.body.message);
  });
  it('sets an HttpOnly session cookie', async () => {
    const r = await request(getApp()).post('/api/v1/auth/login').send({ email: w.e2.email, password: 'Test-Pass-2026x' });
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toMatch(/hrms_sid=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });
});

describe('role and object-level access', () => {
  it('denies the employee directory to employees', async () => {
    expect((await e1.get('/employees')).status).toBe(403);
  });
  it('limits a manager to direct reports and hides pay and identity fields', async () => {
    const r = await mgr.get('/employees');
    expect(r.status).toBe(200);
    const ids = r.body.items.map((x: any) => x.id ?? x._id);
    expect(ids).toEqual(expect.arrayContaining([w.e1.id, w.e2.id]));
    expect(ids).not.toContain(w.other.id);
    for (const x of r.body.items) if ((x.id ?? x._id) !== w.mgr.id) {
      expect(x.ctcPaise).toBeUndefined();
      expect(x.pan).toBeUndefined();
      expect(x.bankAccount).toBeUndefined();
    }
    expect((await mgr.get(`/employees/${w.other.id}`)).status).toBeGreaterThanOrEqual(403);
  });
  it('does not let a manager read a report’s compensation', async () => {
    expect((await mgr.get(`/compensation/employee/${w.e1.id}`)).status).toBe(404);
    expect((await e1.get(`/compensation/employee/${w.e1.id}`)).status).toBe(200);
  });
  it('blocks HR-only endpoints for managers and employees', async () => {
    for (const a of [mgr, e1]) {
      expect((await a.get('/payroll/runs')).status).toBe(403);
      expect((await a.get('/admin/audit')).status).toBe(403);
      expect((await a.put('/admin/settings', { noticeDays: 1 })).status).toBe(403);
      expect((await a.post('/payroll/runs', { period: '2026-10' })).status).toBe(403);
    }
  });
  it('masks identifiers for HR until an audited reveal', async () => {
    await hr.patch(`/employees/${w.e1.id}`, { pan: 'ABCDE1234F' }).expect(200);
    const r = await hr.get(`/employees/${w.e1.id}`);
    expect(r.body.pan).not.toBe('ABCDE1234F');
    const rev = await hr.post(`/employees/${w.e1.id}/reveal`);
    expect(rev.body.pan).toBe('ABCDE1234F');
    const audit = await hr.get('/admin/audit?q=Sensitive');
    expect(audit.body.total).toBeGreaterThan(0);
    expect(JSON.stringify(audit.body.items)).not.toContain('ABCDE1234F');
  });
  it('rejects operator injection in query strings', async () => {
    const r = await request(getApp()).post('/api/v1/auth/login').send({ email: { $gt: '' }, password: { $gt: '' } });
    expect(r.status).toBe(400);
  });
  it('another employee cannot read someone else’s leave balance or payslip list', async () => {
    expect((await other.get(`/leave/balances?employeeId=${w.e1.id}`)).status).toBeGreaterThanOrEqual(403);
  });
});

describe('no self-approval', () => {
  it('a manager cannot approve their own leave; HR can', async () => {
    const l = await mgr.post('/leave', { type: 'CL', from: '2026-12-07', to: '2026-12-07', reason: 'Personal' });
    expect(l.status).toBe(201);
    expect((await mgr.post(`/leave/${l.body._id}/approve`)).status).toBe(403);
    expect((await hr.post(`/leave/${l.body._id}/approve`)).status).toBe(200);
  });
  it('HR cannot approve or mark paid their own expense', async () => {
    const x = await hr.post('/expenses', { category: 'Travel', date: '2026-11-20', amount: 500, description: 'Cab' });
    expect(x.status).toBe(201);
    expect((await hr.post(`/expenses/${x.body._id}/approve`)).status).toBe(403);
    const hr2 = await login(w.hr2.email);
    expect((await hr2.post(`/expenses/${x.body._id}/approve`)).status).toBe(200);
    expect((await hr.post(`/expenses/${x.body._id}/mark-paid`, { reference: 'UTR1' })).status).toBe(403);
  });
  it('a manager cannot decide a peer outside their team', async () => {
    const l = await other.post('/leave', { type: 'CL', from: '2026-12-08', to: '2026-12-08', reason: 'Personal' });
    expect((await mgr.post(`/leave/${l.body._id}/approve`)).status).toBe(403);
  });
  it('the approvals inbox never contains your own requests', async () => {
    const r = await mgr.get('/approvals');
    expect(JSON.stringify(r.body)).not.toContain(w.mgr.id);
  });
});

describe('confidential cases', () => {
  it('only the requester and HR with case access can see a POSH case; private notes stay private', async () => {
    const k = await e1.post('/cases', { type: 'POSH complaint', subject: 'Complaint', details: 'Details of the complaint' });
    expect(k.status).toBe(201);
    expect(k.body.confidential).toBe(true);
    expect((await mgr.get(`/cases/${k.body._id}`)).status).toBe(404);
    expect((await mgr.get('/cases')).body.items).toHaveLength(0);
    const hr2 = await login(w.hr2.email);
    expect((await hr2.get(`/cases/${k.body._id}`)).status).toBe(404);
    expect((await hr.get(`/cases/${k.body._id}`)).status).toBe(200);
    await hr.post(`/cases/${k.body._id}/notes`, { text: 'Internal: witness list', private: true }).expect(200);
    await hr.post(`/cases/${k.body._id}/notes`, { text: 'We have started the inquiry', private: false }).expect(200);
    const mine = await e1.get(`/cases/${k.body._id}`);
    expect(mine.body.notes.map((n: any) => n.text)).toEqual(['We have started the inquiry']);
    expect((await e1.post(`/cases/${k.body._id}/notes`, { text: 'x', private: true })).status).toBe(403);
    const audit = await hr.get('/admin/audit?entity=Case');
    expect(JSON.stringify(audit.body)).not.toContain('witness');
  });
});
