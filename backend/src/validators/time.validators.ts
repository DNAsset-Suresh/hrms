import { dateStr, objectId, reqStr, str, timeStr, z } from '../validators/common.js';

/** Request schemas for time endpoints. */
// ---------------- GPS & Attendance ----------------
export const gpsLocationSchema = z.object({
  latitude: z.coerce.number().finite().min(-90, 'Latitude must be between -90 and 90.').max(90, 'Latitude must be between -90 and 90.'),
  longitude: z.coerce.number().finite().min(-180, 'Longitude must be between -180 and 180.').max(180, 'Longitude must be between -180 and 180.'),
  accuracyMeters: z.coerce.number().finite().positive('GPS accuracy must be positive.').max(50000, 'GPS accuracy reading is too large.'),
});

export const punchInSchema = z.object({
  mode: z.enum(['Office', 'WFH', 'Client site']).default('Office'),
  location: gpsLocationSchema.nullable().optional(),
});

export const punchOutSchema = z.object({
  location: gpsLocationSchema.nullable().optional(),
});

export const gpsReviewSchema = z.object({
  decision: z.enum(['Approved', 'Rejected']),
  note: str(300).optional().default(''),
});

// ---------------- Work Locations ----------------
export const workLocationSchema = z.object({
  name: reqStr(120),
  address: reqStr(400),
  latitude: z.coerce.number().finite().min(-90, 'Latitude must be between -90 and 90.').max(90, 'Latitude must be between -90 and 90.'),
  longitude: z.coerce.number().finite().min(-180, 'Longitude must be between -180 and 180.').max(180, 'Longitude must be between -180 and 180.'),
  radiusMeters: z.coerce.number().finite().min(10, 'Radius must be at least 10 metres.').max(50000, 'Radius cannot exceed 50,000 metres.').default(150),
  active: z.boolean().optional().default(true),
  employeeIds: z.array(objectId).optional(),
});

export const workLocationAssignSchema = z.object({
  employeeIds: z.array(objectId).max(2000),
});

// ---------------- Corrections ----------------
export const corrSchema = z.object({ date: dateStr, inTime: timeStr, outTime: timeStr, mode: z.enum(['Office', 'WFH', 'Client site']), reason: reqStr(500) });

export const leaveSchema = z.object({ type: z.enum(['CL', 'SL', 'EL', 'LOP']), from: dateStr, to: dateStr, halfDay: z.boolean().optional(), reason: reqStr(500) });
