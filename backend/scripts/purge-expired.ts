/**
 * Purge expired / transient rows that previously relied on MongoDB TTL indexes.
 * Safe to run repeatedly on a schedule (e.g., hourly cron or systemd timer).
 *
 * Usage:
 *   tsx --env-file-if-exists=.env scripts/purge-expired.ts            # dry-run counts
 *   tsx --env-file-if-exists=.env scripts/purge-expired.ts --commit   # delete rows
 */
import { and, eq, lt, inArray, isNull, sql } from 'drizzle-orm';
import { getDb } from '../src/config/db.js';
import { idempotencyKeys, loginThrottles, sessions } from '../src/db/schema/auth.js';
import { storedFiles } from '../src/db/schema/system.js';
import { resumeExtractionDrafts } from '../src/db/schema/talent.js';
import { arg, connect, done, safe } from './_common.js';

async function main() {
  await connect();
  const db = getDb();
  const commit = arg('commit') === 'true' || arg('apply') === 'true';
  const filesHours = Math.max(1, Number(arg('files-hours') || 24) || 24);
  const draftsDays = Math.max(1, Number(arg('drafts-days') || 30) || 30);

  const now = new Date();
  const idempCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const fileCutoff = new Date(now.getTime() - filesHours * 60 * 60 * 1000);
  const draftCutoff = new Date(now.getTime() - draftsDays * 24 * 60 * 60 * 1000);

  const sessionCond = lt(sessions.expiresAt, now);
  const throttleCond = lt(loginThrottles.expiresAt, now);
  const idempCond = lt(idempotencyKeys.createdAt, idempCutoff);
  const draftCond = and(
    isNull(resumeExtractionDrafts.savedCandidateId),
    inArray(resumeExtractionDrafts.status, ['failed', 'error']),
    lt(resumeExtractionDrafts.createdAt, draftCutoff),
  );
  const pendingFileCond = and(
    eq(storedFiles.status, 'pending'),
    lt(storedFiles.createdAt, fileCutoff),
    sql`NOT EXISTS (SELECT 1 FROM settings s WHERE s.logo_file_id = ${storedFiles.id})`,
    sql`NOT EXISTS (SELECT 1 FROM expenses e WHERE e.receipt_file_id = ${storedFiles.id})`,
    sql`NOT EXISTS (SELECT 1 FROM payroll_runs pr WHERE pr.attachment_file_id = ${storedFiles.id})`,
    sql`NOT EXISTS (SELECT 1 FROM work_reports wr WHERE wr.attachment_file_id = ${storedFiles.id})`,
    sql`NOT EXISTS (SELECT 1 FROM candidates c WHERE c.resume_file_id = ${storedFiles.id})`,
    sql`NOT EXISTS (SELECT 1 FROM case_attachments ca WHERE ca.file_id = ${storedFiles.id})`,
    sql`NOT EXISTS (SELECT 1 FROM exit_supporting_files esf WHERE esf.file_id = ${storedFiles.id})`,
    sql`NOT EXISTS (SELECT 1 FROM exit_task_supporting_files etsf WHERE etsf.file_id = ${storedFiles.id})`,
    sql`NOT EXISTS (SELECT 1 FROM exit_documents ed WHERE ed.file_id = ${storedFiles.id})`,
  );

  if (!commit) {
    const [[sCount], [tCount], [iCount], [fCount], [dCount]] = await Promise.all([
      db.select({ n: sql<number>`count(*)::int` }).from(sessions).where(sessionCond),
      db.select({ n: sql<number>`count(*)::int` }).from(loginThrottles).where(throttleCond),
      db.select({ n: sql<number>`count(*)::int` }).from(idempotencyKeys).where(idempCond),
      db.select({ n: sql<number>`count(*)::int` }).from(storedFiles).where(pendingFileCond),
      db.select({ n: sql<number>`count(*)::int` }).from(resumeExtractionDrafts).where(draftCond),
    ]);
    console.log(
      JSON.stringify(
        {
          mode: 'dry-run',
          wouldDelete: {
            sessions: sCount?.n ?? 0,
            login_throttles: tCount?.n ?? 0,
            idempotency_keys: iCount?.n ?? 0,
            pending_stored_files: fCount?.n ?? 0,
            failed_resume_drafts: dCount?.n ?? 0,
          },
        },
        null,
        2,
      ),
    );
    return done(0);
  }

  const [delSessions, delThrottles, delIdemp, delFiles, delDrafts] = await Promise.all([
    db.delete(sessions).where(sessionCond).returning({ id: sessions.id }),
    db.delete(loginThrottles).where(throttleCond).returning({ key: loginThrottles.key }),
    db.delete(idempotencyKeys).where(idempCond).returning({ id: idempotencyKeys.id }),
    db.delete(storedFiles).where(pendingFileCond).returning({ id: storedFiles.id }),
    db.delete(resumeExtractionDrafts).where(draftCond).returning({ id: resumeExtractionDrafts.id }),
  ]);

  console.log(
    JSON.stringify(
      {
        mode: 'commit',
        deleted: {
          sessions: delSessions.length,
          login_throttles: delThrottles.length,
          idempotency_keys: delIdemp.length,
          pending_stored_files: delFiles.length,
          failed_resume_drafts: delDrafts.length,
        },
      },
      null,
      2,
    ),
  );
  return done(0);
}

main().catch((e) => {
  console.error('Purge failed:', safe(e));
  return done(1);
});
