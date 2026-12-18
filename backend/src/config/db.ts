import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema/index.js';
import { loadEnv } from './env.js';

// Return SQL DATE columns (OID 1082) verbatim as 'YYYY-MM-DD' strings without timezone conversion.
pg.types.setTypeParser(1082, (val: string) => val);

export type Database = NodePgDatabase<typeof schema>;

type DbGlobal = typeof globalThis & {
  __pgPool?: pg.Pool;
  __pgDrizzle?: Database;
};

const g = globalThis as DbGlobal;

function initPoolAndDb(): { pool: pg.Pool; db: Database } {
  if (g.__pgPool && g.__pgDrizzle) {
    return { pool: g.__pgPool, db: g.__pgDrizzle };
  }
  const env = loadEnv();
  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    max: env.isProd ? Math.min(env.dbPoolMax, 10) : env.dbPoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ...(env.dbSsl ? { ssl: { rejectUnauthorized: env.dbSslRejectUnauthorized } } : {}),
  });
  pool.on('error', (err) => {
    console.error('[db] Unexpected idle pool error:', err.message);
  });
  const db = drizzle(pool, { schema });
  g.__pgPool = pool;
  g.__pgDrizzle = db;
  return { pool, db };
}

export function getPool(): pg.Pool {
  return initPoolAndDb().pool;
}

export function getDb(): Database {
  return initPoolAndDb().db;
}

/**
 * Establishes and verifies the PostgreSQL connection pool.
 * Pooled across serverless invocations in globalThis.
 */
export async function connectDb(): Promise<Database> {
  const { pool, db } = initPoolAndDb();
  await pool.query('SELECT 1');
  return db;
}

export async function pingDb(): Promise<boolean> {
  try {
    const { pool } = initPoolAndDb();
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

export async function disconnectDb(): Promise<void> {
  if (g.__pgPool) {
    await g.__pgPool.end();
    g.__pgPool = undefined;
    g.__pgDrizzle = undefined;
  }
}
