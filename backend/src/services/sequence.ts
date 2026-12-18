import type { ClientSession } from 'mongoose';
import { Counter } from '../models/index.js';

/** Atomic, gap-tolerant sequence. Values are never reused, even if a transaction aborts after allocation. */
export async function nextCode(key: string, prefix: string, width: number, session?: ClientSession) {
  // Allocated outside the caller's transaction on purpose so aborted attempts do not roll back the counter.
  void session;
  const c = await Counter.findOneAndUpdate({ _id: key }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return prefix + String(c!.seq).padStart(width, '0');
}
