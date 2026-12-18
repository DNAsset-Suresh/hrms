import { getPool } from '../src/config/db.js';
import { connect, dbNameOf, done, safe } from './_common.js';

// Explicit connection check: ping only, never prints the URI.
try {
  const env = await connect();
  const pool = getPool();
  const res = await pool.query<{ db: string; pg_version: string; tables: number }>(
    `SELECT current_database() AS db,
            split_part(version(), ' ', 2) AS pg_version,
            (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public') AS tables`,
  );
  const row = res.rows[0];
  console.info(`OK: database="${row?.db || dbNameOf(env.databaseUrl)}" pg_version=${row?.pg_version} public_tables=${row?.tables ?? 0}`);
  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  console.error('Check: DATABASE_URL in .env, credentials, TLS settings (DB_SSL=true), and PostgreSQL reachability.');
  await done(1);
}
