import mongoose from 'mongoose';
import '../src/models/index.js';
import { Asset, Attendance, BenefitPlan, Candidate, Course, Employee, Expense, Holiday, Leave, Requisition, Settings, StatutoryRuleSet, User, WorkforcePlan } from '../src/models/index.js';
import { createEmployeeRecords } from '../src/services/employees.js';
import { hashPassword } from '../src/services/auth.js';
import { withTxn } from '../src/services/txn.js';
import { nextCode } from '../src/services/sequence.js';
import { DEFAULT_RULES, DEFAULT_RULES_SOURCE } from '../src/services/statutory.js';
import { addDays, todayIST, weekday } from '../src/utils/dates.js';
import { connect, done, safe } from './_common.js';

/**
 * Fictional development data. Refuses unless:
 *   NODE_ENV is not production, ALLOW_DEV_SEED=true, and MONGODB_DB ends with _dev or _test.
 * Idempotent: does nothing if the marker employee already exists.
 * All accounts get DEV_SEED_PASSWORD (which you choose in .env); nothing is hard-coded.
 */
try {
  const env = await connect();
  if (env.isProd || !env.allowDevSeed || !/_(dev|test)$/.test(env.mongoDb)) {
    console.error('Refused: seeding needs NODE_ENV!=production, ALLOW_DEV_SEED=true and a database name ending in _dev or _test.');
    await done(2);
  }
  const pw = process.env.DEV_SEED_PASSWORD || '';
  if (pw.length < 10) {
    console.error('Set DEV_SEED_PASSWORD (10+ characters, letters and digits) in .env for the fictional accounts.');
    await done(2);
  }
  for (const n of mongoose.modelNames()) await mongoose.model(n).createIndexes();
  if (await Employee.exists({ email: 'priya.raman@example.in' })) {
    console.info('Dev data already present; nothing to do.');
    await done(0);
  }
  await Settings.updateOne({ _id: 'company' }, { $setOnInsert: { _id: 'company', address: 'Bengaluru, Karnataka (fictional dev data)' } }, { upsert: true });
  if (!(await StatutoryRuleSet.exists({}))) await StatutoryRuleSet.create({ effectiveFrom: '2025-04-01', rules: DEFAULT_RULES, source: DEFAULT_RULES_SOURCE, verified: false });
  const T = todayIST();
  const y = +T.slice(0, 4);
  await Holiday.bulkWrite([[`${y}-01-26`, 'Republic Day'], [`${y}-05-01`, 'May Day'], [`${y}-08-15`, 'Independence Day'], [`${y}-10-02`, 'Gandhi Jayanti'], [`${y}-12-25`, 'Christmas']].map(([date, name]) => ({ updateOne: { filter: { date }, update: { $setOnInsert: { date, name } }, upsert: true } })));
  await BenefitPlan.updateOne({ name: 'Group medical insurance' }, { $setOnInsert: { kind: 'Insurance', description: '₹5 lakh family floater (fictional)', employerCostPaise: 115000, auto: true } }, { upsert: true });
  await BenefitPlan.updateOne({ name: 'NPS corporate contribution' }, { $setOnInsert: { kind: 'Retirement', description: 'Optional employer NPS (fictional)', employerCostPaise: 0, auto: false } }, { upsert: true });
  await Course.updateOne({ title: 'POSH awareness' }, { $setOnInsert: { category: 'Compliance', mode: 'E-learning', hours: 2, mandatory: true } }, { upsert: true });
  await Course.updateOne({ title: 'Information security basics' }, { $setOnInsert: { category: 'Compliance', mode: 'E-learning', hours: 1.5, mandatory: true } }, { upsert: true });
  await Course.updateOne({ title: 'Advanced SQL for analysts' }, { $setOnInsert: { category: 'Technical', mode: 'Instructor-led', hours: 8, mandatory: false } }, { upsert: true });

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
  const ids: Record<string, string> = {};
  for (const p of people) {
    const { emp, user } = await withTxn((session) =>
      createEmployeeRecords(null, { name: p.name, email: p.email, dept: p.dept, designation: p.designation, role: p.role as any, ctcPaise: p.ctc * 100, doj: p.doj, dob: p.dob, state: p.state, gender: p.gender, managerId: 'mgr' in p ? ids[p.mgr] : null }, session),
    );
    ids[p.key] = String(emp._id);
    await User.updateOne({ _id: user._id }, { passwordHash: await hashPassword(pw), status: 'active', ...(p.role === 'hr' ? { permissions: ['cases'] } : {}) });
  }
  // Attendance for the last 30 days (weekdays), fictional.
  const att: any[] = [];
  for (const k of Object.keys(ids)) for (let d = addDays(T, -30); d < T; d = addDays(d, 1)) if (![0, 6].includes(weekday(d))) att.push({ employeeId: ids[k], date: d, inTime: '09:30', outTime: '18:15', minutes: 525, mode: 'Office', status: 'Present', source: 'hr' });
  await Attendance.insertMany(att, { ordered: false }).catch(() => undefined);
  await Leave.create({ employeeId: ids.R4, type: 'SL', from: addDays(T, 5), to: addDays(T, 5), days: 1, split: [{ year: +addDays(T, 5).slice(0, 4), days: 1 }], reason: 'Dental appointment', status: 'Pending' });
  await Expense.create({ employeeId: ids.K3, category: 'Internet', date: addDays(T, -10), amountPaise: 100000, description: 'Home broadband (fictional)', warnings: ['No receipt attached.'], status: 'Submitted' });
  await WorkforcePlan.bulkWrite(([['Engineering', 6, 1200000000], ['Sales', 4, 600000000], ['Human Resources', 2, 360000000], ['Finance', 2, 180000000]] as [string, number, number][]).map(([dept, hc, b]) => ({ updateOne: { filter: { dept }, update: { $set: { headcount: hc, budgetPaise: b } }, upsert: true } })));
  const r = await Requisition.create({ code: await nextCode('requisition', 'JOB-', 3), title: 'Senior Backend Engineer', dept: 'Engineering', location: 'Bengaluru (hybrid)', band: '₹22–30 L', openings: 2, hiringManagerId: ids.A2 });
  await Candidate.create([{ requisitionId: r._id, name: 'Divya Menon', email: 'divya.menon@example.in', stage: 'Interview', rating: 4, expectedCtcPaise: 260000000, source: 'Referral' }, { requisitionId: r._id, name: 'Karthik Reddy', email: 'karthik.reddy@example.in', stage: 'Screening', rating: 3, expectedCtcPaise: 230000000, source: 'Naukri' }]);
  await Asset.create({ code: await nextCode('asset', 'AST-', 4), type: 'Laptop', model: 'Dell Latitude 5440', serial: 'DEV-DL5440-0001', purchaseDate: '2024-06-01', valuePaise: 7800000, status: 'Assigned', assignedTo: ids.R4, assignedOn: '2024-06-01', history: [{ action: 'Assigned', employeeId: ids.R4, on: '2024-06-01' }] });
  await Asset.create({ code: await nextCode('asset', 'AST-', 4), type: 'Monitor', model: 'LG 27" 4K', serial: 'DEV-LG27-0002', purchaseDate: '2024-05-01', valuePaise: 2400000 });
  console.info(`Seeded fictional dev data into "${env.mongoDb}". Sign in as priya.raman@example.in (HR), arjun.mehta@example.in (manager) or kavya.nair@example.in (employee) with DEV_SEED_PASSWORD.`);
  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  await done(1);
}
