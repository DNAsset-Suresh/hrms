import { objectId, reqStr, str, z } from '../validators/common.js';

/** Request schemas for talent endpoints. */
export const reqSchema = z.object({ title: reqStr(120), dept: reqStr(80), location: str(120).optional(), band: str(60).optional(), openings: z.coerce.number().int().min(1).max(500), hiringManagerId: objectId.optional() });
