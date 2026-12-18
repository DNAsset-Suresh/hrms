import { sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { counters } from '../db/schema/index.js';
import type { DbTx } from './txn.js';

/** Atomic, gap-tolerant sequence. Values are never reused, even if a transaction aborts after allocation. */
export async function nextCode(key: string, prefix: string, width: number, _tx?: DbTx) {
  // Allocated outside the caller's transaction on purpose so aborted attempts do not roll back the counter.
  const db = getDb();
  const [row] = await db
    .insert(counters)
    .values({ key, seq: 1 })
    .onConflictDoUpdate({
      target: counters.key,
      set: { seq: sql`${counters.seq} + 1` },
    })
    .returning({ seq: counters.seq });
  return prefix + String(row.seq).padStart(width, '0');
}
