import fs from 'node:fs';
import mongoose from 'mongoose';
import '../src/models/index.js';
import { Asset, AttendanceCorrection, Attendance, BenefitEnrollment, BenefitPlan, Candidate, Case, Counter, Course, Employee, Enrollment, Expense, Goal, Holiday, Leave, Requisition, SalaryRevision, User, WorkforcePlan } from '../src/models/index.js';
import { isDateOnly } from '../src/utils/dates.js';
import { arg, connect, done, safe } from './_common.js';

/**
 * Migrates business data from the prototype's "Export backup" JSON
 * (dnasset-hrms-backup-YYYY-MM-DD.json) into MongoDB.
 *
 *   npm run migrate:prototype -- --file C:\path\backup.json            (dry run, prints a report)
 *   npm run migrate:prototype -- --file C:\path\backup.json --commit   (writes)
 *
 * Excluded on purpose: prototype users and passwords, browser sessions, Google
 * Sheets / Claude settings or keys, computed payroll runs and receipt file names
 * (no real files existed). Every migrated person must set a password through a
 * setup link issued by HR from Accounts. Refuses to write into a database that
 * already has employees.
 */
type Report = { counts: Record<string, number>; skipped: string[] };

const s = (v: unknown, max = 500) => (v == null ? '' : String(v).trim().slice(0, max));
const d = (v: unknown) => (isDateOnly(v) ? (v as string) : '');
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
  if (commit && (await Employee.exists({}))) throw new Error(`Refused: database "${env.mongoDb}" already has employees. Migrate into an empty database.`);
  const rep: Report = { counts: {}, skipped: [] };
  const bump = (k: string) => (rep.counts[k] = (rep.counts[k] || 0) + 1);
  const empMap = new Map<string, mongoose.Types.ObjectId>();
  const ops: (() => Promise<unknown>)[] = [];

  // Employees (IDs preserved; managers linked in a second pass)
  let maxSeq = 0;
  for (const e of S.employees) {
    const id = new mongoose.Types.ObjectId();
    const code = s(e.id, 20);
    if (!/^EMP\d+$/.test(code) || !e.name || !e.email || !d(e.doj)) { rep.skipped.push(`employee ${code || '?'}: missing id/name/email/joining date`); continue; }
    maxSeq = Math.max(maxSeq, +code.slice(3));
    empMap.set(code, id);
    const doc = { _id: id, code, name: s(e.name, 120), email: s(e.email, 254).toLowerCase(), phone: /^[6-9]\d{9}$/.test(e.phone || '') ? e.phone : '', gender: ['Female', 'Male', 'Non-binary', 'Prefer not to say'].includes(e.gender) ? e.gender : '', dob: d(e.dob), doj: e.doj, dept: s(e.dept, 80) || 'Administration', designation: s(e.designation, 120) || 'Employee', role: ['hr', 'manager', 'employee'].includes(e.role) ? e.role : 'employee', state: s(e.state, 60) || 'Karnataka', ctcPaise: paise(e.ctc), pan: /^[A-Z]{5}\d{4}[A-Z]$/.test(e.pan || '') ? e.pan : undefined, uan: /^\d{12}$/.test(e.uan || '') ? e.uan : undefined, esic: s(e.esic, 20) || undefined, bankAccount: /^\d{9,18}$/.test(e.bank || '') ? e.bank : undefined, ifsc: /^[A-Z]{4}0[A-Z0-9]{6}$/.test(e.ifsc || '') ? e.ifsc : undefined, address: s(e.address), status: ['Active', 'Notice', 'Exited'].includes(e.status) ? e.status : 'Active', lwd: d(e.lwd), _mgr: s(e.managerId, 20) };
    ops.push(async () => {
      const { _mgr, ...rest } = doc;
      await Employee.create({ ...rest, managerId: _mgr ? empMap.get(_mgr) ?? null : null });
      await User.create({ email: doc.email, role: doc.role, employeeId: id, displayName: doc.name, status: doc.status === 'Exited' ? 'disabled' : 'invited' });
    });
    bump('employees');
  }
  const E = (code: unknown) => empMap.get(s(code, 20));
  for (const a of S.attendance || []) { if (!E(a.empId) || !d(a.date)) continue; ops.push(() => Attendance.create({ employeeId: E(a.empId), date: a.date, inTime: s(a.in, 5), outTime: s(a.out, 5), mode: ['Office', 'WFH', 'Client site'].includes(a.mode) ? a.mode : 'Office', status: ['Present', 'Half-day', 'Absent'].includes(a.status) ? a.status : 'Present', source: 'hr' })); bump('attendance'); }
  for (const l of S.leaves || []) {
    if (!E(l.empId) || !d(l.from) || !d(l.to) || !['CL', 'SL', 'EL', 'LOP'].includes(l.type)) { rep.skipped.push(`leave ${l.id}`); continue; }
    const days = Number(l.days) || 1;
    ops.push(() => Leave.create({ employeeId: E(l.empId), type: l.type, from: l.from, to: l.to, days, split: [{ year: +l.from.slice(0, 4), days }], reason: s(l.reason) || 'Migrated', status: ['Pending', 'Approved', 'Rejected', 'Cancelled'].includes(l.status) ? l.status : 'Pending' }));
    bump('leaves');
  }
  for (const h of S.holidays || []) { const [date, name] = Array.isArray(h) ? h : [h.date, h.name]; if (!d(date)) continue; ops.push(() => Holiday.updateOne({ date }, { $setOnInsert: { date, name: s(name, 120) } }, { upsert: true })); bump('holidays'); }
  for (const x of S.expenses || []) {
    if (!E(x.empId) || !d(x.date) || !(Number(x.amount) > 0)) { rep.skipped.push(`expense ${x.id}`); continue; }
    const paid = x.status === 'Paid';
    ops.push(() => Expense.create({ employeeId: E(x.empId), category: s(x.category, 60), date: x.date, amountPaise: paise(x.amount), description: s(x.desc) || 'Migrated', warnings: ['Migrated from prototype: no receipt file was stored.'], status: ['Submitted', 'Approved', 'Rejected', 'Paid'].includes(x.status) ? x.status : 'Submitted', ...(paid ? { payment: { via: 'payroll', ref: `prototype ${s(x.paidIn, 10)}`, at: new Date() } } : {}) }));
    bump('expenses');
  }
  for (const r of S.regs || []) { if (!E(r.empId) || !d(r.date)) continue; ops.push(() => AttendanceCorrection.create({ employeeId: E(r.empId), date: r.date, inTime: s(r.in, 5), outTime: s(r.out, 5), mode: ['Office', 'WFH', 'Client site'].includes(r.mode) ? r.mode : 'Office', reason: s(r.reason) || 'Migrated', status: ['Pending', 'Approved', 'Rejected'].includes(r.status) ? r.status : 'Pending' })); bump('corrections'); }
  for (const a of S.assets || []) { ops.push(() => Asset.create({ code: s(a.id, 20), type: s(a.type, 60), model: s(a.model, 120), serial: s(a.serial, 80), purchaseDate: d(a.purchased), valuePaise: paise(a.value), status: ['In stock', 'Assigned', 'Under repair', 'Retired'].includes(a.status) ? a.status : 'In stock', assignedTo: a.assignedTo ? E(a.assignedTo) ?? null : null, assignedOn: d(a.since), history: [{ action: 'Migrated from prototype', on: d(a.since) || undefined }] })); bump('assets'); }
  const jobMap = new Map<string, mongoose.Types.ObjectId>();
  for (const j of S.jobs || []) { const id = new mongoose.Types.ObjectId(); jobMap.set(j.id, id); ops.push(() => Requisition.create({ _id: id, code: s(j.id, 20), title: s(j.title, 120), dept: s(j.dept, 80), location: s(j.loc, 120), band: s(j.band, 60), openings: Math.max(1, +j.openings || 1), filled: Math.max(0, +j.filled || 0), status: ['Open', 'On hold', 'Filled', 'Closed'].includes(j.status) ? j.status : 'Open' })); bump('requisitions'); }
  for (const c of S.candidates || []) { if (!jobMap.get(c.jobId)) continue; ops.push(() => Candidate.create({ requisitionId: jobMap.get(c.jobId), name: s(c.name, 120), email: s(c.email, 254).toLowerCase(), source: s(c.source, 60), stage: ['Applied', 'Screening', 'Interview', 'Offer', 'Hired', 'Rejected'].includes(c.stage) ? c.stage : 'Applied', rating: Math.min(5, Math.max(0, +c.rating || 0)), expectedCtcPaise: paise(c.expected) })); bump('candidates'); }
  const courseMap = new Map<string, mongoose.Types.ObjectId>();
  for (const c of S.courses || []) { const id = new mongoose.Types.ObjectId(); courseMap.set(c.id, id); ops.push(() => Course.create({ _id: id, title: s(c.title, 200), category: s(c.cat, 60), hours: +c.hours || 1, mode: ['E-learning', 'Instructor-led', 'Workshop', 'Blended'].includes(c.mode) ? c.mode : 'E-learning', mandatory: !!c.mandatory })); bump('courses'); }
  for (const en of S.enroll || []) { if (!E(en.empId) || !courseMap.get(en.courseId)) continue; ops.push(() => Enrollment.create({ employeeId: E(en.empId), courseId: courseMap.get(en.courseId), status: en.status === 'Completed' ? 'Completed' : 'Enrolled', completedOn: d(en.completed) })); bump('enrollments'); }
  for (const g of S.goals || []) { if (!E(g.empId)) continue; ops.push(() => Goal.create({ employeeId: E(g.empId), cycle: s(g.cycle, 40), title: s(g.title, 200), measure: s(g.measure), weight: Math.min(100, Math.max(1, +g.weight || 1)), selfRating: Math.min(5, +g.self || 0), selfNote: s(g.selfNote), mgrRating: Math.min(5, +g.mgr || 0), mgrNote: s(g.mgrNote) })); bump('goals'); }
  for (const k of S.cases || []) { if (!E(k.empId)) continue; ops.push(() => Case.create({ code: s(k.id, 20), requesterId: E(k.empId), type: ['HR query', 'Payroll query', 'IT', 'Facilities', 'Grievance', 'POSH complaint'].includes(k.type) ? k.type : 'HR query', subject: s(k.subject, 200), details: s(k.details, 5000) || '(migrated)', confidential: !!k.confidential, status: ['Open', 'In progress', 'Resolved', 'Closed'].includes(k.status) ? k.status : 'Open', notes: (k.notes || []).map((n: any) => ({ byName: s(n.by, 80), text: s(n.t, 5000), private: false })) })); bump('cases'); }
  for (const r of S.revisions || []) { if (!E(r.empId) || !d(r.eff)) continue; ops.push(() => SalaryRevision.create({ employeeId: E(r.empId), previousCtcPaise: paise(r.old), ctcPaise: paise(r.ctc), effectiveFrom: r.eff, reason: s(r.reason) || 'Migrated' })); bump('revisions'); }
  const benMap = new Map<string, mongoose.Types.ObjectId>();
  for (const b of S.benefits || []) { const id = new mongoose.Types.ObjectId(); benMap.set(b.id, id); ops.push(() => BenefitPlan.create({ _id: id, name: s(b.name, 100), description: s(b.desc), employerCostPaise: paise(b.cost), auto: !!b.auto })); bump('benefitPlans'); }
  for (const be of S.benEnroll || []) { if (!E(be.empId) || !benMap.get(be.benId)) continue; ops.push(() => BenefitEnrollment.create({ employeeId: E(be.empId), planId: benMap.get(be.benId), since: d(be.date) })); bump('benefitEnrollments'); }
  for (const p of S.plans || []) { ops.push(() => WorkforcePlan.create({ dept: s(p.dept, 80), headcount: +p.hc || 0, budgetPaise: paise(p.budget) })); bump('workforcePlans'); }
  rep.skipped.push('Not migrated by design: prototype users/passwords, sessions, Google Sheets and Claude settings, payroll runs (recalculate and lock in the app), receipt file names, onboarding/exit checklists (restart them in the app).');

  console.info(JSON.stringify({ database: env.mongoDb, mode: commit ? 'commit' : 'dry-run', ...rep }, null, 2));
  if (!commit) { console.info('Dry run only. Re-run with --commit to write.'); await done(0); }
  for (const n of mongoose.modelNames()) await mongoose.model(n).createIndexes();
  for (const op of ops) await op(); // ordered: employees first
  await Counter.updateOne({ _id: 'employee' }, { $max: { seq: maxSeq } }, { upsert: true });
  console.info('Migration committed. Next: in Accounts, issue setup links so each person sets a new password.');
  await done(0);
} catch (e) {
  console.error(`FAILED: ${safe(e)}`);
  await done(1);
}
