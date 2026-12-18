import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '../src/config/db.js';
import { attendances, settings } from '../src/db/schema/index.js';
import { disconnect, login, resetDb, world, type Agent } from './helpers.js';

let w: Awaited<ReturnType<typeof world>>;
let hr: Agent, mgr: Agent, e1: Agent, e2: Agent;
beforeAll(async () => {
  await resetDb();
  w = await world();
  [hr, mgr, e1, e2] = await Promise.all([login(w.hr.email), login(w.mgr.email), login(w.e1.email), login(w.e2.email)]);
});
afterAll(disconnect);

describe('leave', () => {
  it('counts working days only and reserves balance while pending', async () => {
    // 2026-12-04 is a Friday, 2026-12-07 a Monday: 2 working days.
    const r = await e1.post('/leave', { type: 'CL', from: '2026-12-04', to: '2026-12-07', reason: 'Trip' });
    expect(r.status).toBe(201);
    expect(r.body.days).toBe(2);
    const b = await e1.get('/leave/balances?year=2026');
    expect(b.body.balances.CL.pending).toBe(2);
    expect(b.body.balances.CL.balance).toBe(10);
  });
  it('rejects overlapping requests', async () => {
    const r = await e1.post('/leave', { type: 'SL', from: '2026-12-07', to: '2026-12-08', reason: 'Ill' });
    expect(r.status).toBe(409);
  });
  it('refuses requests beyond the balance', async () => {
    const r = await e1.post('/leave', { type: 'CL', from: '2026-12-14', to: '2026-12-31', reason: 'Long break' });
    expect(r.status).toBe(422);
  });
  it('splits a request across calendar years against each year’s entitlement', async () => {
    const r = await e2.post('/leave', { type: 'EL', from: '2026-12-30', to: '2027-01-05', reason: 'New year' });
    expect(r.status).toBe(201);
    const split = Object.fromEntries(r.body.split.map((s: any) => [s.year, s.days]));
    expect(split).toEqual({ 2026: 2, 2027: 3 });
    expect((await e2.get('/leave/balances?year=2027')).body.balances.EL.pending).toBe(3);
  });
  it('serialises concurrent requests so the balance cannot be overspent', async () => {
    const [curSettings] = await getDb().select().from(settings).where(eq(settings.id, 'company')).limit(1);
    await getDb()
      .update(settings)
      .set({ leave: { ...(curSettings?.leave || { CL: 12, SL: 12, EL: 18 }), SL: 3 } })
      .where(eq(settings.id, 'company'));
    const reqs = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'].map((d) => e2.post('/leave', { type: 'SL', from: d, to: d, reason: 'Ill' }));
    const res = await Promise.all(reqs);
    expect(res.filter((r) => r.status === 201)).toHaveLength(3);
    expect(res.filter((r) => r.status !== 201).every((r) => r.status === 422)).toBe(true);
    await getDb()
      .update(settings)
      .set({ leave: { ...(curSettings?.leave || { CL: 12, SL: 12, EL: 18 }), SL: 12 } })
      .where(eq(settings.id, 'company'));
  });
  it('approval is single-shot and cancellation releases balance', async () => {
    const l = await e1.post('/leave', { type: 'SL', from: '2026-12-21', to: '2026-12-21', reason: 'Ill' });
    const [a, b] = await Promise.all([mgr.post(`/leave/${l.body._id}/approve`), hr.post(`/leave/${l.body._id}/approve`)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    await e1.post(`/leave/${l.body._id}/cancel`).expect(200);
    expect((await e1.get('/leave/balances?year=2026')).body.balances.SL.used).toBe(0);
  });
});

describe('attendance corrections', () => {
  it('employee requests, manager approves, and the register is updated', async () => {
    const c = await e1.post('/attendance/corrections', { date: '2026-11-02', inTime: '09:30', outTime: '18:00', mode: 'Office', reason: 'Forgot to punch' });
    expect(c.status).toBe(201);
    expect((await e1.post('/attendance/corrections', { date: '2026-11-02', inTime: '09:00', outTime: '18:00', mode: 'Office', reason: 'Again' })).status).toBe(409);
    expect((await e1.post(`/attendance/corrections/${c.body._id}/approve`)).status).toBe(403);
    await mgr.post(`/attendance/corrections/${c.body._id}/approve`).expect(200);
    const [a] = await getDb()
      .select()
      .from(attendances)
      .where(and(eq(attendances.employeeId, w.e1.id), eq(attendances.date, '2026-11-02')))
      .limit(1);
    expect(a?.inTime).toBe('09:30');
    expect(a?.status).toBe('Present');
    expect((await mgr.post(`/attendance/corrections/${c.body._id}/reject`, { reason: 'late' })).status).toBe(409);
  });
  it('refuses future dates and inverted times', async () => {
    expect((await e1.post('/attendance/corrections', { date: '2030-01-01', inTime: '09:00', outTime: '18:00', mode: 'Office', reason: 'x' })).status).toBe(400);
    expect((await e1.post('/attendance/corrections', { date: '2026-11-03', inTime: '18:00', outTime: '09:00', mode: 'Office', reason: 'x' })).status).toBe(400);
  });
  it('punch-in is recorded once per day by the server clock', async () => {
    const a = await e2.post('/attendance/punch-in', { mode: 'WFH' });
    expect(a.status).toBe(201);
    expect((await e2.post('/attendance/punch-in', { mode: 'WFH' })).status).toBe(409);
  });
});
