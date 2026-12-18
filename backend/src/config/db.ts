import mongoose from 'mongoose';
import { loadEnv } from './env.js';

/**
 * Serverless-friendly connection: a single cached connection per warm instance
 * and a shared in-flight promise so concurrent cold-start requests do not open
 * several pools. A failed attempt clears the promise so the next request retries.
 */
type Cache = { promise: Promise<typeof mongoose> | null };
const g = globalThis as unknown as { __hrmsMongo?: Cache };
const cache: Cache = (g.__hrmsMongo ??= { promise: null });

mongoose.set('strictQuery', true);
// Operator injection is prevented at the edge: every request value is parsed by zod into
// primitives (strings/numbers/ObjectId strings) before it reaches a query, and Express 5's
// default query parser does not build nested objects.

export async function connectDb(): Promise<typeof mongoose> {
  if (mongoose.connection.readyState === 1) return mongoose;
  if (!cache.promise) {
    const env = loadEnv();
    cache.promise = mongoose
      .connect(env.mongoUri, {
        dbName: env.mongoDb,
        maxPoolSize: env.isProd ? 5 : 10,
        serverSelectionTimeoutMS: 8000,
        socketTimeoutMS: 30000,
        autoIndex: env.nodeEnv !== 'production',
      })
      .catch((err) => {
        cache.promise = null;
        throw err;
      });
  }
  return cache.promise;
}

export async function pingDb(): Promise<boolean> {
  await connectDb();
  const res = await mongoose.connection.db!.admin().command({ ping: 1 });
  return res.ok === 1;
}

export async function disconnectDb() {
  cache.promise = null;
  await mongoose.disconnect();
}
