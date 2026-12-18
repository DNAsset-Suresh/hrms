import mongoose from 'mongoose';
import { loadEnv } from '../src/config/env.js';
import { connectDb } from '../src/config/db.js';

export async function connect() {
  const env = loadEnv();
  await connectDb();
  return env;
}
export async function done(code = 0) {
  await mongoose.disconnect().catch(() => undefined);
  process.exit(code);
}
export function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : 'true';
}
/** Never print connection strings: strip credentials from any error text. */
export const safe = (m: unknown) => String((m as any)?.message ?? m).replace(/mongodb(\+srv)?:\/\/[^@\s]+@/g, 'mongodb$1://***@');
