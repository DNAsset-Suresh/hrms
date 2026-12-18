import { loadEnv } from '../src/config/env.js';
import { connectDb, disconnectDb } from '../src/config/db.js';

export async function connect() {
  const env = loadEnv();
  await connectDb();
  return env;
}

export async function done(code = 0) {
  await disconnectDb().catch(() => undefined);
  process.exit(code);
}

export function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : 'true';
}

export function dbNameOf(databaseUrl: string): string {
  try {
    return new URL(databaseUrl).pathname.replace(/^\//, '') || 'postgres';
  } catch {
    return 'postgres';
  }
}

/** Never print connection strings: strip credentials from any error text. */
export const safe = (m: unknown) =>
  String((m as any)?.message ?? m).replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://***@');
