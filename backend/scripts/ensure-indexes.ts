import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { getDb, getPool } from '../src/config/db.js';
import { connect, dbNameOf, done, safe } from './_common.js';

// Applies pending Drizzle SQL migrations and ensures pg_trgm/gin indexes exist (idempotent; never drops data).
try {
  const env = await connect();
  const db = getDb();
  const migrationsFolder = path.resolve(process.cwd(), 'drizzle');
  await migrate(db, { migrationsFolder });

  // Optional trigram extension & search indexes (safe no-op if extension creation is restricted)
  const pool = getPool();
  await pool
    .query(`
      CREATE EXTENSION IF NOT EXISTS pg_trgm;
      CREATE INDEX IF NOT EXISTS idx_employees_name_trgm ON employees USING gin (name gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS idx_audit_events_action_trgm ON audit_events USING gin (action gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS idx_work_reports_title_trgm ON work_reports USING gin (title gin_trgm_ops);
    `)
    .catch((err) => {
      console.warn(`Note: pg_trgm extension/index skipped (${err?.message || 'insufficient privileges'}).`);
    });

  console.info(`Migrations and indexes up to date for database "${dbNameOf(env.databaseUrl)}".`);
  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  await done(1);
}
