import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import {
  appraisals,
  assets,
  attendanceCorrections,
  attendances,
  benefitEnrollments,
  benefitPlans,
  candidates,
  cases,
  courses,
  employeeDocuments,
  employees,
  enrollments,
  exits,
  expenses,
  goals,
  leaves,
  onboardings,
  onboardingTasks,
  payrollAdjustments,
  payrollLines,
  requisitions,
  salaryRevisions,
  sessions,
  storedFiles,
  users,
  workLocations,
} from '../db/schema/index.js';
import { toDbDate, withId } from '../db/serialize.js';
import { nextCode } from './sequence.js';
import { getSettings } from './settings.js';
import { audit } from './audit.js';
import { createInvite } from './auth.js';
import { badRequest, conflict, notFound, unprocessable } from '../utils/errors.js';
import { addDays, ageOn, todayIST } from '../utils/dates.js';
import type { DbTx } from './txn.js';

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
  employmentType?: string;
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
  const db = getDb();
  const s = await getSettings();
  if (d.dept && !s.departments.includes(d.dept)) throw badRequest(`Unknown department "${d.dept}". Add it in Settings first.`);
  if (d.dob && d.doj) {
    if (d.dob >= d.doj) throw badRequest('Date of birth must be before the joining date.');
    if (ageOn(d.dob, d.doj) < (s.minJoiningAge ?? 18)) throw badRequest(`Employee must be at least ${s.minJoiningAge ?? 18} years old on the joining date.`);
  }
  if (d.workLocationId) {
    const [loc] = await db.select({ id: workLocations.id }).from(workLocations).where(eq(workLocations.id, d.workLocationId)).limit(1);
    if (!loc) throw badRequest('The selected work location was not found.');
  }
  if (d.managerId) {
    if (selfId && d.managerId === selfId) throw badRequest('An employee cannot report to themselves.');
    const [mgr] = await db.select({ id: employees.id, status: employees.status, managerId: employees.managerId }).from(employees).where(eq(employees.id, d.managerId)).limit(1);
    if (!mgr || mgr.status === 'Exited') throw badRequest('The selected manager is not an active employee.');
    if (selfId) {
      let cur: { id: string; managerId: string | null } | undefined = mgr;
      for (let i = 0; cur && i < 50; i++) {
        if (cur.id === selfId) throw badRequest('This manager change would create a reporting cycle.');
        cur = cur.managerId
          ? (await db.select({ id: employees.id, managerId: employees.managerId }).from(employees).where(eq(employees.id, cur.managerId)).limit(1))[0]
          : undefined;
      }
    }
  }
}

/** Creates employee + login invitation + onboarding + automatic benefits + mandatory training. */
export async function createEmployeeRecords(req: Request | null, d: NewEmployee, tx: DbTx) {
  await validateEmployeeRules(d);
  const code = await nextCode('employee', 'EMP', 4, tx);
  const { createLogin = true, ...empFields } = d;
  const probMonths = empFields.probationMonths ?? 6;
  const probEnd = empFields.probationEndDate || (probMonths > 0 ? addDays(d.doj, probMonths * 30) : '');
  const [emp] = await tx
    .insert(employees)
    .values({
      code,
      name: empFields.name,
      email: empFields.email.trim().toLowerCase(),
      phone: empFields.phone ?? '',
      gender: empFields.gender ?? '',
      dob: toDbDate(empFields.dob),
      doj: empFields.doj,
      dept: empFields.dept,
      designation: empFields.designation,
      employmentType: empFields.employmentType ?? 'Full-Time',
      managerId: d.managerId || null,
      role: empFields.role,
      state: empFields.state,
      workLocationId: d.workLocationId || null,
      ctcPaise: empFields.ctcPaise,
      pan: empFields.pan ?? null,
      uan: empFields.uan ?? null,
      esic: empFields.esic ?? null,
      bankAccount: empFields.bankAccount ?? null,
      ifsc: empFields.ifsc ?? null,
      address: empFields.address ?? '',
      probationMonths: probMonths,
      probationEndDate: toDbDate(probEnd),
      confirmationDate: toDbDate(empFields.confirmationDate),
      status: d.status || 'Active',
    })
    .returning();

  let user: any = null;
  if (createLogin) {
    [user] = await tx
      .insert(users)
      .values({
        email: emp.email,
        role: d.role,
        employeeId: emp.id,
        displayName: d.name,
        status: 'invited',
      })
      .returning();
  }

  const [ob] = await tx
    .insert(onboardings)
    .values({ employeeId: emp.id, startedOn: todayIST() })
    .returning();
  if (ONBOARDING_TASKS.length) {
    await tx.insert(onboardingTasks).values(
      ONBOARDING_TASKS.map(([title, owner, off], idx) => ({
        onboardingId: ob.id,
        sortOrder: idx,
        title,
        owner,
        dueDate: addDays(d.doj, off),
      })),
    );
  }

  const plans = await tx
    .select({ id: benefitPlans.id })
    .from(benefitPlans)
    .where(and(eq(benefitPlans.auto, true), eq(benefitPlans.active, true)));
  if (plans.length) {
    await tx.insert(benefitEnrollments).values(
      plans.map((p) => ({ employeeId: emp.id, planId: p.id, since: d.doj })),
    );
  }

  const mandatoryCourses = await tx
    .select({ id: courses.id })
    .from(courses)
    .where(and(eq(courses.mandatory, true), eq(courses.active, true)));
  if (mandatoryCourses.length) {
    await tx.insert(enrollments).values(
      mandatoryCourses.map((c) => ({
        employeeId: emp.id,
        courseId: c.id,
        status: 'Enrolled',
        assignedBy: req?.auth?.userId ?? null,
      })),
    );
  }

  await audit(req, 'Employee created', 'Employee', emp.id, { code, dept: d.dept, createLogin }, tx);
  return { emp: withId(emp), user: user ? withId(user) : null };
}

export async function inviteFor(userId: string) {
  return createInvite(userId);
}

export function assertNotExited(e: { status: string }) {
  if (e.status === 'Exited') throw unprocessable('This employee has exited; the record is read-only.');
}

/** Permanently removes an employee, their login account/sessions, and operational records. */
export async function deleteEmployeeRecords(req: Request, id: string, tx: DbTx) {
  const [emp] = await tx.select().from(employees).where(eq(employees.id, id)).limit(1);
  if (!emp) throw notFound('Employee');

  const [payrollLine] = await tx
    .select({ status: payrollLines.status })
    .from(payrollLines)
    .where(eq(payrollLines.employeeId, emp.id))
    .limit(1);
  if (payrollLine) {
    if (payrollLine.status === 'Locked') throw conflict('Cannot delete an employee with locked payroll history. Use Offboarding instead.');
    throw conflict('Delete or recalculate the draft payroll run containing this employee first.');
  }

  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.employeeId, emp.id)).limit(1);
  if (user) {
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await tx.delete(users).where(eq(users.id, user.id));
  }

  await Promise.all([
    tx.update(employees).set({ managerId: null, updatedAt: new Date() }).where(eq(employees.managerId, emp.id)),
    tx.update(requisitions).set({ hiringManagerId: null, updatedAt: new Date() }).where(eq(requisitions.hiringManagerId, emp.id)),
    tx.update(candidates).set({ hiredEmployeeId: null, updatedAt: new Date() }).where(eq(candidates.hiredEmployeeId, emp.id)),
    tx
      .update(assets)
      .set({ assignedTo: null, assignedOn: null, status: 'In stock', updatedAt: new Date() })
      .where(eq(assets.assignedTo, emp.id)),
    tx.update(storedFiles).set({ ownerEmployeeId: null, updatedAt: new Date() }).where(eq(storedFiles.ownerEmployeeId, emp.id)),
    tx.delete(onboardings).where(eq(onboardings.employeeId, emp.id)),
    tx.delete(benefitEnrollments).where(eq(benefitEnrollments.employeeId, emp.id)),
    tx.delete(enrollments).where(eq(enrollments.employeeId, emp.id)),
    tx.delete(salaryRevisions).where(eq(salaryRevisions.employeeId, emp.id)),
    tx.delete(goals).where(eq(goals.employeeId, emp.id)),
    tx.delete(appraisals).where(eq(appraisals.employeeId, emp.id)),
    tx.delete(attendances).where(eq(attendances.employeeId, emp.id)),
    tx.delete(attendanceCorrections).where(eq(attendanceCorrections.employeeId, emp.id)),
    tx.delete(leaves).where(eq(leaves.employeeId, emp.id)),
    tx.delete(expenses).where(eq(expenses.employeeId, emp.id)),
    tx.delete(payrollAdjustments).where(eq(payrollAdjustments.employeeId, emp.id)),
    tx.delete(cases).where(eq(cases.requesterId, emp.id)),
    tx.delete(exits).where(eq(exits.employeeId, emp.id)),
    tx.delete(employeeDocuments).where(eq(employeeDocuments.employeeId, emp.id)),
  ]);

  await tx.delete(employees).where(eq(employees.id, emp.id));
  await audit(req, 'Employee deleted', 'Employee', emp.id, { code: emp.code, name: emp.name }, tx);
  return { ok: true, id: emp.id, code: emp.code };
}
