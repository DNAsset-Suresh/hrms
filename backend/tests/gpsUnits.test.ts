import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { evaluateGeofence, haversineDistanceMeters, summarizeAttendanceGps } from '../src/services/geofence.js';
import { gpsReviewSchema, punchInSchema, workLocationSchema } from '../src/validators/time.validators.js';

const OFFICE = {
  name: 'Bengaluru HQ',
  address: 'MG Road, Bengaluru',
  latitude: 12.9756,
  longitude: 77.6066,
  radiusMeters: 150,
  active: true,
};

describe('GPS geofencing & Haversine calculations', () => {
  it('computes 0m for identical coordinates and accurate great-circle distance', () => {
    expect(haversineDistanceMeters(OFFICE.latitude, OFFICE.longitude, OFFICE.latitude, OFFICE.longitude)).toBe(0);
    // ~111.19 km per 1 degree of latitude near the equator/tropics
    const degLat = haversineDistanceMeters(12.0, 77.0, 13.0, 77.0);
    expect(degLat).toBeGreaterThan(110500);
    expect(degLat).toBeLessThan(111800);
    // Symmetric
    expect(haversineDistanceMeters(12.9756, 77.6066, 12.978, 77.61)).toBe(
      haversineDistanceMeters(12.978, 77.61, 12.9756, 77.6066),
    );
  });

  it('rejects out-of-range coordinates in distance helper', () => {
    expect(() => haversineDistanceMeters(95, 77.6, OFFICE.latitude, OFFICE.longitude)).toThrow(/Invalid coordinates/);
    expect(() => haversineDistanceMeters(12.9, 200, OFFICE.latitude, OFFICE.longitude)).toThrow(/Invalid coordinates/);
  });

  it('marks employee within geofence and good accuracy as Verified', () => {
    // ~45m north of OFFICE
    const res = evaluateGeofence({
      mode: 'Office',
      workLocation: OFFICE,
      location: { latitude: 12.976, longitude: 77.6066, accuracyMeters: 18 },
      maxAccuracyMeters: 150,
    });
    expect(res.verificationStatus).toBe('Verified');
    expect(res.needsReview).toBe(false);
    expect(res.distanceMeters).toBeLessThanOrEqual(OFFICE.radiusMeters);
    expect(res.exceptionReason).toBe('');
  });

  it('flags employee outside geofence radius as Outside Radius for HR review', () => {
    // ~650m away from OFFICE
    const res = evaluateGeofence({
      mode: 'Office',
      workLocation: OFFICE,
      location: { latitude: 12.9815, longitude: 77.6066, accuracyMeters: 20 },
      maxAccuracyMeters: 150,
    });
    expect(res.verificationStatus).toBe('Outside Radius');
    expect(res.needsReview).toBe(true);
    expect(res.distanceMeters).toBeGreaterThan(OFFICE.radiusMeters);
    expect(res.latitude).toBe(12.9815);
    expect(res.exceptionReason).toMatch(/Outside assigned work location/i);
  });

  it('flags poor GPS accuracy even if coordinates appear inside geofence', () => {
    const res = evaluateGeofence({
      mode: 'Office',
      workLocation: OFFICE,
      location: { latitude: 12.9757, longitude: 77.6066, accuracyMeters: 320 },
      maxAccuracyMeters: 150,
    });
    expect(res.verificationStatus).toBe('Flagged');
    expect(res.needsReview).toBe(true);
    expect(res.exceptionReason).toMatch(/Poor GPS accuracy/i);
  });

  it('marks missing GPS on Office punch with active location as Unavailable and needsReview', () => {
    const res = evaluateGeofence({
      mode: 'Office',
      workLocation: OFFICE,
      location: null,
      maxAccuracyMeters: 150,
    });
    expect(res.verificationStatus).toBe('Unavailable');
    expect(res.needsReview).toBe(true);
  });

  it('marks WFH punches without requiring office geofence while preserving accuracy flag', () => {
    const noLoc = evaluateGeofence({ mode: 'WFH', workLocation: OFFICE, location: null });
    expect(noLoc.verificationStatus).toBe('Not Required');
    expect(noLoc.needsReview).toBe(false);

    const okLoc = evaluateGeofence({
      mode: 'WFH',
      workLocation: OFFICE,
      location: { latitude: 13.05, longitude: 77.59, accuracyMeters: 25 },
    });
    expect(okLoc.verificationStatus).toBe('Not Required');
    expect(okLoc.latitude).toBe(13.05);
    expect(typeof okLoc.distanceMeters).toBe('number');
  });

  it('flags Office punch if no active work location is assigned', () => {
    const res = evaluateGeofence({
      mode: 'Office',
      workLocation: null,
      location: { latitude: 12.9756, longitude: 77.6066, accuracyMeters: 15 },
    });
    expect(res.verificationStatus).toBe('Flagged');
    expect(res.needsReview).toBe(true);
    expect(res.exceptionReason).toMatch(/No work location assigned/i);
  });

  it('summarizes punch-in and punch-out GPS statuses with exception precedence', () => {
    const sum = summarizeAttendanceGps(
      { verificationStatus: 'Verified', distanceMeters: 40, accuracyMeters: 15, exceptionReason: '' },
      { verificationStatus: 'Outside Radius', distanceMeters: 480, accuracyMeters: 22, exceptionReason: 'Outside radius' },
    );
    expect(sum.gpsStatus).toBe('Outside Radius');
    expect(sum.distanceMeters).toBe(480);
    expect(sum.gpsAccuracyMeters).toBe(22);
    expect(sum.needsReview).toBe(true);
    expect(sum.exceptionReason).toContain('Check-out: Outside radius');
  });
});

describe('GPS attendance validators and environment config', () => {
  it('validates coordinates, radius bounds, and review payloads', () => {
    expect(() =>
      workLocationSchema.parse({ name: 'HQ', address: 'MG Road', latitude: 95, longitude: 77, radiusMeters: 100 }),
    ).toThrow();
    expect(() =>
      workLocationSchema.parse({ name: 'HQ', address: 'MG Road', latitude: 12.9, longitude: 77.6, radiusMeters: 5 }),
    ).toThrow();
    expect(() =>
      punchInSchema.parse({ mode: 'Office', location: { latitude: 12.9, longitude: 77.6, accuracyMeters: -5 } }),
    ).toThrow();

    const parsedLoc = workLocationSchema.parse({
      name: 'HQ',
      address: 'MG Road',
      latitude: 12.9756,
      longitude: 77.6066,
      radiusMeters: 200,
    });
    expect(parsedLoc.active).toBe(true);
    expect(gpsReviewSchema.parse({ decision: 'Approved', note: 'Approved field work' }).decision).toBe('Approved');
  });

  it('reads GPS accuracy thresholds from environment with defaults', () => {
    const env = loadEnv({
      MONGODB_URI: 'mongodb://localhost:27017',
      MONGODB_DB: 'dnasset_test',
      SESSION_SECRET: 'a'.repeat(32),
      GPS_MAX_ACCURACY_METERS: '120',
      GPS_HARD_MAX_ACCURACY_METERS: '800',
    } as any);
    expect(env.gps.maxAccuracyMeters).toBe(120);
    expect(env.gps.hardMaxAccuracyMeters).toBe(800);
  });
});
