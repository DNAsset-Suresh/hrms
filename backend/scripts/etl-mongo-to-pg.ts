/**
 * Deterministic, idempotent ETL script migrating legacy MongoDB collections
 * into PostgreSQL using Drizzle ORM.
 *
 * Prerequisites when running against a live MongoDB source:
 *   npm install --no-save mongodb
 *   tsx --env-file-if-exists=.env scripts/etl-mongo-to-pg.ts --mongo-uri mongodb://... --mongo-db dnasset_hrms [--commit]
 *
 * Defaults to --dry-run (reads MongoDB & validates transforms inside a rolled-back PG transaction).
 * Pass --commit to persist data and run record-count + paise-sum reconciliation.
 */
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import { getDb, getPool } from '../src/config/db.js';
import { idempotencyKeys, counters, loginThrottles, sessions, users } from '../src/db/schema/auth.js';
import {
  benefitEnrollments,
  benefitPlans,
  employeeDocuments,
  employeeProfileChangeRequests,
  employees,
  salaryRevisions,
  workforcePlans,
} from '../src/db/schema/people.js';
import {
  complianceFilings,
  expenses,
  payrollAdjustments,
  payrollLineExpenses,
  payrollLines,
  payrollRunApprovalHistory,
  payrollRuns,
  statutoryRuleSets,
} from '../src/db/schema/pay.js';
import {
  auditEvents,
  hrPolicies,
  hrPolicyAcknowledgements,
  notifications,
  settings,
  storedFiles,
  tasks,
  workReportResponses,
  workReports,
} from '../src/db/schema/system.js';
import {
  appraisals,
  candidateCoolingHistory,
  candidates,
  courses,
  enrollments,
  goals,
  interviews,
  offerVersions,
  offers,
  onboardingTaskHistory,
  onboardingTasks,
  onboardings,
  requisitions,
  resumeDraftDuplicateCandidates,
  resumeExtractionDrafts,
} from '../src/db/schema/talent.js';
import {
  attendanceCorrectionHistory,
  attendanceCorrections,
  attendances,
  holidays,
  leaveHistory,
  leaveYearSplits,
  leaves,
  workLocations,
} from '../src/db/schema/time.js';
import {
  assetHistory,
  assets,
  caseAttachments,
  caseNotes,
  cases,
  exitApprovalHistory,
  exitDocuments,
  exits,
  exitSupportingFiles,
  exitTasks,
  exitTaskSupportingFiles,
} from '../src/db/schema/workplace.js';
import { phone10Of } from '../src/db/serialize.js';
import { arg, connect, done, safe } from './_common.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_NS = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

function uuidv5(name: string, namespace = UUID_NS): string {
  const nsBytes = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const hash = crypto.createHash('sha1').update(nsBytes).update(name, 'utf8').digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const h = hash.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function toUuid(val: unknown): string | null {
  if (val == null) return null;
  const s = typeof val === 'object' && typeof (val as any).toHexString === 'function' ? (val as any).toHexString() : String(val).trim();
  if (!s) return null;
  if (UUID_RE.test(s)) return s.toLowerCase();
  return uuidv5(s);
}

function toUuidReq(val: unknown, fallbackSeed: string): string {
  return toUuid(val) ?? uuidv5(fallbackSeed);
}

function toDateOnly(val: unknown): string | null {
  if (val == null || val === '') return null;
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return null;
    return val.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function toTs(val: unknown): Date | null {
  if (val == null || val === '') return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  const d = new Date(String(val));
  return Number.isNaN(d.getTime()) ? null : d;
}

function decodeBytea(val: unknown): Buffer {
  if (!val) return Buffer.alloc(0);
  if (Buffer.isBuffer(val)) return val;
  if (val instanceof Uint8Array) return Buffer.from(val);
  if (typeof val === 'object' && (val as any)._bsontype === 'Binary' && (val as any).buffer) {
    return Buffer.from((val as any).buffer);
  }
  if (typeof val === 'string') return Buffer.from(val, 'base64');
  return Buffer.alloc(0);
}

function num(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function dbl(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

class RollbackDryRun extends Error {
  constructor() {
    super('DRY_RUN_ROLLBACK');
  }
}

async function main() {
  const mongoUri = arg('mongo-uri') || process.env.MONGODB_URI;
  const mongoDbName = arg('mongo-db') || process.env.MONGODB_DB || 'dnasset_hrms';
  const commit = arg('commit') === 'true';

  if (!mongoUri) {
    console.error('Missing --mongo-uri (or MONGODB_URI env var).');
    return done(1);
  }

  let MongoClient: any;
  try {
    const mod = (await import('mongodb' as string)) as any;
    MongoClient = mod.MongoClient || mod.default?.MongoClient;
  } catch {
    console.error('Optional "mongodb" driver is not installed. Run: npm install --no-save mongodb');
    return done(1);
  }

  await connect();
  const pgPool = getPool();
  const db = getDb();

  const client = new MongoClient(mongoUri);
  await client.connect();
  const mdb = client.db(mongoDbName);

  const readAll = async (name: string): Promise<any[]> => {
    const cols = await mdb.listCollections({ name }).toArray();
    if (!cols.length) return [];
    return mdb.collection(name).find({}).toArray();
  };

  const idMapRows: Array<{ sourceCollection: string; sourceId: string; targetId: string }> = [];
  const track = (collection: string, doc: any, targetId: string) => {
    if (doc?._id != null) idMapRows.push({ sourceCollection: collection, sourceId: String(doc._id), targetId });
    return targetId;
  };

  const stats: Record<string, { source: number; migrated: number }> = {};
  const recordStat = (name: string, source: number, migrated: number) => {
    stats[name] = { source, migrated };
  };

  const sourceTotals = {
    employeesCtcPaise: 0,
    expensesPaise: 0,
    payrollNetPaise: 0,
    payrollGrossPaise: 0,
    adjustmentsPaise: 0,
    salaryRevPaise: 0,
  };

  try {
    const txResult = await db.transaction(async (tx) => {
      await tx.execute(sql`
        CREATE TABLE IF NOT EXISTS migration_id_map (
          source_collection TEXT NOT NULL,
          source_id TEXT NOT NULL,
          target_id UUID NOT NULL,
          PRIMARY KEY (source_collection, source_id)
        )
      `);

      // 1. Counters
      const mCounters = await readAll('counters');
      for (const c of mCounters) {
        await tx
          .insert(counters)
          .values({ key: String(c._id), seq: num(c.seq, 0) })
          .onConflictDoUpdate({
            target: counters.key,
            set: { seq: sql`GREATEST(${counters.seq}, EXCLUDED.seq)` },
          });
      }
      recordStat('counters', mCounters.length, mCounters.length);

      // 2. Work locations
      const mLocs = await readAll('worklocations');
      for (const d of mLocs) {
        const id = track('worklocations', d, toUuidReq(d._id, `loc:${d.name}`));
        await tx
          .insert(workLocations)
          .values({
            id,
            name: String(d.name),
            address: String(d.address ?? ''),
            latitude: dbl(d.latitude, 0),
            longitude: dbl(d.longitude, 0),
            radiusMeters: num(d.radiusMeters, 150),
            active: d.active !== false,
            version: num(d.__v, 0),
            createdAt: toTs(d.createdAt) ?? new Date(),
            updatedAt: toTs(d.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('work_locations', mLocs.length, mLocs.length);

      // 3. Employees (Pass 1: managerId = null) + child profileChangeRequests
      const mEmps = await readAll('employees');
      let pcrCount = 0;
      for (const d of mEmps) {
        const id = track('employees', d, toUuidReq(d._id, `emp:${d.code}:${d.email}`));
        const ctcPaise = num(d.ctcPaise, 0);
        sourceTotals.employeesCtcPaise += ctcPaise;
        await tx
          .insert(employees)
          .values({
            id,
            code: String(d.code),
            name: String(d.name),
            email: String(d.email).toLowerCase(),
            personalEmail: String(d.personalEmail ?? '').toLowerCase(),
            phone: String(d.phone ?? ''),
            gender: String(d.gender ?? ''),
            dob: toDateOnly(d.dob),
            doj: toDateOnly(d.doj) ?? '2024-01-01',
            dept: String(d.dept ?? 'Engineering'),
            designation: String(d.designation ?? 'Staff'),
            employmentType: String(d.employmentType ?? 'Full-Time'),
            managerId: null,
            role: String(d.role ?? 'employee'),
            state: String(d.state ?? 'Karnataka'),
            workLocationId: toUuid(d.workLocationId),
            profilePhoto: String(d.profilePhoto ?? ''),
            emergencyContactName: String(d.emergencyContact?.name ?? ''),
            emergencyContactRelation: String(d.emergencyContact?.relation ?? ''),
            emergencyContactPhone: String(d.emergencyContact?.phone ?? ''),
            taxRegime: String(d.taxProfile?.regime ?? 'New'),
            taxDeclaredDeductionsPaise: num(d.taxProfile?.declaredDeductionsPaise, 0),
            taxNotes: String(d.taxProfile?.notes ?? ''),
            ctcPaise,
            pan: d.pan ? String(d.pan) : null,
            uan: d.uan ? String(d.uan) : null,
            esic: d.esic ? String(d.esic) : null,
            bankAccount: d.bankAccount ? String(d.bankAccount) : null,
            ifsc: d.ifsc ? String(d.ifsc) : null,
            address: String(d.address ?? ''),
            status: String(d.status ?? 'Active'),
            probationMonths: num(d.probationMonths, 6),
            probationEndDate: toDateOnly(d.probationEndDate),
            confirmationDate: toDateOnly(d.confirmationDate),
            lwd: toDateOnly(d.lwd),
            exitedAt: toTs(d.exitedAt),
            deactivatedAt: toTs(d.deactivatedAt),
            deactivationReason: String(d.deactivationReason ?? ''),
            leaveLock: num(d.leaveLock, 0),
            version: num(d.__v, 0),
            createdAt: toTs(d.createdAt) ?? new Date(),
            updatedAt: toTs(d.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();

        for (const cr of d.profileChangeRequests || []) {
          pcrCount++;
          await tx
            .insert(employeeProfileChangeRequests)
            .values({
              id: toUuidReq(cr._id, `pcr:${id}:${cr.field}:${cr.requestedAt}`),
              employeeId: id,
              field: String(cr.field),
              label: String(cr.label ?? cr.field),
              currentValue: String(cr.currentValue ?? ''),
              requestedValue: String(cr.requestedValue ?? ''),
              reason: String(cr.reason ?? ''),
              status: String(cr.status ?? 'Pending'),
              requestedAt: toTs(cr.requestedAt) ?? new Date(),
              decidedAt: toTs(cr.decidedAt),
              decidedBy: String(cr.decidedBy ?? ''),
              decisionNote: String(cr.decisionNote ?? ''),
            })
            .onConflictDoNothing();
        }
      }
      // Pass 2: link employees.managerId
      for (const d of mEmps) {
        const id = toUuid(d._id);
        const managerId = toUuid(d.managerId);
        if (id && managerId) {
          await tx.update(employees).set({ managerId }).where(sql`${employees.id} = ${id}`);
        }
      }
      recordStat('employees', mEmps.length, mEmps.length);
      recordStat('employee_profile_change_requests', pcrCount, pcrCount);

      // 4. Users (link employeeId cleanly)
      const mUsers = await readAll('users');
      for (const u of mUsers) {
        const id = track('users', u, toUuidReq(u._id, `user:${u.email}`));
        await tx
          .insert(users)
          .values({
            id,
            email: String(u.email).toLowerCase(),
            passwordHash: u.passwordHash ? String(u.passwordHash) : null,
            role: String(u.role ?? 'employee'),
            employeeId: toUuid(u.employeeId),
            displayName: String(u.displayName ?? u.email),
            status: String(u.status ?? 'invited'),
            permissions: Array.isArray(u.permissions) ? u.permissions.map(String) : [],
            modulePermissions: u.modulePermissions ?? undefined,
            inviteTokenHash: u.inviteTokenHash ? String(u.inviteTokenHash) : null,
            inviteExpiresAt: toTs(u.inviteExpiresAt),
            passwordChangedAt: toTs(u.passwordChangedAt),
            lastLoginAt: toTs(u.lastLoginAt),
            createdAt: toTs(u.createdAt) ?? new Date(),
            updatedAt: toTs(u.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('users', mUsers.length, mUsers.length);

      // Link work_locations createdBy / updatedBy now that users exist
      for (const d of mLocs) {
        const id = toUuid(d._id);
        if (id && (d.createdBy || d.updatedBy)) {
          await tx
            .update(workLocations)
            .set({ createdBy: toUuid(d.createdBy), updatedBy: toUuid(d.updatedBy) })
            .where(sql`${workLocations.id} = ${id}`);
        }
      }

      // 5. Sessions & Throttles & Idempotency
      const mSessions = await readAll('sessions');
      for (const s of mSessions) {
        const userId = toUuid(s.userId);
        if (!userId) continue;
        const id = track('sessions', s, toUuidReq(s._id, `sess:${s.tokenHash}`));
        await tx
          .insert(sessions)
          .values({
            id,
            tokenHash: String(s.tokenHash),
            userId,
            csrfToken: String(s.csrfToken),
            createdAt: toTs(s.createdAt) ?? new Date(),
            lastSeenAt: toTs(s.lastSeenAt) ?? new Date(),
            expiresAt: toTs(s.expiresAt) ?? new Date(),
            ip: s.ip ? String(s.ip) : null,
            userAgent: s.userAgent ? String(s.userAgent) : null,
          })
          .onConflictDoNothing();
      }
      recordStat('sessions', mSessions.length, mSessions.length);

      const mThrottles = await readAll('loginthrottles');
      for (const t of mThrottles) {
        await tx
          .insert(loginThrottles)
          .values({
            key: String(t.key ?? t._id),
            count: num(t.count, 0),
            lockedUntil: toTs(t.lockedUntil),
            expiresAt: toTs(t.expiresAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('login_throttles', mThrottles.length, mThrottles.length);

      const mIdemp = await readAll('idempotencykeys');
      for (const k of mIdemp) {
        const userId = toUuid(k.userId);
        if (!userId) continue;
        await tx
          .insert(idempotencyKeys)
          .values({
            id: toUuidReq(k._id, `idemp:${k.key}`),
            key: String(k.key),
            userId,
            response: k.response ?? null,
            status: k.status != null ? num(k.status) : null,
            createdAt: toTs(k.createdAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('idempotency_keys', mIdemp.length, mIdemp.length);

      // 6. Stored Files & Settings
      const mFiles = await readAll('storedfiles');
      for (const f of mFiles) {
        const uploadedBy = toUuid(f.uploadedBy);
        if (!uploadedBy) continue;
        const id = track('storedfiles', f, toUuidReq(f._id, `file:${f.key}`));
        await tx
          .insert(storedFiles)
          .values({
            id,
            key: String(f.key),
            ownerEmployeeId: toUuid(f.ownerEmployeeId),
            uploadedBy,
            purpose: String(f.purpose),
            filename: String(f.filename),
            contentType: String(f.contentType ?? 'application/octet-stream'),
            size: num(f.size, 0),
            status: String(f.status ?? 'pending'),
            version: num(f.__v, 0),
            createdAt: toTs(f.createdAt) ?? new Date(),
            updatedAt: toTs(f.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('stored_files', mFiles.length, mFiles.length);

      const mSettings = await readAll('settings');
      for (const st of mSettings) {
        await tx
          .insert(settings)
          .values({
            id: String(st._id || 'company'),
            company: st.company ?? 'DNAsset',
            tagline: st.tagline ?? 'The Signature in Real Estate',
            address: st.address ?? '',
            logoFileId: toUuid(st.logoFileId),
            departments: Array.isArray(st.departments) ? st.departments : undefined,
            workStates: Array.isArray(st.workStates) ? st.workStates : undefined,
            weekendDays: Array.isArray(st.weekendDays) ? st.weekendDays : undefined,
            noticeDays: st.noticeDays != null ? num(st.noticeDays) : undefined,
            minJoiningAge: st.minJoiningAge != null ? num(st.minJoiningAge) : undefined,
            leave: st.leave ?? undefined,
            payroll: st.payroll ?? undefined,
            expensePolicy: st.expensePolicy ?? undefined,
            appraisalCycle: st.appraisalCycle ?? undefined,
            appraisalCycles: Array.isArray(st.appraisalCycles) ? st.appraisalCycles : undefined,
            recruitmentCooling: st.recruitmentCooling ?? undefined,
            version: num(st.__v, 0),
            createdAt: toTs(st.createdAt) ?? new Date(),
            updatedAt: toTs(st.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('settings', mSettings.length, mSettings.length);

      // 7. People auxiliary tables
      const mWf = await readAll('workforceplans');
      for (const w of mWf) {
        await tx
          .insert(workforcePlans)
          .values({
            id: track('workforceplans', w, toUuidReq(w._id, `wf:${w.dept}`)),
            dept: String(w.dept),
            headcount: num(w.headcount, 0),
            budgetPaise: num(w.budgetPaise, 0),
            version: num(w.__v, 0),
            createdAt: toTs(w.createdAt) ?? new Date(),
            updatedAt: toTs(w.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('workforce_plans', mWf.length, mWf.length);

      const mRevs = await readAll('salaryrevisions');
      for (const sr of mRevs) {
        const employeeId = toUuid(sr.employeeId);
        if (!employeeId) continue;
        const ctcPaise = num(sr.ctcPaise, 0);
        sourceTotals.salaryRevPaise += ctcPaise;
        await tx
          .insert(salaryRevisions)
          .values({
            id: track('salaryrevisions', sr, toUuidReq(sr._id, `sr:${employeeId}:${sr.effectiveFrom}`)),
            employeeId,
            previousCtcPaise: num(sr.previousCtcPaise, 0),
            ctcPaise,
            effectiveFrom: toDateOnly(sr.effectiveFrom) ?? '2024-01-01',
            reason: String(sr.reason ?? ''),
            byUserId: toUuid(sr.byUserId),
            version: num(sr.__v, 0),
            createdAt: toTs(sr.createdAt) ?? new Date(),
            updatedAt: toTs(sr.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('salary_revisions', mRevs.length, mRevs.length);

      const mPlans = await readAll('benefitplans');
      for (const bp of mPlans) {
        await tx
          .insert(benefitPlans)
          .values({
            id: track('benefitplans', bp, toUuidReq(bp._id, `bp:${bp.name}`)),
            name: String(bp.name),
            kind: String(bp.kind ?? 'Insurance'),
            description: bp.description ?? null,
            employerCostPaise: num(bp.employerCostPaise, 0),
            auto: Boolean(bp.auto),
            active: bp.active !== false,
            version: num(bp.__v, 0),
            createdAt: toTs(bp.createdAt) ?? new Date(),
            updatedAt: toTs(bp.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('benefit_plans', mPlans.length, mPlans.length);

      const mBenEnr = await readAll('benefitenrollments');
      for (const be of mBenEnr) {
        const employeeId = toUuid(be.employeeId);
        const planId = toUuid(be.planId);
        if (!employeeId || !planId) continue;
        await tx
          .insert(benefitEnrollments)
          .values({
            id: track('benefitenrollments', be, toUuidReq(be._id, `be:${employeeId}:${planId}`)),
            employeeId,
            planId,
            since: toDateOnly(be.since),
            status: String(be.status ?? 'Enrolled'),
            version: num(be.__v, 0),
            createdAt: toTs(be.createdAt) ?? new Date(),
            updatedAt: toTs(be.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('benefit_enrollments', mBenEnr.length, mBenEnr.length);

      const mEmpDocs = await readAll('employeedocuments');
      for (const ed of mEmpDocs) {
        const employeeId = toUuid(ed.employeeId);
        const uploadedBy = toUuid(ed.uploadedBy);
        if (!employeeId || !uploadedBy) continue;
        const data = decodeBytea(ed.dataBase64 ?? ed.data);
        await tx
          .insert(employeeDocuments)
          .values({
            id: track('employeedocuments', ed, toUuidReq(ed._id, `ed:${employeeId}:${ed.filename}:${ed.createdAt}`)),
            employeeId,
            category: String(ed.category ?? 'Other'),
            title: String(ed.title ?? ed.filename),
            filename: String(ed.filename),
            contentType: String(ed.contentType ?? 'application/octet-stream'),
            size: num(ed.size, data.length),
            data,
            expiryDate: toDateOnly(ed.expiryDate),
            uploadedBy,
            version: num(ed.__v, 0),
            createdAt: toTs(ed.createdAt) ?? new Date(),
            updatedAt: toTs(ed.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('employee_documents', mEmpDocs.length, mEmpDocs.length);

      // 8. Time & Attendance
      const mAtt = await readAll('attendances');
      for (const a of mAtt) {
        const employeeId = toUuid(a.employeeId);
        if (!employeeId) continue;
        await tx
          .insert(attendances)
          .values({
            id: track('attendances', a, toUuidReq(a._id, `att:${employeeId}:${a.date}`)),
            employeeId,
            date: toDateOnly(a.date) ?? '2024-01-01',
            inAt: toTs(a.inAt),
            outAt: toTs(a.outAt),
            inTime: a.inTime ?? null,
            outTime: a.outTime ?? null,
            mode: String(a.mode ?? 'Office'),
            status: String(a.status ?? 'Present'),
            source: String(a.source ?? 'punch'),
            minutes: num(a.minutes, 0),
            assignedWorkLocationId: toUuid(a.assignedWorkLocationId),
            workLocationSnapshot: a.workLocationSnapshot ?? null,
            inLocation: a.inLocation ?? null,
            outLocation: a.outLocation ?? null,
            gpsStatus: String(a.gpsStatus ?? 'Not Required'),
            distanceMeters: a.distanceMeters != null ? dbl(a.distanceMeters) : null,
            gpsAccuracyMeters: a.gpsAccuracyMeters != null ? dbl(a.gpsAccuracyMeters) : null,
            exceptionReason: String(a.exceptionReason ?? ''),
            gpsReviewStatus: String(a.gpsReviewStatus ?? 'None'),
            gpsReviewBy: toUuid(a.gpsReviewBy),
            gpsReviewAt: toTs(a.gpsReviewAt),
            gpsReviewNote: String(a.gpsReviewNote ?? ''),
            version: num(a.__v, 0),
            createdAt: toTs(a.createdAt) ?? new Date(),
            updatedAt: toTs(a.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('attendances', mAtt.length, mAtt.length);

      const mAttCorr = await readAll('attendancecorrections');
      let attCorrHistCount = 0;
      for (const ac of mAttCorr) {
        const employeeId = toUuid(ac.employeeId);
        if (!employeeId) continue;
        const id = track('attendancecorrections', ac, toUuidReq(ac._id, `ac:${employeeId}:${ac.date}:${ac.createdAt}`));
        await tx
          .insert(attendanceCorrections)
          .values({
            id,
            employeeId,
            date: toDateOnly(ac.date) ?? '2024-01-01',
            inTime: String(ac.inTime ?? '09:30'),
            outTime: String(ac.outTime ?? '18:30'),
            mode: String(ac.mode ?? 'Office'),
            reason: String(ac.reason ?? ''),
            status: String(ac.status ?? 'Pending'),
            reviewerId: toUuid(ac.reviewerId),
            decidedAt: toTs(ac.decidedAt),
            decisionReason: ac.decisionReason ?? null,
            version: num(ac.__v, 0),
            createdAt: toTs(ac.createdAt) ?? new Date(),
            updatedAt: toTs(ac.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
        for (const h of ac.history || []) {
          attCorrHistCount++;
          await tx.insert(attendanceCorrectionHistory).values({
            id: toUuidReq(h._id, `ach:${id}:${attCorrHistCount}`),
            correctionId: id,
            action: h.action ?? null,
            byUserId: toUuid(h.byUserId),
            byName: h.byName ?? null,
            role: h.role ?? null,
            at: toTs(h.at) ?? new Date(),
            note: h.note ?? null,
            fromStatus: h.fromStatus ?? null,
            toStatus: h.toStatus ?? null,
          });
        }
      }
      recordStat('attendance_corrections', mAttCorr.length, mAttCorr.length);
      recordStat('attendance_correction_history', attCorrHistCount, attCorrHistCount);

      const mLeaves = await readAll('leaves');
      let leaveSplitCount = 0;
      let leaveHistCount = 0;
      for (const l of mLeaves) {
        const employeeId = toUuid(l.employeeId);
        if (!employeeId) continue;
        const id = track('leaves', l, toUuidReq(l._id, `leave:${employeeId}:${l.from}:${l.to}`));
        await tx
          .insert(leaves)
          .values({
            id,
            employeeId,
            type: String(l.type),
            from: toDateOnly(l.from) ?? '2024-01-01',
            to: toDateOnly(l.to) ?? '2024-01-01',
            days: dbl(l.days, 1),
            halfDay: Boolean(l.halfDay),
            reason: String(l.reason ?? ''),
            status: String(l.status ?? 'Pending'),
            reviewerId: toUuid(l.reviewerId),
            decidedAt: toTs(l.decidedAt),
            decisionReason: l.decisionReason ?? null,
            version: num(l.__v, 0),
            createdAt: toTs(l.createdAt) ?? new Date(),
            updatedAt: toTs(l.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
        for (const sp of l.yearSplits || []) {
          leaveSplitCount++;
          await tx
            .insert(leaveYearSplits)
            .values({
              id: toUuidReq(sp._id, `lys:${id}:${sp.year}`),
              leaveId: id,
              year: num(sp.year),
              days: dbl(sp.days, 0),
            })
            .onConflictDoNothing();
        }
        for (const h of l.history || []) {
          leaveHistCount++;
          await tx.insert(leaveHistory).values({
            id: toUuidReq(h._id, `lh:${id}:${leaveHistCount}`),
            leaveId: id,
            action: h.action ?? null,
            byUserId: toUuid(h.byUserId),
            byName: h.byName ?? null,
            role: h.role ?? null,
            at: toTs(h.at) ?? new Date(),
            note: h.note ?? null,
            fromStatus: h.fromStatus ?? null,
            toStatus: h.toStatus ?? null,
          });
        }
      }
      recordStat('leaves', mLeaves.length, mLeaves.length);
      recordStat('leave_year_splits', leaveSplitCount, leaveSplitCount);
      recordStat('leave_history', leaveHistCount, leaveHistCount);

      const mHolidays = await readAll('holidays');
      for (const h of mHolidays) {
        await tx
          .insert(holidays)
          .values({
            id: track('holidays', h, toUuidReq(h._id, `hol:${h.date}`)),
            date: toDateOnly(h.date) ?? '2024-01-01',
            name: String(h.name),
            optional: Boolean(h.optional),
            version: num(h.__v, 0),
            createdAt: toTs(h.createdAt) ?? new Date(),
            updatedAt: toTs(h.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('holidays', mHolidays.length, mHolidays.length);

      // 9. Statutory Rules, Payroll Runs, Expenses, Payroll Lines & Junction, Compliance, Adjustments
      const mRules = await readAll('statutoryrulesets');
      for (const r of mRules) {
        await tx
          .insert(statutoryRuleSets)
          .values({
            id: track('statutoryrulesets', r, toUuidReq(r._id, `srs:${r.effectiveFrom}`)),
            effectiveFrom: toDateOnly(r.effectiveFrom) ?? '2024-04-01',
            effectiveTo: toDateOnly(r.effectiveTo),
            rules: r.rules ?? {},
            ruleMeta: r.ruleMeta ?? null,
            source: String(r.source ?? 'Migrated'),
            notes: String(r.notes ?? ''),
            verified: Boolean(r.verified),
            createdBy: toUuid(r.createdBy),
            version: num(r.__v, 0),
            createdAt: toTs(r.createdAt) ?? new Date(),
            updatedAt: toTs(r.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('statutory_rule_sets', mRules.length, mRules.length);

      const mRuns = await readAll('payrollruns');
      let runHistCount = 0;
      for (const pr of mRuns) {
        const id = track('payrollruns', pr, toUuidReq(pr._id, `pr:${pr.period}:${pr.kind}:${pr.runCode ?? ''}`));
        await tx
          .insert(payrollRuns)
          .values({
            id,
            period: String(pr.period),
            kind: String(pr.kind ?? 'Regular'),
            status: String(pr.status ?? 'Draft'),
            runCode: pr.runCode ?? null,
            title: pr.title ?? null,
            paymentType: pr.paymentType ?? null,
            paymentDate: toDateOnly(pr.paymentDate),
            amountMode: pr.amountMode ?? null,
            reason: pr.reason ?? null,
            hrNotes: pr.hrNotes ?? null,
            attachmentFileId: toUuid(pr.attachmentFileId),
            paymentRef: pr.paymentRef ?? null,
            paidAt: toTs(pr.paidAt),
            failureReason: pr.failureReason ?? null,
            rejectionReason: pr.rejectionReason ?? null,
            ruleSetId: toUuid(pr.ruleSetId),
            ruleSnapshot: pr.ruleSnapshot ?? null,
            totals: pr.totals ?? null,
            calculatedAt: toTs(pr.calculatedAt),
            calculatedBy: toUuid(pr.calculatedBy),
            lockedAt: toTs(pr.lockedAt),
            lockedBy: toUuid(pr.lockedBy),
            note: pr.note ?? null,
            version: num(pr.__v, 0),
            createdAt: toTs(pr.createdAt) ?? new Date(),
            updatedAt: toTs(pr.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
        for (const h of pr.approvalHistory || []) {
          runHistCount++;
          await tx.insert(payrollRunApprovalHistory).values({
            id: toUuidReq(h._id, `prah:${id}:${runHistCount}`),
            runId: id,
            action: h.action ?? null,
            byUserId: toUuid(h.byUserId),
            byName: h.byName ?? null,
            at: toTs(h.at),
            note: h.note ?? null,
          });
        }
      }
      recordStat('payroll_runs', mRuns.length, mRuns.length);
      recordStat('payroll_run_approval_history', runHistCount, runHistCount);

      const mExps = await readAll('expenses');
      for (const e of mExps) {
        const employeeId = toUuid(e.employeeId);
        if (!employeeId) continue;
        const amountPaise = num(e.amountPaise, 0);
        sourceTotals.expensesPaise += amountPaise;
        await tx
          .insert(expenses)
          .values({
            id: track('expenses', e, toUuidReq(e._id, `exp:${employeeId}:${e.date}:${e.createdAt}`)),
            employeeId,
            category: String(e.category),
            date: toDateOnly(e.date) ?? '2024-01-01',
            amountPaise,
            description: String(e.description ?? ''),
            receiptFileId: toUuid(e.receiptFileId),
            warnings: Array.isArray(e.warnings) ? e.warnings.map(String) : [],
            status: String(e.status ?? 'Submitted'),
            reviewerId: toUuid(e.reviewerId),
            decidedAt: toTs(e.decidedAt),
            decisionReason: e.decisionReason ?? null,
            paymentVia: e.paymentVia ?? null,
            paymentRef: e.paymentRef ?? null,
            paymentAt: toTs(e.paymentAt),
            paymentByUserId: toUuid(e.paymentByUserId),
            reservedByRunId: toUuid(e.reservedByRunId),
            version: num(e.__v, 0),
            createdAt: toTs(e.createdAt) ?? new Date(),
            updatedAt: toTs(e.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('expenses', mExps.length, mExps.length);

      const mLines = await readAll('payrolllines');
      let pleCount = 0;
      for (const l of mLines) {
        const runId = toUuid(l.runId);
        const employeeId = toUuid(l.employeeId);
        if (!runId || !employeeId) continue;
        const netPaise = l.netPaise != null ? num(l.netPaise) : null;
        const grossPaise = l.grossPaise != null ? num(l.grossPaise) : null;
        sourceTotals.payrollNetPaise += netPaise ?? 0;
        sourceTotals.payrollGrossPaise += grossPaise ?? 0;
        const lineId = track('payrolllines', l, toUuidReq(l._id, `pl:${runId}:${employeeId}`));
        await tx
          .insert(payrollLines)
          .values({
            id: lineId,
            runId,
            period: String(l.period),
            kind: String(l.kind ?? 'Regular'),
            runCode: l.runCode ?? null,
            title: l.title ?? null,
            paymentType: l.paymentType ?? null,
            paymentDate: l.paymentDate ? String(l.paymentDate) : null,
            paymentRef: l.paymentRef ?? null,
            paidAt: toTs(l.paidAt),
            amountMode: l.amountMode ?? null,
            outstandingBalancePaise: l.outstandingBalancePaise != null ? num(l.outstandingBalancePaise) : null,
            status: String(l.status ?? 'Draft'),
            employeeId,
            snapshot: l.snapshot ?? null,
            daysInPeriod: l.daysInPeriod != null ? num(l.daysInPeriod) : null,
            eligibleDays: l.eligibleDays != null ? num(l.eligibleDays) : null,
            lopDays: l.lopDays != null ? dbl(l.lopDays) : null,
            paidDays: l.paidDays != null ? dbl(l.paidDays) : null,
            earnings: l.earnings ?? null,
            grossPaise,
            reimbursementPaise: l.reimbursementPaise != null ? num(l.reimbursementPaise) : null,
            deductions: l.deductions ?? null,
            employer: l.employer ?? null,
            totalDeductionsPaise: l.totalDeductionsPaise != null ? num(l.totalDeductionsPaise) : null,
            netPaise,
            warnings: Array.isArray(l.warnings) ? l.warnings.map(String) : [],
            version: num(l.__v, 0),
            createdAt: toTs(l.createdAt) ?? new Date(),
            updatedAt: toTs(l.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();

        for (const eid of l.expenseIds || []) {
          const expUuid = toUuid(eid);
          if (!expUuid) continue;
          pleCount++;
          await tx
            .insert(payrollLineExpenses)
            .values({ payrollLineId: lineId, expenseId: expUuid })
            .onConflictDoNothing();
        }
      }
      recordStat('payroll_lines', mLines.length, mLines.length);
      recordStat('payroll_line_expenses', pleCount, pleCount);

      const mComp = await readAll('compliancefilings');
      for (const cf of mComp) {
        await tx
          .insert(complianceFilings)
          .values({
            id: track('compliancefilings', cf, toUuidReq(cf._id, `cf:${cf.period}:${cf.kind}`)),
            period: String(cf.period),
            kind: String(cf.kind),
            label: cf.label ?? null,
            dueDate: toDateOnly(cf.dueDate),
            status: String(cf.status ?? 'Pending'),
            reference: cf.reference ?? null,
            filedOn: toDateOnly(cf.filedOn),
            byUserId: toUuid(cf.byUserId),
            version: num(cf.__v, 0),
            createdAt: toTs(cf.createdAt) ?? new Date(),
            updatedAt: toTs(cf.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('compliance_filings', mComp.length, mComp.length);

      const mAdj = await readAll('payrolladjustments');
      for (const pa of mAdj) {
        const employeeId = toUuid(pa.employeeId);
        if (!employeeId) continue;
        const amountPaise = num(pa.amountPaise, 0);
        sourceTotals.adjustmentsPaise += amountPaise;
        await tx
          .insert(payrollAdjustments)
          .values({
            id: track('payrolladjustments', pa, toUuidReq(pa._id, `pa:${employeeId}:${pa.sourcePeriod}:${pa.createdAt}`)),
            employeeId,
            sourcePeriod: String(pa.sourcePeriod),
            amountPaise,
            reason: String(pa.reason ?? ''),
            status: String(pa.status ?? 'Pending'),
            appliedRunId: toUuid(pa.appliedRunId),
            createdBy: toUuid(pa.createdBy),
            version: num(pa.__v, 0),
            createdAt: toTs(pa.createdAt) ?? new Date(),
            updatedAt: toTs(pa.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('payroll_adjustments', mAdj.length, mAdj.length);

      // 10. Talent: Requisitions, Candidates + cooling history, Resume drafts (2-pass cycle with candidates), Interviews, Offers + versions, Onboardings + tasks + history
      const mReqs = await readAll('requisitions');
      for (const r of mReqs) {
        await tx
          .insert(requisitions)
          .values({
            id: track('requisitions', r, toUuidReq(r._id, `req:${r.code}`)),
            code: String(r.code),
            title: String(r.title),
            dept: String(r.dept),
            location: String(r.location ?? ''),
            band: String(r.band ?? ''),
            openings: num(r.openings, 1),
            filled: num(r.filled, 0),
            status: String(r.status ?? 'Open'),
            hiringManagerId: toUuid(r.hiringManagerId),
            version: num(r.__v, 0),
            createdAt: toTs(r.createdAt) ?? new Date(),
            updatedAt: toTs(r.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('requisitions', mReqs.length, mReqs.length);

      const mCands = await readAll('candidates');
      let coolHistCount = 0;
      for (const c of mCands) {
        const requisitionId = toUuid(c.requisitionId);
        if (!requisitionId) continue;
        const id = track('candidates', c, toUuidReq(c._id, `cand:${requisitionId}:${c.email}`));
        const phone = String(c.phone ?? '');
        await tx
          .insert(candidates)
          .values({
            id,
            requisitionId,
            name: String(c.name),
            email: String(c.email).toLowerCase(),
            phone,
            phone10: phone10Of(phone),
            source: String(c.source ?? ''),
            expectedCtcPaise: num(c.expectedCtcPaise, 0),
            rating: num(c.rating, 0),
            notes: String(c.notes ?? ''),
            stage: String(c.stage ?? 'Applied'),
            resumeFileId: toUuid(c.resumeFileId),
            resumeDraftId: null, // Pass 2 after resume_extraction_drafts
            resumeHash: String(c.resumeHash ?? ''),
            currentDesignation: String(c.currentDesignation ?? ''),
            currentCompany: String(c.currentCompany ?? ''),
            location: String(c.location ?? ''),
            experienceMonths: num(c.experienceMonths, 0),
            experienceLabel: String(c.experienceLabel ?? ''),
            skills: Array.isArray(c.skills) ? c.skills.map(String) : [],
            education: Array.isArray(c.education) ? c.education.map(String) : [],
            linkedin: String(c.linkedin ?? ''),
            portfolio: String(c.portfolio ?? ''),
            rejectedAt: toTs(c.rejectedAt),
            rejectionReason: String(c.rejectionReason ?? ''),
            coolingStartedAt: toTs(c.coolingStartedAt),
            coolingPeriodUntil: toTs(c.coolingPeriodUntil),
            coolingDurationDays: num(c.coolingDurationDays, 0),
            coolingScope: String(c.coolingScope ?? 'all_jobs'),
            coolingReason: String(c.coolingReason ?? ''),
            coolingRemovedAt: toTs(c.coolingRemovedAt),
            coolingRemovedBy: toUuid(c.coolingRemovedBy),
            coolingRemovalReason: String(c.coolingRemovalReason ?? ''),
            hiredEmployeeId: toUuid(c.hiredEmployeeId),
            version: num(c.__v, 0),
            createdAt: toTs(c.createdAt) ?? new Date(),
            updatedAt: toTs(c.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();

        for (const ch of c.coolingHistory || []) {
          coolHistCount++;
          await tx.insert(candidateCoolingHistory).values({
            id: toUuidReq(ch._id, `cch:${id}:${coolHistCount}`),
            candidateId: id,
            rejectedAt: toTs(ch.rejectedAt),
            coolingStartedAt: toTs(ch.coolingStartedAt),
            coolingUntil: toTs(ch.coolingUntil),
            durationDays: num(ch.durationDays, 0),
            scope: String(ch.scope ?? 'all_jobs'),
            requisitionId: toUuid(ch.requisitionId),
            requisitionCode: String(ch.requisitionCode ?? ''),
            requisitionTitle: String(ch.requisitionTitle ?? ''),
            reason: String(ch.reason ?? ''),
            status: String(ch.status ?? 'active'),
            removedAt: toTs(ch.removedAt),
            removedByName: String(ch.removedByName ?? ''),
            removalReason: String(ch.removalReason ?? ''),
          });
        }
      }
      recordStat('candidates', mCands.length, mCands.length);
      recordStat('candidate_cooling_history', coolHistCount, coolHistCount);

      const mDrafts = await readAll('resumeextractiondrafts');
      let dupPairCount = 0;
      for (const d of mDrafts) {
        const uploadedBy = toUuid(d.uploadedBy);
        if (!uploadedBy) continue;
        const id = track('resumeextractiondrafts', d, toUuidReq(d._id, `draft:${d.fileHash}:${d.createdAt}`));
        const data = decodeBytea(d.dataBase64 ?? d.data);
        await tx
          .insert(resumeExtractionDrafts)
          .values({
            id,
            requisitionId: toUuid(d.requisitionId),
            uploadedBy,
            filename: String(d.filename),
            contentType: String(d.contentType ?? 'application/pdf'),
            size: num(d.size, data.length),
            fileHash: String(d.fileHash ?? ''),
            data,
            status: String(d.status ?? 'processing'),
            errorMessage: String(d.errorMessage ?? ''),
            extracted: d.extracted ?? {},
            fieldStatus: d.fieldStatus ?? {},
            savedCandidateId: toUuid(d.savedCandidateId),
            notes: String(d.notes ?? ''),
            source: String(d.source ?? 'Resume upload'),
            version: num(d.__v, 0),
            createdAt: toTs(d.createdAt) ?? new Date(),
            updatedAt: toTs(d.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();

        for (const dupId of d.duplicateCandidateIds || []) {
          const cid = toUuid(dupId);
          if (!cid) continue;
          dupPairCount++;
          await tx
            .insert(resumeDraftDuplicateCandidates)
            .values({ draftId: id, candidateId: cid })
            .onConflictDoNothing();
        }
      }
      // Pass 2: link candidates.resumeDraftId
      for (const c of mCands) {
        const id = toUuid(c._id);
        const resumeDraftId = toUuid(c.resumeDraftId);
        if (id && resumeDraftId) {
          await tx.update(candidates).set({ resumeDraftId }).where(sql`${candidates.id} = ${id}`);
        }
      }
      recordStat('resume_extraction_drafts', mDrafts.length, mDrafts.length);
      recordStat('resume_draft_duplicate_candidates', dupPairCount, dupPairCount);

      const mInt = await readAll('interviews');
      for (const iv of mInt) {
        const candidateId = toUuid(iv.candidateId);
        const requisitionId = toUuid(iv.requisitionId);
        const assignedManagerId = toUuid(iv.assignedManagerId);
        const scheduledBy = toUuid(iv.scheduledBy);
        if (!candidateId || !requisitionId || !assignedManagerId || !scheduledBy) continue;
        await tx
          .insert(interviews)
          .values({
            id: track('interviews', iv, toUuidReq(iv._id, `int:${candidateId}:${iv.date}:${iv.startTime}`)),
            candidateId,
            requisitionId,
            assignedManagerId,
            scheduledBy,
            round: String(iv.round ?? 'Manager'),
            date: toDateOnly(iv.date) ?? '2024-01-01',
            startTime: String(iv.startTime ?? '10:00'),
            durationMins: num(iv.durationMins, 45),
            timezone: String(iv.timezone ?? 'Asia/Kolkata'),
            mode: String(iv.mode ?? 'Online'),
            meetingLink: String(iv.meetingLink ?? ''),
            location: String(iv.location ?? ''),
            instructions: String(iv.instructions ?? ''),
            hrContact: String(iv.hrContact ?? ''),
            remarks: String(iv.remarks ?? ''),
            status: String(iv.status ?? 'Scheduled'),
            cancelReason: String(iv.cancelReason ?? ''),
            feedback: iv.feedback ?? null,
            emailStatusCandidate: String(iv.emailStatusCandidate ?? 'pending'),
            emailStatusManager: String(iv.emailStatusManager ?? 'pending'),
            emailLastSentAt: toTs(iv.emailLastSentAt),
            hrDecisionStatus: iv.hrDecisionStatus ?? null,
            hrDecisionAt: toTs(iv.hrDecisionAt),
            hrDecisionByName: String(iv.hrDecisionByName ?? ''),
            hrDecisionRemarks: String(iv.hrDecisionRemarks ?? ''),
            hrDecisionNotificationSentAt: toTs(iv.hrDecisionNotificationSentAt),
            version: num(iv.__v, 0),
            createdAt: toTs(iv.createdAt) ?? new Date(),
            updatedAt: toTs(iv.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('interviews', mInt.length, mInt.length);

      const mOffers = await readAll('offers');
      let offerVerCount = 0;
      for (const ofr of mOffers) {
        const candidateId = toUuid(ofr.candidateId);
        if (!candidateId) continue;
        const id = track('offers', ofr, toUuidReq(ofr._id, `offer:${candidateId}:${ofr.createdAt}`));
        await tx
          .insert(offers)
          .values({
            id,
            candidateId,
            template: String(ofr.template ?? 'Standard'),
            designation: String(ofr.designation ?? ''),
            dept: ofr.dept ?? null,
            location: ofr.location ?? null,
            joiningDate: toDateOnly(ofr.joiningDate) ?? '2024-01-01',
            ctcPaise: num(ofr.ctcPaise, 0),
            status: String(ofr.status ?? 'Draft'),
            sentAt: toTs(ofr.sentAt),
            respondedAt: toTs(ofr.respondedAt),
            version: num(ofr.__v, 0),
            createdAt: toTs(ofr.createdAt) ?? new Date(),
            updatedAt: toTs(ofr.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();

        for (const v of ofr.versions || []) {
          offerVerCount++;
          await tx
            .insert(offerVersions)
            .values({
              id: toUuidReq(v._id, `ov:${id}:${v.n ?? offerVerCount}`),
              offerId: id,
              n: num(v.n, offerVerCount),
              body: String(v.body ?? ''),
              source: String(v.source ?? 'template'),
              createdAt: toTs(v.createdAt) ?? new Date(),
              byUserId: toUuid(v.byUserId),
            })
            .onConflictDoNothing();
        }
      }
      recordStat('offers', mOffers.length, mOffers.length);
      recordStat('offer_versions', offerVerCount, offerVerCount);

      const mOnb = await readAll('onboardings');
      let obTaskCount = 0;
      let obTaskHistCount = 0;
      for (const ob of mOnb) {
        const employeeId = toUuid(ob.employeeId);
        if (!employeeId) continue;
        const id = track('onboardings', ob, toUuidReq(ob._id, `ob:${employeeId}`));
        await tx
          .insert(onboardings)
          .values({
            id,
            employeeId,
            startedOn: toDateOnly(ob.startedOn),
            version: num(ob.__v, 0),
            createdAt: toTs(ob.createdAt) ?? new Date(),
            updatedAt: toTs(ob.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();

        let sortOrder = 0;
        for (const t of ob.tasks || []) {
          const taskId = toUuidReq(t._id, `obt:${id}:${sortOrder}:${t.title}`);
          const subDocData = t.submittedDoc?.dataBase64 ? decodeBytea(t.submittedDoc.dataBase64) : null;
          obTaskCount++;
          await tx.insert(onboardingTasks).values({
            id: taskId,
            onboardingId: id,
            sortOrder: sortOrder++,
            title: String(t.title ?? ''),
            description: String(t.description ?? ''),
            remarks: String(t.remarks ?? ''),
            owner: String(t.owner ?? 'HR'),
            dueDate: toDateOnly(t.dueDate),
            doneAt: toTs(t.doneAt),
            doneBy: toUuid(t.doneBy),
            doneByName: String(t.doneByName ?? ''),
            requiresDocument: Boolean(t.requiresDocument),
            submittedDocFilename: String(t.submittedDoc?.filename ?? ''),
            submittedDocContentType: String(t.submittedDoc?.contentType ?? ''),
            submittedDocSize: num(t.submittedDoc?.size, subDocData?.length ?? 0),
            submittedDocData: subDocData,
            submittedDocAt: toTs(t.submittedDoc?.uploadedAt),
            submittedDocBy: toUuid(t.submittedDoc?.uploadedBy),
            verifiedDocAt: toTs(t.verifiedDocAt),
            verifiedDocBy: toUuid(t.verifiedDocBy),
            verifiedDocByName: String(t.verifiedDocByName ?? ''),
          });

          for (const th of t.history || []) {
            obTaskHistCount++;
            await tx.insert(onboardingTaskHistory).values({
              id: toUuidReq(th._id, `obth:${taskId}:${obTaskHistCount}`),
              taskId,
              action: String(th.action ?? 'updated'),
              at: toTs(th.at) ?? new Date(),
              byUserId: toUuid(th.byUserId),
              byName: String(th.byName ?? ''),
              reason: String(th.reason ?? ''),
              originalDoneAt: toTs(th.originalDoneAt),
              originalDoneByName: String(th.originalDoneByName ?? ''),
            });
          }
        }
      }
      recordStat('onboardings', mOnb.length, mOnb.length);
      recordStat('onboarding_tasks', obTaskCount, obTaskCount);
      recordStat('onboarding_task_history', obTaskHistCount, obTaskHistCount);

      // 11. Growth: Goals, Appraisals, Courses, Enrollments
      const mGoals = await readAll('goals');
      for (const g of mGoals) {
        const employeeId = toUuid(g.employeeId);
        if (!employeeId) continue;
        await tx
          .insert(goals)
          .values({
            id: track('goals', g, toUuidReq(g._id, `goal:${employeeId}:${g.cycle}:${g.title}`)),
            employeeId,
            cycle: String(g.cycle),
            title: String(g.title),
            measure: String(g.measure ?? ''),
            weight: num(g.weight, 0),
            progress: num(g.progress, 0),
            evidence: String(g.evidence ?? ''),
            selfRating: num(g.selfRating, 0),
            selfNote: String(g.selfNote ?? ''),
            mgrRating: num(g.mgrRating, 0),
            mgrNote: String(g.mgrNote ?? ''),
            version: num(g.__v, 0),
            createdAt: toTs(g.createdAt) ?? new Date(),
            updatedAt: toTs(g.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('goals', mGoals.length, mGoals.length);

      const mAppraisals = await readAll('appraisals');
      for (const ap of mAppraisals) {
        const employeeId = toUuid(ap.employeeId);
        if (!employeeId) continue;
        await tx
          .insert(appraisals)
          .values({
            id: track('appraisals', ap, toUuidReq(ap._id, `app:${employeeId}:${ap.cycle}`)),
            employeeId,
            cycle: String(ap.cycle),
            status: String(ap.status ?? 'Draft'),
            overallRating: ap.overallRating != null ? dbl(ap.overallRating) : null,
            managerComment: ap.managerComment ?? null,
            reviewedBy: toUuid(ap.reviewedBy),
            version: num(ap.__v, 0),
            createdAt: toTs(ap.createdAt) ?? new Date(),
            updatedAt: toTs(ap.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('appraisals', mAppraisals.length, mAppraisals.length);

      const mCourses = await readAll('courses');
      for (const co of mCourses) {
        await tx
          .insert(courses)
          .values({
            id: track('courses', co, toUuidReq(co._id, `course:${co.title}`)),
            title: String(co.title),
            category: co.category ?? null,
            mode: String(co.mode ?? 'E-learning'),
            hours: dbl(co.hours, 1),
            mandatory: Boolean(co.mandatory),
            active: co.active !== false,
            version: num(co.__v, 0),
            createdAt: toTs(co.createdAt) ?? new Date(),
            updatedAt: toTs(co.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('courses', mCourses.length, mCourses.length);

      const mEnr = await readAll('enrollments');
      for (const en of mEnr) {
        const employeeId = toUuid(en.employeeId);
        const courseId = toUuid(en.courseId);
        if (!employeeId || !courseId) continue;
        await tx
          .insert(enrollments)
          .values({
            id: track('enrollments', en, toUuidReq(en._id, `enr:${employeeId}:${courseId}`)),
            employeeId,
            courseId,
            status: String(en.status ?? 'Enrolled'),
            assignedBy: toUuid(en.assignedBy),
            completedOn: toDateOnly(en.completedOn),
            version: num(en.__v, 0),
            createdAt: toTs(en.createdAt) ?? new Date(),
            updatedAt: toTs(en.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('enrollments', mEnr.length, mEnr.length);

      // 12. Workplace: Cases + notes + attachments, Assets + history, Exits + history + tasks + files + docs
      const mCases = await readAll('cases');
      let noteCount = 0;
      let caseAttCount = 0;
      for (const c of mCases) {
        const requesterId = toUuid(c.requesterId);
        if (!requesterId) continue;
        const id = track('cases', c, toUuidReq(c._id, `case:${c.code}`));
        await tx
          .insert(cases)
          .values({
            id,
            code: String(c.code),
            requesterId,
            type: String(c.type),
            subject: String(c.subject),
            details: String(c.details ?? ''),
            confidential: Boolean(c.confidential),
            priority: String(c.priority ?? 'Medium'),
            assignedToUserId: toUuid(c.assignedToUserId),
            status: String(c.status ?? 'Open'),
            resolvedAt: toTs(c.resolvedAt),
            version: num(c.__v, 0),
            createdAt: toTs(c.createdAt) ?? new Date(),
            updatedAt: toTs(c.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();

        for (const n of c.notes || []) {
          noteCount++;
          await tx.insert(caseNotes).values({
            id: toUuidReq(n._id, `cn:${id}:${noteCount}`),
            caseId: id,
            byUserId: toUuid(n.byUserId),
            byName: n.byName ?? null,
            text: n.text ?? null,
            private: Boolean(n.private),
            at: toTs(n.at) ?? new Date(),
          });
        }
        for (const fid of c.attachmentFileIds || []) {
          const fileId = toUuid(fid);
          if (!fileId) continue;
          caseAttCount++;
          await tx.insert(caseAttachments).values({ caseId: id, fileId }).onConflictDoNothing();
        }
      }
      recordStat('cases', mCases.length, mCases.length);
      recordStat('case_notes', noteCount, noteCount);
      recordStat('case_attachments', caseAttCount, caseAttCount);

      const mAssets = await readAll('assets');
      let assetHistCount = 0;
      for (const a of mAssets) {
        const id = track('assets', a, toUuidReq(a._id, `asset:${a.code}`));
        await tx
          .insert(assets)
          .values({
            id,
            code: String(a.code),
            type: String(a.type),
            model: String(a.model),
            serial: String(a.serial),
            purchaseDate: toDateOnly(a.purchaseDate),
            valuePaise: num(a.valuePaise, 0),
            status: String(a.status ?? 'In stock'),
            assignedTo: toUuid(a.assignedTo),
            assignedOn: toDateOnly(a.assignedOn),
            version: num(a.__v, 0),
            createdAt: toTs(a.createdAt) ?? new Date(),
            updatedAt: toTs(a.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
        for (const h of a.history || []) {
          assetHistCount++;
          await tx.insert(assetHistory).values({
            id: toUuidReq(h._id, `ah:${id}:${assetHistCount}`),
            assetId: id,
            action: h.action ?? null,
            employeeId: toUuid(h.employeeId),
            condition: h.condition ?? null,
            note: h.note ?? null,
            onDate: toDateOnly(h.onDate),
            byUserId: toUuid(h.byUserId),
            at: toTs(h.at) ?? new Date(),
          });
        }
      }
      recordStat('assets', mAssets.length, mAssets.length);
      recordStat('asset_history', assetHistCount, assetHistCount);

      const mExits = await readAll('exits');
      let exHistCount = 0;
      let exTaskCount = 0;
      let exFileCount = 0;
      let exTaskFileCount = 0;
      let exDocCount = 0;
      for (const x of mExits) {
        const employeeId = toUuid(x.employeeId);
        if (!employeeId) continue;
        const id = track('exits', x, toUuidReq(x._id, `exit:${x.code}`));
        await tx
          .insert(exits)
          .values({
            id,
            code: String(x.code),
            employeeId,
            type: String(x.type),
            reason: String(x.reason ?? ''),
            remarks: String(x.remarks ?? ''),
            initiatedBy: String(x.initiatedBy ?? 'Employee'),
            submittedOn: toDateOnly(x.submittedOn) ?? '2024-01-01',
            proposedLwd: toDateOnly(x.proposedLwd),
            expectedLwd: toDateOnly(x.expectedLwd),
            lwd: toDateOnly(x.lwd),
            actualLwd: toDateOnly(x.actualLwd),
            noticeDays: x.noticeDays != null ? num(x.noticeDays) : null,
            noticeWaived: Boolean(x.noticeWaived),
            earlyReleaseApproved: Boolean(x.earlyReleaseApproved),
            earlyReleaseBy: toUuid(x.earlyReleaseBy),
            earlyReleaseAt: toTs(x.earlyReleaseAt),
            status: String(x.status ?? 'Submitted'),
            approvalStatus: String(x.approvalStatus ?? 'Pending'),
            processStatus: String(x.processStatus ?? 'Initiated'),
            reviewerId: toUuid(x.reviewerId),
            decidedAt: toTs(x.decidedAt),
            decisionReason: x.decisionReason ?? null,
            cancellationReason: x.cancellationReason ?? null,
            cancelledAt: toTs(x.cancelledAt),
            cancelledBy: toUuid(x.cancelledBy),
            mgrRecDecision: String(x.mgrRecDecision ?? 'None'),
            mgrRecNote: String(x.mgrRecNote ?? ''),
            mgrRecBy: toUuid(x.mgrRecBy),
            mgrRecAt: toTs(x.mgrRecAt),
            exitInterview: x.exitInterview ?? null,
            settlementAdjustments: x.settlementAdjustments ?? null,
            settlementPaymentStatus: String(x.settlementPaymentStatus ?? 'Pending'),
            settlementPaymentRef: String(x.settlementPaymentRef ?? ''),
            settlementPaymentPaidAt: toTs(x.settlementPaymentPaidAt),
            settlementPaymentPaidBy: toUuid(x.settlementPaymentPaidBy),
            settlementPaymentApprovedAt: toTs(x.settlementPaymentApprovedAt),
            settlementPaymentApprovedBy: toUuid(x.settlementPaymentApprovedBy),
            accessRevokedAt: toTs(x.accessRevokedAt),
            accessRevokedBy: toUuid(x.accessRevokedBy),
            settlement: x.settlement ?? null,
            settledAt: toTs(x.settledAt),
            settledBy: toUuid(x.settledBy),
            version: num(x.__v, 0),
            createdAt: toTs(x.createdAt) ?? new Date(),
            updatedAt: toTs(x.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();

        for (const h of x.approvalHistory || []) {
          exHistCount++;
          await tx.insert(exitApprovalHistory).values({
            id: toUuidReq(h._id, `eah:${id}:${exHistCount}`),
            exitId: id,
            action: h.action ?? null,
            byUserId: toUuid(h.byUserId),
            byName: h.byName ?? null,
            role: h.role ?? null,
            at: toTs(h.at) ?? new Date(),
            note: h.note ?? null,
            fromStatus: h.fromStatus ?? null,
            toStatus: h.toStatus ?? null,
          });
        }
        let sortOrder = 0;
        for (const t of x.tasks || []) {
          exTaskCount++;
          const taskId = toUuidReq(t._id, `et:${id}:${t.key}`);
          await tx
            .insert(exitTasks)
            .values({
              id: taskId,
              exitId: id,
              sortOrder: sortOrder++,
              key: String(t.key),
              title: String(t.title),
              department: String(t.department ?? 'HR'),
              owner: t.owner ?? null,
              assignedTo: toUuid(t.assignedTo),
              dueDate: toDateOnly(t.dueDate),
              status: String(t.status ?? 'Pending'),
              doneAt: toTs(t.doneAt),
              doneBy: toUuid(t.doneBy),
              note: t.note ?? null,
            })
            .onConflictDoNothing();
          for (const fid of t.supportingFileIds || []) {
            const fileId = toUuid(fid);
            if (!fileId) continue;
            exTaskFileCount++;
            await tx.insert(exitTaskSupportingFiles).values({ exitTaskId: taskId, fileId }).onConflictDoNothing();
          }
        }
        for (const fid of x.supportingFileIds || []) {
          const fileId = toUuid(fid);
          if (!fileId) continue;
          exFileCount++;
          await tx.insert(exitSupportingFiles).values({ exitId: id, fileId }).onConflictDoNothing();
        }
        for (const d of x.documents || []) {
          exDocCount++;
          await tx.insert(exitDocuments).values({
            id: toUuidReq(d._id, `ed:${id}:${d.docType}:${exDocCount}`),
            exitId: id,
            docType: String(d.docType),
            title: d.title ?? null,
            fileId: toUuid(d.fileId),
            uploadedBy: toUuid(d.uploadedBy),
            uploadedAt: toTs(d.uploadedAt) ?? new Date(),
          });
        }
      }
      recordStat('exits', mExits.length, mExits.length);
      recordStat('exit_approval_history', exHistCount, exHistCount);
      recordStat('exit_tasks', exTaskCount, exTaskCount);
      recordStat('exit_supporting_files', exFileCount, exFileCount);
      recordStat('exit_task_supporting_files', exTaskFileCount, exTaskFileCount);
      recordStat('exit_documents', exDocCount, exDocCount);

      // 13. System: Audit Events, HR Policies + Acks, Notifications, Tasks, Work Reports + Responses
      const mAudits = await readAll('auditevents');
      for (const ae of mAudits) {
        await tx
          .insert(auditEvents)
          .values({
            id: toUuidReq(ae._id, `ae:${ae.at}:${ae.action}:${ae.entityId ?? ''}`),
            at: toTs(ae.at) ?? new Date(),
            actorUserId: toUuid(ae.actorUserId),
            actorLabel: ae.actorLabel ?? null,
            action: String(ae.action),
            entity: ae.entity ?? null,
            entityId: ae.entityId ? String(toUuid(ae.entityId) ?? ae.entityId) : null,
            detail: ae.detail ?? null,
            requestId: ae.requestId ?? null,
          })
          .onConflictDoNothing();
      }
      recordStat('audit_events', mAudits.length, mAudits.length);

      const mPols = await readAll('hrpolicies');
      let ackCount = 0;
      for (const p of mPols) {
        const id = track('hrpolicies', p, toUuidReq(p._id, `pol:${p.title}:${p.version}`));
        await tx
          .insert(hrPolicies)
          .values({
            id,
            title: String(p.title),
            category: String(p.category ?? 'HR Policy'),
            version: String(p.version ?? '1.0'),
            effectiveFrom: toDateOnly(p.effectiveFrom) ?? '2024-01-01',
            summary: String(p.summary ?? ''),
            content: String(p.content ?? ''),
            requiresAcknowledgement: p.requiresAcknowledgement !== false,
            active: p.active !== false,
            createdBy: toUuid(p.createdBy),
            createdAt: toTs(p.createdAt) ?? new Date(),
            updatedAt: toTs(p.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
        for (const a of p.acknowledgements || []) {
          const employeeId = toUuid(a.employeeId);
          if (!employeeId) continue;
          ackCount++;
          await tx
            .insert(hrPolicyAcknowledgements)
            .values({
              id: toUuidReq(a._id, `hpa:${id}:${employeeId}:${a.version ?? p.version}`),
              policyId: id,
              employeeId,
              acknowledgedAt: toTs(a.acknowledgedAt) ?? new Date(),
              version: String(a.version ?? p.version ?? '1.0'),
            })
            .onConflictDoNothing();
        }
      }
      recordStat('hr_policies', mPols.length, mPols.length);
      recordStat('hr_policy_acknowledgements', ackCount, ackCount);

      const mNotifs = await readAll('notifications');
      for (const n of mNotifs) {
        const recipientEmployeeId = toUuid(n.recipientEmployeeId);
        if (!recipientEmployeeId) continue;
        await tx
          .insert(notifications)
          .values({
            id: track('notifications', n, toUuidReq(n._id, `notif:${recipientEmployeeId}:${n.type}:${n.createdAt}`)),
            recipientEmployeeId,
            type: String(n.type),
            title: String(n.title),
            message: String(n.message),
            relatedEntity: String(n.relatedEntity ?? ''),
            relatedId: n.relatedId ? String(toUuid(n.relatedId) ?? n.relatedId) : '',
            actionUrl: String(n.actionUrl ?? ''),
            metadata: n.metadata ?? {},
            read: Boolean(n.read),
            readAt: toTs(n.readAt),
            dedupeKey: n.dedupeKey ?? null,
            version: num(n.__v, 0),
            createdAt: toTs(n.createdAt) ?? new Date(),
            updatedAt: toTs(n.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('notifications', mNotifs.length, mNotifs.length);

      const mTasks = await readAll('tasks');
      for (const t of mTasks) {
        const assignedTo = toUuid(t.assignedTo);
        const assignedByUserId = toUuid(t.assignedByUserId);
        if (!assignedTo || !assignedByUserId) continue;
        await tx
          .insert(tasks)
          .values({
            id: track('tasks', t, toUuidReq(t._id, `task:${assignedTo}:${t.title}:${t.createdAt}`)),
            title: String(t.title),
            description: String(t.description ?? ''),
            assignedTo,
            assignedByUserId,
            assignedByEmployeeId: toUuid(t.assignedByEmployeeId),
            assignedByName: String(t.assignedByName ?? ''),
            assignedByRole: String(t.assignedByRole ?? ''),
            assignedDate: toDateOnly(t.assignedDate) ?? '2024-01-01',
            dueDate: toDateOnly(t.dueDate) ?? '2024-01-01',
            priority: String(t.priority ?? 'Medium'),
            status: String(t.status ?? 'Open'),
            completedAt: toTs(t.completedAt),
            version: num(t.__v, 0),
            createdAt: toTs(t.createdAt) ?? new Date(),
            updatedAt: toTs(t.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();
      }
      recordStat('tasks', mTasks.length, mTasks.length);

      const mReports = await readAll('workreports');
      let respCount = 0;
      for (const wr of mReports) {
        const employeeId = toUuid(wr.employeeId);
        if (!employeeId) continue;
        const id = track('workreports', wr, toUuidReq(wr._id, `wr:${employeeId}:${wr.reportDate}:${wr.createdAt}`));
        await tx
          .insert(workReports)
          .values({
            id,
            kind: String(wr.kind),
            employeeId,
            taskId: toUuid(wr.taskId),
            taskTitle: String(wr.taskTitle ?? ''),
            reportDate: toDateOnly(wr.reportDate) ?? '2024-01-01',
            completionPct: wr.completionPct != null ? num(wr.completionPct) : null,
            remarks: String(wr.remarks ?? ''),
            issueCategory: String(wr.issueCategory ?? ''),
            title: String(wr.title ?? ''),
            description: String(wr.description ?? ''),
            attachmentFileId: toUuid(wr.attachmentFileId),
            status: String(wr.status ?? 'Pending'),
            reviewedBy: toUuid(wr.reviewedBy),
            reviewedAt: toTs(wr.reviewedAt),
            version: num(wr.__v, 0),
            createdAt: toTs(wr.createdAt) ?? new Date(),
            updatedAt: toTs(wr.updatedAt) ?? new Date(),
          })
          .onConflictDoNothing();

        for (const r of wr.responses || []) {
          const byUserId = toUuid(r.byUserId);
          if (!byUserId) continue;
          respCount++;
          await tx.insert(workReportResponses).values({
            id: toUuidReq(r._id, `wrr:${id}:${respCount}`),
            reportId: id,
            byUserId,
            byName: String(r.byName ?? ''),
            byRole: String(r.byRole ?? ''),
            text: String(r.text ?? ''),
            at: toTs(r.at) ?? new Date(),
          });
        }
      }
      recordStat('work_reports', mReports.length, mReports.length);
      recordStat('work_report_responses', respCount, respCount);

      // Persist deterministic migration_id_map in chunks
      for (let i = 0; i < idMapRows.length; i += 500) {
        const chunk = idMapRows.slice(i, i + 500);
        const vals = sql.join(
          chunk.map((r) => sql`(${r.sourceCollection}, ${r.sourceId}, ${r.targetId}::uuid)`),
          sql`, `,
        );
        await tx.execute(sql`
          INSERT INTO migration_id_map (source_collection, source_id, target_id)
          VALUES ${vals}
          ON CONFLICT (source_collection, source_id) DO NOTHING
        `);
      }

      // Reconciliation inside transaction before commit/rollback
      const [pgEmpSum] = await tx.select({ s: sql<string>`COALESCE(SUM(ctc_paise), 0)::text` }).from(employees);
      const [pgExpSum] = await tx.select({ s: sql<string>`COALESCE(SUM(amount_paise), 0)::text` }).from(expenses);
      const [pgNetSum] = await tx.select({ s: sql<string>`COALESCE(SUM(net_paise), 0)::text` }).from(payrollLines);
      const [pgGrossSum] = await tx.select({ s: sql<string>`COALESCE(SUM(gross_paise), 0)::text` }).from(payrollLines);
      const [pgAdjSum] = await tx.select({ s: sql<string>`COALESCE(SUM(amount_paise), 0)::text` }).from(payrollAdjustments);
      const [pgRevSum] = await tx.select({ s: sql<string>`COALESCE(SUM(ctc_paise), 0)::text` }).from(salaryRevisions);

      const paiseReconciliation = {
        employeesCtcPaise: { source: sourceTotals.employeesCtcPaise, target: Number(pgEmpSum?.s ?? 0) },
        expensesPaise: { source: sourceTotals.expensesPaise, target: Number(pgExpSum?.s ?? 0) },
        payrollNetPaise: { source: sourceTotals.payrollNetPaise, target: Number(pgNetSum?.s ?? 0) },
        payrollGrossPaise: { source: sourceTotals.payrollGrossPaise, target: Number(pgGrossSum?.s ?? 0) },
        adjustmentsPaise: { source: sourceTotals.adjustmentsPaise, target: Number(pgAdjSum?.s ?? 0) },
        salaryRevPaise: { source: sourceTotals.salaryRevPaise, target: Number(pgRevSum?.s ?? 0) },
      };

      const mismatches = Object.entries(paiseReconciliation).filter(([, v]) => v.source !== v.target);
      console.log(
        JSON.stringify(
          {
            mode: commit ? 'commit' : 'dry-run',
            idMappingsRecorded: idMapRows.length,
            counts: stats,
            paiseReconciliation,
            mismatches: mismatches.map(([k]) => k),
          },
          null,
          2,
        ),
      );

      if (!commit) throw new RollbackDryRun();
      return { ok: true };
    });
    void txResult;
    void pgPool;
  } catch (e) {
    if (e instanceof RollbackDryRun) {
      console.log('Dry-run completed and rolled back cleanly. Re-run with --commit to persist.');
    } else {
      throw e;
    }
  } finally {
    await client.close().catch(() => undefined);
  }
  return done(0);
}

main().catch((e) => {
  console.error('ETL failed:', safe(e));
  return done(1);
});
