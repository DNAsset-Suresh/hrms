import { reqStr, str, z } from '../validators/common.js';

/** Request schemas for growth endpoints. */
export const goalSchema = z.object({ title: reqStr(200), measure: str(500).optional(), weight: z.coerce.number().int().min(1).max(100) });
