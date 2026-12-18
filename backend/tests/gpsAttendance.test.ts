import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { getDb } from '../src/config/db.js';
import { attendances, employees, workLocations } from '../src/db/schema/index.js';
import { disconnect, getApp, login, resetDb, world, type Agent } from './helpers.js';

let w: Awaited<ReturnType<typeof world>>;
let hr: Agent, mgr: Agent, e1: Agent, e2: Agent, other: Agent;
let officeId = '';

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

describe('Work location management & permissions', () => {
  it('allows HR Admin to create, update, toggle active, and assign employees while blocking non-HR roles', async () => {
    // Non-HR cannot create work locations
    expect(
      (await e1.post('/work-locations', { name: 'Hack HQ', address: 'X', latitude: 12.9, longitude: 77.6, radiusMeters: 100 })).status,
    ).toBe(403);
    expect(
      (await mgr.post('/work-locations', { name: 'Mgr HQ', address: 'X', latitude: 12.9, longitude: 77.6, radiusMeters: 100 })).status,
    ).toBe(403);

    // CSRF protection
    const noCsrf = await hr.raw
      .post('/api/v1/work-locations')
      .send({ name: 'No CSRF', address: 'Addr', latitude: 12.97, longitude: 77.6, radiusMeters: 150 });
    expect(noCsrf.status).toBe(403);

    // Create office work location
    const created = await hr.post('/work-locations', {
      name: 'Bengaluru HQ',
      address: 'MG Road, Bengaluru',
      latitude: 12.9756,
      longitude: 77.6066,
      radiusMeters: 150,
      active: true,
    });
    expect(created.status).toBe(201);
    officeId = created.body.id;

    // Update radius & assign e1, e2, mgr
    const updated = await hr.put(`/work-locations/${officeId}`, {
      name: 'Bengaluru HQ',
      address: '100 MG Road, Bengaluru',
      latitude: 12.9756,
      longitude: 77.6066,
      radiusMeters: 200,
      active: true,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.radiusMeters).toBe(200);

    const assign = await hr.post(`/work-locations/${officeId}/assign`, {
      employeeIds: [w.e1.id, w.e2.id, w.mgr.id, w.other.id],
    });
    expect(assign.status).toBe(200);
    expect(assign.body.assignedCount).toBe(4);

    const [emp1] = await getDb().select().from(employees).where(eq(employees.id, w.e1.id)).limit(1);
    expect(String(emp1?.workLocationId)).toBe(officeId);

    // Manager and employee can list active locations (no employee assignments exposed)
    const empLocs = await e1.get('/work-locations');
    expect(empLocs.status).toBe(200);
    expect(empLocs.body.items[0].assignedEmployees).toBeUndefined();
    expect(empLocs.body.items[0].isAssigned).toBe(true);

    // Deactivate & reactivate
    await hr
      .put(`/work-locations/${officeId}`, {
        name: 'Bengaluru HQ',
        address: '100 MG Road, Bengaluru',
        latitude: 12.9756,
        longitude: 77.6066,
        radiusMeters: 200,
        active: false,
      })
      .expect(200);
    expect((await e1.get('/work-locations')).body.items).toHaveLength(0);

    await hr
      .put(`/work-locations/${officeId}`, {
        name: 'Bengaluru HQ',
        address: '100 MG Road, Bengaluru',
        latitude: 12.9756,
        longitude: 77.6066,
        radiusMeters: 200,
        active: true,
      })
      .expect(200);
  });
});

describe('GPS Attendance Punch In / Out, Geofencing & Access Scope', () => {
  it('prevents punch-out before punch-in and verifies employee within geofence', async () => {
    expect((await e1.post('/attendance/punch-out', { location: { latitude: 12.9756, longitude: 77.6066, accuracyMeters: 15 } })).status).toBe(422);

    // Punch in within geofence (~44m from 12.9756, 77.6066)
    const pin = await e1.post('/attendance/punch-in', {
      mode: 'Office',
      location: { latitude: 12.976, longitude: 77.6066, accuracyMeters: 20 },
    });
    expect(pin.status).toBe(201);
    expect(pin.body.gpsStatus).toBe('Verified');
    expect(pin.body.distanceMeters).toBeLessThanOrEqual(200);
    expect(pin.body.status).toBe('Present');
    expect(pin.body.gpsReview.status).toBe('None');

    // Duplicate punch-in blocked
    const dup = await e1.post('/attendance/punch-in', {
      mode: 'Office',
      location: { latitude: 12.976, longitude: 77.6066, accuracyMeters: 20 },
    });
    expect(dup.status).toBe(409);

    // Punch out within geofence
    const pout = await e1.post('/attendance/punch-out', {
      location: { latitude: 12.9758, longitude: 77.6067, accuracyMeters: 18 },
    });
    expect(pout.status).toBe(200);
    expect(pout.body.gpsStatus).toBe('Verified');
    expect(pout.body.workStatus).toBe('Checked Out');

    // Duplicate punch-out blocked
    expect((await e1.post('/attendance/punch-out', {})).status).toBe(409);
  });

  it('records outside-geofence punch without marking Absent and flags for HR review', async () => {
    // ~1.1km away from Bengaluru HQ
    const pin = await e2.post('/attendance/punch-in', {
      mode: 'Office',
      location: { latitude: 12.9856, longitude: 77.6066, accuracyMeters: 25 },
    });
    expect(pin.status).toBe(201);
    expect(pin.body.status).toBe('Present');
    expect(pin.body.gpsStatus).toBe('Outside Radius');
    expect(pin.body.distanceMeters).toBeGreaterThan(200);
    expect(pin.body.gpsReview.status).toBe('Pending');
    expect(pin.body.exceptionReason).toMatch(/Outside assigned work location/i);
  });

  it('handles invalid coordinates, extreme poor GPS accuracy, and moderately poor accuracy', async () => {
    // Invalid latitude
    const bad = await other.post('/attendance/punch-in', {
      mode: 'Office',
      location: { latitude: 199, longitude: 77.6, accuracyMeters: 20 },
    });
    expect(bad.status).toBe(400);

    // Extremely poor accuracy (> 1000m hard limit) rejected
    const extreme = await other.post('/attendance/punch-in', {
      mode: 'Office',
      location: { latitude: 12.9756, longitude: 77.6066, accuracyMeters: 1500 },
    });
    expect(extreme.status).toBe(422);

    // Moderately poor accuracy (300m > 150m default) captured and flagged
    const poor = await other.post('/attendance/punch-in', {
      mode: 'Office',
      location: { latitude: 12.9756, longitude: 77.6066, accuracyMeters: 300 },
    });
    expect(poor.status).toBe(201);
    expect(poor.body.gpsStatus).toBe('Flagged');
    expect(poor.body.gpsReview.status).toBe('Pending');
    expect(poor.body.exceptionReason).toMatch(/Poor GPS accuracy/i);
  });

  it('enforces strict employee, manager, and HR permissions on GPS attendance endpoints', async () => {
    // Unauthenticated rejected
    expect((await request(getApp()).get('/api/v1/attendance/locations')).status).toBe(401);

    // Employee blocked from /attendance/locations and cannot read another employee's register
    expect((await e1.get('/attendance/locations')).status).toBe(403);
    expect((await e1.get(`/attendance/register?employeeId=${w.other.id}&month=2026-12`)).status).toBe(404);

    // /attendance/my strictly returns only caller's own records
    const my = await e1.get(`/attendance/my?employeeId=${w.other.id}`);
    expect(my.status).toBe(200);
    expect(my.body.items.every((r: any) => String(r.employeeId) === w.e1.id)).toBe(true);

    // Manager sees direct reports (e1, e2) in /attendance/locations, never outsider (other)
    const mgrLoc = await mgr.get('/attendance/locations');
    expect(mgrLoc.status).toBe(200);
    const mgrEmpIds = mgrLoc.body.items.map((x: any) => x.employee.id);
    expect(mgrEmpIds).toEqual(expect.arrayContaining([w.e1.id, w.e2.id]));
    expect(mgrEmpIds).not.toContain(w.other.id);
    expect((await mgr.get(`/attendance/locations?employeeId=${w.other.id}`)).status).toBe(404);

    // HR sees all records including outsider and can review exceptions with audit log
    const hrLoc = await hr.get('/attendance/locations');
    expect(hrLoc.status).toBe(200);
    const hrEmpIds = hrLoc.body.items.map((x: any) => x.employee.id);
    expect(hrEmpIds).toEqual(expect.arrayContaining([w.e1.id, w.e2.id, w.other.id]));

    const flagged = hrLoc.body.items.find((x: any) => x.employee.id === w.e2.id);
    expect(flagged).toBeTruthy();

    // Manager cannot review GPS exceptions (HR-only)
    expect((await mgr.post(`/attendance/locations/${flagged.id}/review`, { decision: 'Approved', note: 'ok' })).status).toBe(403);

    const rev = await hr.post(`/attendance/locations/${flagged.id}/review`, {
      decision: 'Approved',
      note: 'Client site meeting near HQ',
    });
    expect(rev.status).toBe(200);
    expect(rev.body.gpsReview.status).toBe('Approved');

    const [stored] = await getDb().select().from(attendances).where(eq(attendances.id, flagged.id)).limit(1);
    expect(stored?.gpsReviewNote).toBe('Client site meeting near HQ');

    // Audit trail recorded HR review & WorkLocation creation
    const audit = await hr.get('/admin/audit?q=GPS');
    expect(audit.status).toBe(200);
    expect(audit.body.total).toBeGreaterThan(0);

    // WorkLocation document exists
    const [wlRow] = await getDb().select({ n: sql<number>`count(*)::int` }).from(workLocations);
    expect(wlRow?.n).toBe(1);
  });
});
