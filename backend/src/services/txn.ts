import mongoose, { type ClientSession } from 'mongoose';

/**
 * Runs fn in a MongoDB transaction (Atlas clusters are replica sets, so
 * transactions are available). Transient write conflicts are retried by the driver.
 */
export async function withTxn<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result: T;
    await session.withTransaction(async () => {
      result = await fn(session);
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    return result!;
  } finally {
    await session.endSession();
  }
}
