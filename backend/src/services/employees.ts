import type { Request } from 'express';
import type { ClientSession, Types } from 'mongoose';
import {
  Appraisal,
  Asset,
  Attendance,
  AttendanceCorrection,
  BenefitEnrollment,
  BenefitPlan,
  Candidate,
  Case,
  Course,
  Employee,
  EmployeeDocument,
  Enrollment,
  Exit,
  Expense,
  Goal,
  Leave,
  Onboarding,
  PayrollAdjustment,
  PayrollLine,
  Requisition,
  SalaryRevision,
  Session,
  StoredFile,
  User,
  WorkLocation,
} from '../models/index.js';
import { nextCode } from './sequence.js';
import { getSettings } from './settings.js';
import { audit } from './audit.js';
import { createInvite } from './auth.js';
import { badRequest, conflict, notFound, unprocessable } from '../utils/errors.js';
import { addDays, ageOn, todayIST } from '../utils/dates.js';

export const ONBOARDING_TASKS: [string, 'HR' | 'Employee' | 'Manager' | 'IT', number][] = [
  ['Offer letter signed and returned', 'HR', -3],
  ['PAN and Aadhaar copies submitted', 'Employee', 0],
  ['Bank account details updated', 'Employee', 3],
  ['UAN linked and PF nomination (Form 2) filed', 'Employee', 7],
  ['Laptop and ID card issued', 'IT', 0],
  ['Email and system access created', 'IT', 0],
  ['Buddy assigned and team introduction', 'Manager', 1],
  ['Induction session attended', 'HR', 3],
  ['Code of conduct and POSH policy acknowledged', 'Employee', 7],
  ['30-day check-in completed', 'Manager', 30],
];

export type NewEmployee = {
  name: string;
  email: string;
  phone?: string;
  gender?: string;
  dob?: string;
  doj: string;
  dept: string;
  designation: string;
  managerId?: string | null;
  role: 'hr' | 'manager' | 'employee';
  state: string;
  workLocationId?: string | null;
  ctcPaise: number;
  pan?: string;
  uan?: string;
  esic?: string;
  bankAccount?: string;
  ifsc?: string;
  address?: string;
  probationMonths?: number;
  probationEndDate?: string;
  confirmationDate?: string;
  status?: 'Active' | 'On Probation';
  createLogin?: boolean;
};

export async function validateEmployeeRules(d: Partial<NewEmployee>, selfId?: string) {
  const s = await getSettings();
  if (d.dept && !s.departments.includes(d.dept)) throw badRequest(`Unknown department "${d.dept}". Add it in Settings first.`);
  if (d.dob && d.doj) {
    if (d.dob >= d.doj) throw badRequest('Date of birth must be before the joining date.');
    if (ageOn(d.dob, d.doj) < (s.minJoiningAge ?? 18)) throw badRequest(`Employee must be at least ${s.minJoiningAge ?? 18} years old on the joining date.`);
  }
  if (d.workLocationId) {
    const loc = await WorkLocation.findById(d.workLocationId).lean();
    if (!loc) throw badRequest('The selected work location was not found.');
  }
  if (d.managerId) {
    if (selfId && d.managerId === selfId) throw badRequest('An employee cannot report to themselves.');
    const mgr = await Employee.findById(d.managerId).lean();
    if (!mgr || mgr.status === 'Exited') throw badRequest('The selected manager is not an active employee.');
    // Walk up the chain to prevent reporting cycles.
    if (selfId) {
      let cur: any = mgr;
      for (let i = 0; cur && i < 50; i++) {
        if (String(cur._id) === selfId) throw badRequest('This manager change would create a reporting cycle.');
        cur = cur.managerId ? await Employee.findById(cur.managerId, { managerId: 1 }).lean() : null;
      }
    }
  }
}

/** Creates employee + login invitation + onboarding + automatic benefits + mandatory training. */
export async function createEmployeeRecords(req: Request | null, d: NewEmployee, session: ClientSession) {
  await validateEmployeeRules(d);
  const code = await nextCode('employee', 'EMP', 4);
  const { createLogin = true, ...empFields } = d;
  const probMonths = empFields.probationMonths ?? 6;
  const probEnd = empFields.probationEndDate || (probMonths > 0 ? addDays(d.doj, probMonths * 30) : '');
  const [emp] = await Employee.create(
    [
      <any>{
        ...empFields,
        code,
        managerId: d.managerId || null,
        workLocationId: d.workLocationId || null,
        probationMonths: probMonths,
        probationEndDate: probEnd,
        status: d.status || 'Active',
      },
    ],
    { session },
  );
  let user: any = null;
  if (createLogin) {
    [user] = await User.create([{ email: d.email, role: d.role, employeeId: emp._id, displayName: d.name, status: 'invited' }], { session });
  }
  await Onboarding.create(
    [{ employeeId: emp._id, startedOn: todayIST(), tasks: ONBOARDING_TASKS.map(([title, owner, off]) => ({ title, owner, dueDate: addDays(d.doj, off) })) }],
    { session },
  );
  const plans = await BenefitPlan.find({ auto: true, active: true }).session(session).lean();
  if (plans.length) await BenefitEnrollment.create(plans.map((p) => ({ employeeId: emp._id, planId: p._id, since: d.doj })), { session, ordered: true });
  const courses = await Course.find({ mandatory: true, active: true }).session(session).lean();
  if (courses.length) await Enrollment.create(courses.map((c) => ({ employeeId: emp._id, courseId: c._id, status: 'Enrolled', assignedBy: req?.auth?.userId })), { session, ordered: true });
  await audit(req, 'Employee created', 'Employee', emp._id, { code, dept: d.dept, createLogin }, session);
  return { emp, user };
}

export async function inviteFor(userId: Types.ObjectId) {
  return createInvite(userId);
}

export function assertNotExited(e: { status: string }) {
  if (e.status === 'Exited') throw unprocessable('This employee has exited; the record is read-only.');
}

/** Permanently removes an employee, their login account/sessions, and operational records. */
export async function deleteEmployeeRecords(req: Request, id: string, session: ClientSession) {
  const emp = await Employee.findById(id).session(session);
  if (!emp) throw notFound('Employee');

  const payrollLine = await PayrollLine.findOne({ employeeId: emp._id }, { status: 1 }).session(session).lean();
  if (payrollLine) {
    if (payrollLine.status === 'Locked') throw conflict('Cannot delete an employee with locked payroll history. Use Offboarding instead.');
    throw conflict('Delete or recalculate the draft payroll run containing this employee first.');
  }

  const user = await User.findOne({ employeeId: emp._id }, { _id: 1 }).session(session).lean();
  if (user) {
    await Session.deleteMany({ userId: user._id }, { session });
    await User.deleteOne({ _id: user._id }, { session });
  }

  await Promise.all([
    Employee.updateMany({ managerId: emp._id }, { $set: { managerId: null } }, { session }),
    Requisition.updateMany({ hiringManagerId: emp._id }, { $set: { hiringManagerId: null } }, { session }),
    Candidate.updateMany({ hiredEmployeeId: emp._id }, { $unset: { hiredEmployeeId: 1 } }, { session }),
    Asset.updateMany({ assignedTo: emp._id }, { $set: { assignedTo: null, assignedOn: null, status: 'In stock' } }, { session }),
    StoredFile.updateMany({ ownerEmployeeId: emp._id }, { $unset: { ownerEmployeeId: 1 } }, { session }),
    Onboarding.deleteMany({ employeeId: emp._id }, { session }),
    BenefitEnrollment.deleteMany({ employeeId: emp._id }, { session }),
    Enrollment.deleteMany({ employeeId: emp._id }, { session }),
    SalaryRevision.deleteMany({ employeeId: emp._id }, { session }),
    Goal.deleteMany({ employeeId: emp._id }, { session }),
    Appraisal.deleteMany({ employeeId: emp._id }, { session }),
    Attendance.deleteMany({ employeeId: emp._id }, { session }),
    AttendanceCorrection.deleteMany({ employeeId: emp._id }, { session }),
    Leave.deleteMany({ employeeId: emp._id }, { session }),
    Expense.deleteMany({ employeeId: emp._id }, { session }),
    PayrollAdjustment.deleteMany({ employeeId: emp._id }, { session }),
    Case.deleteMany({ requesterId: emp._id }, { session }),
    Exit.deleteMany({ employeeId: emp._id }, { session }),
    EmployeeDocument.deleteMany({ employeeId: emp._id }, { session }),
  ]);

  await Employee.deleteOne({ _id: emp._id }, { session });
  await audit(req, 'Employee deleted', 'Employee', emp._id, { code: emp.code, name: emp.name }, session);
  return { ok: true, id: String(emp._id), code: emp.code };
}
