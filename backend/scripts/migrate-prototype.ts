import fs from 'node:fs';
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import { getDb } from '../src/config/db.js';
import {
  assetHistory,
  assets,
  attendanceCorrections,
  attendances,
  benefitEnrollments,
  benefitPlans,
  candidates,
  caseNotes,
  cases,
  counters,
  courses,
  employees,
  enrollments,
  expenses,
  goals,
  holidays,
  leaves,
  leaveYearSplits,
  requisitions,
  salaryRevisions,
  users,
  workforcePlans,
} from '../src/db/schema/index.js';
import { isDateOnly } from '../src/utils/dates.js';
import { arg, connect, dbNameOf, done, safe } from './_common.js';

/**
 * Migrates business data from the prototype's "Export backup" JSON
 * (dnasset-hrms-backup-YYYY-MM-DD.json) into PostgreSQL.
 *
 *   npm run migrate:prototype -- --file C:\path\backup.json            (dry run, prints a report)
 *   npm run migrate:prototype -- --file C:\path\backup.json --commit   (writes)
 */
type Report = { counts: Record<string, number>; skipped: string[] };

const s = (v: unknown, max = 500) => (v == null ? '' : String(v).trim().slice(0, max));
const d = (v: unknown) => (isDateOnly(v) ? (v as string) : null);
const paise = (rupees: unknown) => (Number.isFinite(Number(rupees)) && Number(rupees) >= 0 ? Math.round(Number(rupees) * 100) : 0);

try {
  const file = arg('file');
  const commit = arg('commit') === 'true';
  if (!file || !fs.existsSync(file)) {
    console.error('Usage: npm run migrate:prototype -- --file <backup.json> [--commit]');
    await done(2);
  }
  const S = JSON.parse(fs.readFileSync(file!, 'utf8'));
  if (!Array.isArray(S?.employees)) throw new Error('This does not look like a DNAsset HRMS prototype backup (no employees array).');
  const env = await connect();
  const db = getDb();
  const dbName = dbNameOf(env.databaseUrl);
  const [anyEmp] = await db.select({ id: employees.id }).from(employees).limit(1);
  if (commit && anyEmp) throw new Error(`Refused: database "${dbName}" already has employees. Migrate into an empty database.`);

  const rep: Report = { counts: {}, skipped: [] };
  const bump = (k: string) => (rep.counts[k] = (rep.counts[k] || 0) + 1);
  const empMap = new Map<string, string>();
  const ops: ((tx: any) => Promise<unknown>)[] = [];

  let maxSeq = 0;
  for (const e of S.employees) {
    const id = crypto.randomUUID();
    const code = s(e.id, 20);
    if (!/^EMP\d+$/.test(code) || !e.name || !e.email || !d(e.doj)) {
      rep.skipped.push(`employee ${code || '?'}: missing id/name/email/joining date`);
      continue;
    }
    maxSeq = Math.max(maxSeq, +code.slice(3));
    empMap.set(code, id);
    const mgrCode = s(e.managerId, 20);
    const empRow: typeof employees.$inferInsert = {
      id,
      code,
      name: s(e.name, 120),
      email: s(e.email, 254).toLowerCase(),
      phone: /^[6-9]\d{9}$/.test(e.phone || '') ? e.phone : '',
      gender: ['Female', 'Male', 'Non-binary', 'Prefer not to say'].includes(e.gender) ? e.gender : '',
      dob: d(e.dob),
      doj: e.doj,
      dept: s(e.dept, 80) || 'Administration',
      designation: s(e.designation, 120) || 'Employee',
      role: ['hr', 'manager', 'employee'].includes(e.role) ? e.role : 'employee',
      state: s(e.state, 60) || 'Karnataka',
      ctcPaise: paise(e.ctc),
      pan: /^[A-Z]{5}\d{4}[A-Z]$/.test(e.pan || '') ? e.pan : null,
      uan: /^\d{12}$/.test(e.uan || '') ? e.uan : null,
      esic: s(e.esic, 20) || null,
      bankAccount: /^\d{9,18}$/.test(e.bank || '') ? e.bank : null,
      ifsc: /^[A-Z]{4}0[A-Z0-9]{6}$/.test(e.ifsc || '') ? e.ifsc : null,
      address: s(e.address),
      status: ['Active', 'Notice', 'Exited'].includes(e.status) ? e.status : 'Active',
      lwd: d(e.lwd),
    };
    ops.push(async (tx) => {
      await tx.insert(employees).values({ ...empRow, managerId: mgrCode ? empMap.get(mgrCode) ?? null : null });
      await tx.insert(users).values({
        email: empRow.email,
        role: empRow.role!,
        employeeId: id,
        displayName: empRow.name,
        status: empRow.status === 'Exited' ? 'disabled' : 'invited',
      });
    });
    bump('employees');
  }

  const E = (code: unknown) => empMap.get(s(code, 20));
  for (const a of S.attendance || []) {
    if (!E(a.empId) || !d(a.date)) continue;
    ops.push((tx) =>
      tx.insert(attendances).values({
        employeeId: E(a.empId)!,
        date: a.date,
        inTime: s(a.in, 5),
        outTime: s(a.out, 5),
        mode: ['Office', 'WFH', 'Client site'].includes(a.mode) ? a.mode : 'Office',
        status: ['Present', 'Half-day', 'Absent'].includes(a.status) ? a.status : 'Present',
        source: 'hr',
      }),
    );
    bump('attendance');
  }
  for (const l of S.leaves || []) {
    if (!E(l.empId) || !d(l.from) || !d(l.to) || !['CL', 'SL', 'EL', 'LOP'].includes(l.type)) {
      rep.skipped.push(`leave ${l.id}`);
      continue;
    }
    const days = Number(l.days) || 1;
    ops.push(async (tx) => {
      const [lv] = await tx
        .insert(leaves)
        .values({
          employeeId: E(l.empId)!,
          type: l.type,
          from: l.from,
          to: l.to,
          days,
          reason: s(l.reason) || 'Migrated',
          status: ['Pending', 'Approved', 'Rejected', 'Cancelled'].includes(l.status) ? l.status : 'Pending',
        })
        .returning({ id: leaves.id });
      await tx.insert(leaveYearSplits).values({ leaveId: lv.id, year: +l.from.slice(0, 4), days });
    });
    bump('leaves');
  }
  for (const h of S.holidays || []) {
    const [date, name] = Array.isArray(h) ? h : [h.date, h.name];
    if (!d(date)) continue;
    ops.push((tx) => tx.insert(holidays).values({ date, name: s(name, 120) }).onConflictDoNothing());
    bump('holidays');
  }
  for (const x of S.expenses || []) {
    if (!E(x.empId) || !d(x.date) || !(Number(x.amount) > 0)) {
      rep.skipped.push(`expense ${x.id}`);
      continue;
    }
    const paid = x.status === 'Paid';
    ops.push((tx) =>
      tx.insert(expenses).values({
        employeeId: E(x.empId)!,
        category: s(x.category, 60),
        date: x.date,
        amountPaise: paise(x.amount),
        description: s(x.desc) || 'Migrated',
        warnings: ['Migrated from prototype: no receipt file was stored.'],
        status: ['Submitted', 'Approved', 'Rejected', 'Paid'].includes(x.status) ? x.status : 'Submitted',
        ...(paid ? { paymentVia: 'payroll', paymentRef: `prototype ${s(x.paidIn, 10)}`, paymentAt: new Date() } : {}),
      }),
    );
    bump('expenses');
  }
  for (const r of S.regs || []) {
    if (!E(r.empId) || !d(r.date)) continue;
    ops.push((tx) =>
      tx.insert(attendanceCorrections).values({
        employeeId: E(r.empId)!,
        date: r.date,
        inTime: s(r.in, 5),
        outTime: s(r.out, 5),
        mode: ['Office', 'WFH', 'Client site'].includes(r.mode) ? r.mode : 'Office',
        reason: s(r.reason) || 'Migrated',
        status: ['Pending', 'Approved', 'Rejected'].includes(r.status) ? r.status : 'Pending',
      }),
    );
    bump('corrections');
  }
  for (const a of S.assets || []) {
    ops.push(async (tx) => {
      const [created] = await tx
        .insert(assets)
        .values({
          code: s(a.id, 20),
          type: s(a.type, 60),
          model: s(a.model, 120),
          serial: s(a.serial, 80),
          purchaseDate: d(a.purchased),
          valuePaise: paise(a.value),
          status: ['In stock', 'Assigned', 'Under repair', 'Retired'].includes(a.status) ? a.status : 'In stock',
          assignedTo: a.assignedTo ? E(a.assignedTo) ?? null : null,
          assignedOn: d(a.since),
        })
        .returning({ id: assets.id });
      await tx.insert(assetHistory).values({ assetId: created.id, action: 'Migrated from prototype', onDate: d(a.since) });
    });
    bump('assets');
  }
  const jobMap = new Map<string, string>();
  for (const j of S.jobs || []) {
    const id = crypto.randomUUID();
    jobMap.set(j.id, id);
    ops.push((tx) =>
      tx.insert(requisitions).values({
        id,
        code: s(j.id, 20),
        title: s(j.title, 120),
        dept: s(j.dept, 80),
        location: s(j.loc, 120),
        band: s(j.band, 60),
        openings: Math.max(1, +j.openings || 1),
        filled: Math.max(0, +j.filled || 0),
        status: ['Open', 'On hold', 'Filled', 'Closed'].includes(j.status) ? j.status : 'Open',
      }),
    );
    bump('requisitions');
  }
  for (const c of S.candidates || []) {
    if (!jobMap.get(c.jobId)) continue;
    ops.push((tx) =>
      tx.insert(candidates).values({
        requisitionId: jobMap.get(c.jobId)!,
        name: s(c.name, 120),
        email: s(c.email, 254).toLowerCase(),
        source: s(c.source, 60),
        stage: ['Applied', 'Screening', 'Interview', 'Offer', 'Hired', 'Rejected'].includes(c.stage) ? c.stage : 'Applied',
        rating: Math.min(5, Math.max(0, +c.rating || 0)),
        expectedCtcPaise: paise(c.expected),
      }),
    );
    bump('candidates');
  }
  const courseMap = new Map<string, string>();
  for (const c of S.courses || []) {
    const id = crypto.randomUUID();
    courseMap.set(c.id, id);
    ops.push((tx) =>
      tx.insert(courses).values({
        id,
        title: s(c.title, 200),
        category: s(c.cat, 60),
        hours: +c.hours || 1,
        mode: ['E-learning', 'Instructor-led', 'Workshop', 'Blended'].includes(c.mode) ? c.mode : 'E-learning',
        mandatory: !!c.mandatory,
      }),
    );
    bump('courses');
  }
  for (const en of S.enroll || []) {
    if (!E(en.empId) || !courseMap.get(en.courseId)) continue;
    ops.push((tx) =>
      tx.insert(enrollments).values({
        employeeId: E(en.empId)!,
        courseId: courseMap.get(en.courseId)!,
        status: en.status === 'Completed' ? 'Completed' : 'Enrolled',
        completedOn: d(en.completed),
      }),
    );
    bump('enrollments');
  }
  for (const g of S.goals || []) {
    if (!E(g.empId)) continue;
    ops.push((tx) =>
      tx.insert(goals).values({
        employeeId: E(g.empId)!,
        cycle: s(g.cycle, 40),
        title: s(g.title, 200),
        measure: s(g.measure),
        weight: Math.min(100, Math.max(1, +g.weight || 1)),
        selfRating: Math.min(5, +g.self || 0),
        selfNote: s(g.selfNote),
        mgrRating: Math.min(5, +g.mgr || 0),
        mgrNote: s(g.mgrNote),
      }),
    );
    bump('goals');
  }
  for (const k of S.cases || []) {
    if (!E(k.empId)) continue;
    ops.push(async (tx) => {
      const [created] = await tx
        .insert(cases)
        .values({
          code: s(k.id, 20),
          requesterId: E(k.empId)!,
          type: ['HR query', 'Payroll query', 'IT', 'Facilities', 'Grievance', 'POSH complaint'].includes(k.type) ? k.type : 'HR query',
          subject: s(k.subject, 200),
          details: s(k.details, 5000) || '(migrated)',
          confidential: !!k.confidential,
          status: ['Open', 'In progress', 'Resolved', 'Closed'].includes(k.status) ? k.status : 'Open',
        })
        .returning({ id: cases.id });
      if ((k.notes || []).length) {
        await tx.insert(caseNotes).values(
          (k.notes || []).map((n: any) => ({
            caseId: created.id,
            byName: s(n.by, 80),
            text: s(n.t, 5000),
            private: false,
          })),
        );
      }
    });
    bump('cases');
  }
  for (const r of S.revisions || []) {
    if (!E(r.empId) || !d(r.eff)) continue;
    ops.push((tx) =>
      tx.insert(salaryRevisions).values({
        employeeId: E(r.empId)!,
        previousCtcPaise: paise(r.old),
        ctcPaise: paise(r.ctc),
        effectiveFrom: r.eff,
        reason: s(r.reason) || 'Migrated',
      }),
    );
    bump('revisions');
  }
  const benMap = new Map<string, string>();
  for (const b of S.benefits || []) {
    const id = crypto.randomUUID();
    benMap.set(b.id, id);
    ops.push((tx) =>
      tx.insert(benefitPlans).values({
        id,
        name: s(b.name, 100),
        description: s(b.desc),
        employerCostPaise: paise(b.cost),
        auto: !!b.auto,
      }),
    );
    bump('benefitPlans');
  }
  for (const be of S.benEnroll || []) {
    if (!E(be.empId) || !benMap.get(be.benId)) continue;
    ops.push((tx) =>
      tx.insert(benefitEnrollments).values({
        employeeId: E(be.empId)!,
        planId: benMap.get(be.benId)!,
        since: d(be.date),
      }),
    );
    bump('benefitEnrollments');
  }
  for (const p of S.plans || []) {
    ops.push((tx) => tx.insert(workforcePlans).values({ dept: s(p.dept, 80), headcount: +p.hc || 0, budgetPaise: paise(p.budget) }));
    bump('workforcePlans');
  }
  rep.skipped.push(
    'Not migrated by design: prototype users/passwords, sessions, Google Sheets and Claude settings, payroll runs (recalculate and lock in the app), receipt file names, onboarding/exit checklists (restart them in the app).',
  );

  console.info(JSON.stringify({ database: dbName, mode: commit ? 'commit' : 'dry-run', ...rep }, null, 2));
  if (!commit) {
    console.info('Dry run only. Re-run with --commit to write.');
    await done(0);
  }

  await db.transaction(async (tx) => {
    for (const op of ops) await op(tx);
    await tx
      .insert(counters)
      .values({ key: 'employee', seq: maxSeq })
      .onConflictDoUpdate({
        target: counters.key,
        set: { seq: sql`GREATEST(${counters.seq}, ${maxSeq})` },
      });
  });
  console.info('Migration committed. Next: in Accounts, issue setup links so each person sets a new password.');
  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  await done(1);
}
