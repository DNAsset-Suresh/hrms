import { getDb, type Database } from '../config/db.js';
import { isPgErrorCode } from '../db/serialize.js';

export type DbTx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DbOrTx = Database | DbTx;

const RETRYABLE_PG_CODES = ['40001', '40P01'];

/**
 * Executes `fn` inside a PostgreSQL database transaction using Drizzle.
 * Automatically retries serialization failures (40001) and deadlocks (40P01) up to 3 times.
 */
export async function withTxn<T>(fn: (tx: DbTx) => Promise<T>, maxAttempts = 3): Promise<T> {
  const db = getDb();
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await db.transaction(async (tx) => fn(tx));
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isPgErrorCode(err, ...RETRYABLE_PG_CODES)) {
        await new Promise((r) => setTimeout(r, 25 * attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}
