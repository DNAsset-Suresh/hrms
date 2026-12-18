import { eq } from 'drizzle-orm';
import { getDb } from '../src/config/db.js';
import {
  assetHistory,
  assets,
  attendances,
  benefitPlans,
  candidates,
  courses,
  employees,
  expenses,
  holidays,
  leaves,
  leaveYearSplits,
  requisitions,
  settings,
  statutoryRuleSets,
  users,
  workforcePlans,
} from '../src/db/schema/index.js';
import { hashPassword } from '../src/services/auth.js';
import { createEmployeeRecords } from '../src/services/employees.js';
import { nextCode } from '../src/services/sequence.js';
import { DEFAULT_RULES, DEFAULT_RULES_SOURCE } from '../src/services/statutory.js';
import { withTxn } from '../src/services/txn.js';
import { addDays, todayIST, weekday } from '../src/utils/dates.js';
import { connect, dbNameOf, done, safe } from './_common.js';

/**
 * Fictional development data. Refuses unless:
 *   NODE_ENV is not production, ALLOW_DEV_SEED=true, and database name ends with _dev or _test.
 * Idempotent: does nothing if the marker employee already exists.
 * All accounts get DEV_SEED_PASSWORD (which you choose in .env); nothing is hard-coded.
 */
try {
  const env = await connect();
  const db = getDb();
  const dbName = dbNameOf(env.databaseUrl);
  if (env.isProd || !env.allowDevSeed || !/_(dev|test)$/.test(dbName)) {
    console.error('Refused: seeding needs NODE_ENV!=production, ALLOW_DEV_SEED=true and a database name ending in _dev or _test.');
    await done(2);
  }
  const pw = process.env.DEV_SEED_PASSWORD || '';
  if (pw.length < 10) {
    console.error('Set DEV_SEED_PASSWORD (10+ characters, letters and digits) in .env for the fictional accounts.');
    await done(2);
  }

  const [existing] = await db.select({ id: employees.id }).from(employees).where(eq(employees.email, 'priya.raman@example.in')).limit(1);
  if (existing) {
    console.info('Dev data already present; nothing to do.');
    await done(0);
  }

  await db
    .insert(settings)
    .values({ id: 'company', address: 'Bengaluru, Karnataka (fictional dev data)' })
    .onConflictDoNothing();
  const [anyRule] = await db.select({ id: statutoryRuleSets.id }).from(statutoryRuleSets).limit(1);
  if (!anyRule) {
    await db
      .insert(statutoryRuleSets)
      .values({ effectiveFrom: '2025-04-01', rules: DEFAULT_RULES, source: DEFAULT_RULES_SOURCE, verified: false })
      .onConflictDoNothing();
  }

  const T = todayIST();
  const y = +T.slice(0, 4);
  await db
    .insert(holidays)
    .values([
      { date: `${y}-01-26`, name: 'Republic Day' },
      { date: `${y}-05-01`, name: 'May Day' },
      { date: `${y}-08-15`, name: 'Independence Day' },
      { date: `${y}-10-02`, name: 'Gandhi Jayanti' },
      { date: `${y}-12-25`, name: 'Christmas' },
    ])
    .onConflictDoNothing();

  await db
    .insert(benefitPlans)
    .values([
      { name: 'Group medical insurance', kind: 'Insurance', description: '₹5 lakh family floater (fictional)', employerCostPaise: 115000, auto: true },
      { name: 'NPS corporate contribution', kind: 'Retirement', description: 'Optional employer NPS (fictional)', employerCostPaise: 0, auto: false },
    ])
    .onConflictDoNothing();

  await db
    .insert(courses)
    .values([
      { title: 'POSH awareness', category: 'Compliance', mode: 'E-learning', hours: 2, mandatory: true },
      { title: 'Information security basics', category: 'Compliance', mode: 'E-learning', hours: 1.5, mandatory: true },
      { title: 'Advanced SQL for analysts', category: 'Technical', mode: 'Instructor-led', hours: 8, mandatory: false },
    ])
    .onConflictDoNothing();

  const people = [
    { key: 'P1', name: 'Priya Raman', email: 'priya.raman@example.in', dept: 'Human Resources', designation: 'HR Manager', role: 'hr', ctc: 1800000, doj: '2021-04-05', dob: '1988-03-14', state: 'Karnataka', gender: 'Female' },
    { key: 'A2', name: 'Arjun Mehta', email: 'arjun.mehta@example.in', dept: 'Engineering', designation: 'Engineering Manager', role: 'manager', ctc: 3200000, doj: '2020-07-01', dob: '1986-11-02', state: 'Karnataka', gender: 'Male' },
    { key: 'K3', name: 'Kavya Nair', email: 'kavya.nair@example.in', dept: 'Engineering', designation: 'Senior Software Engineer', role: 'employee', ctc: 2200000, doj: '2022-01-10', dob: '1993-06-21', state: 'Karnataka', gender: 'Female', mgr: 'A2' },
    { key: 'R4', name: 'Rahul Verma', email: 'rahul.verma@example.in', dept: 'Engineering', designation: 'Software Engineer', role: 'employee', ctc: 1200000, doj: '2023-06-12', dob: '1997-09-30', state: 'Karnataka', gender: 'Male', mgr: 'A2' },
    { key: 'S5', name: 'Sneha Iyer', email: 'sneha.iyer@example.in', dept: 'Engineering', designation: 'QA Engineer', role: 'employee', ctc: 240000, doj: '2023-03-01', dob: '1996-12-12', state: 'Tamil Nadu', gender: 'Female', mgr: 'A2' },
    { key: 'F6', name: 'Farhan Sheikh', email: 'farhan.sheikh@example.in', dept: 'Sales', designation: 'Regional Sales Manager', role: 'manager', ctc: 2400000, doj: '2021-09-15', dob: '1990-02-18', state: 'Maharashtra', gender: 'Male' },
    { key: 'M7', name: 'Meera Joshi', email: 'meera.joshi@example.in', dept: 'Sales', designation: 'Account Executive', role: 'employee', ctc: 900000, doj: '2022-08-01', dob: '1995-05-05', state: 'Maharashtra', gender: 'Female', mgr: 'F6' },
    { key: 'G8', name: 'Gaurav Das', email: 'gaurav.das@example.in', dept: 'Finance', designation: 'Accountant', role: 'employee', ctc: 600000, doj: '2024-02-01', dob: '1998-08-08', state: 'West Bengal', gender: 'Male', mgr: 'P1' },
  ] as const;

  const pwHash = await hashPassword(pw);
  const ids: Record<string, string> = {};
  for (const p of people) {
    const { emp, user } = await withTxn((tx) =>
      createEmployeeRecords(
        null,
        {
          name: p.name,
          email: p.email,
          dept: p.dept,
          designation: p.designation,
          role: p.role as any,
          ctcPaise: p.ctc * 100,
          doj: p.doj,
          dob: p.dob,
          state: p.state,
          gender: p.gender,
          managerId: 'mgr' in p ? ids[p.mgr] : null,
        },
        tx,
      ),
    );
    ids[p.key] = emp.id;
    await db
      .update(users)
      .set({ passwordHash: pwHash, status: 'active', ...(p.role === 'hr' ? { permissions: ['cases'] } : {}), updatedAt: new Date() })
      .where(eq(users.id, user.id));
  }

  const att: (typeof attendances.$inferInsert)[] = [];
  for (const k of Object.keys(ids)) {
    for (let d = addDays(T, -30); d < T; d = addDays(d, 1)) {
      if (![0, 6].includes(weekday(d))) {
        att.push({ employeeId: ids[k], date: d, inTime: '09:30', outTime: '18:15', minutes: 525, mode: 'Office', status: 'Present', source: 'hr' });
      }
    }
  }
  if (att.length) await db.insert(attendances).values(att).onConflictDoNothing();

  const leaveDate = addDays(T, 5);
  const [lv] = await db
    .insert(leaves)
    .values({ employeeId: ids.R4, type: 'SL', from: leaveDate, to: leaveDate, days: 1, reason: 'Dental appointment', status: 'Pending' })
    .returning();
  await db.insert(leaveYearSplits).values({ leaveId: lv.id, year: +leaveDate.slice(0, 4), days: 1 });

  await db.insert(expenses).values({
    employeeId: ids.K3,
    category: 'Internet',
    date: addDays(T, -10),
    amountPaise: 100000,
    description: 'Home broadband (fictional)',
    warnings: ['No receipt attached.'],
    status: 'Submitted',
  });

  for (const [dept, headcount, budgetPaise] of [
    ['Engineering', 6, 1200000000],
    ['Sales', 4, 600000000],
    ['Human Resources', 2, 360000000],
    ['Finance', 2, 180000000],
  ] as [string, number, number][]) {
    await db
      .insert(workforcePlans)
      .values({ dept, headcount, budgetPaise })
      .onConflictDoUpdate({ target: workforcePlans.dept, set: { headcount, budgetPaise, updatedAt: new Date() } });
  }

  const [r] = await db
    .insert(requisitions)
    .values({
      code: await nextCode('requisition', 'JOB-', 3),
      title: 'Senior Backend Engineer',
      dept: 'Engineering',
      location: 'Bengaluru (hybrid)',
      band: '₹22–30 L',
      openings: 2,
      hiringManagerId: ids.A2,
    })
    .returning();

  await db.insert(candidates).values([
    { requisitionId: r.id, name: 'Divya Menon', email: 'divya.menon@example.in', stage: 'Interview', rating: 4, expectedCtcPaise: 260000000, source: 'Referral' },
    { requisitionId: r.id, name: 'Karthik Reddy', email: 'karthik.reddy@example.in', stage: 'Screening', rating: 3, expectedCtcPaise: 230000000, source: 'Naukri' },
  ]);

  const [ast1] = await db
    .insert(assets)
    .values({
      code: await nextCode('asset', 'AST-', 4),
      type: 'Laptop',
      model: 'Dell Latitude 5440',
      serial: 'DEV-DL5440-0001',
      purchaseDate: '2024-06-01',
      valuePaise: 7800000,
      status: 'Assigned',
      assignedTo: ids.R4,
      assignedOn: '2024-06-01',
    })
    .returning();
  await db.insert(assetHistory).values({ assetId: ast1.id, action: 'Assigned', employeeId: ids.R4, onDate: '2024-06-01' });

  await db.insert(assets).values({
    code: await nextCode('asset', 'AST-', 4),
    type: 'Monitor',
    model: 'LG 27" 4K',
    serial: 'DEV-LG27-0002',
    purchaseDate: '2024-05-01',
    valuePaise: 2400000,
  });

  console.info(`Seeded fictional dev data into "${dbName}". Sign in as priya.raman@example.in (HR), arjun.mehta@example.in (manager) or kavya.nair@example.in (employee) with DEV_SEED_PASSWORD.`);
  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  await done(1);
}
