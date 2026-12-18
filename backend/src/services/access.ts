import { eq } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { employeeProfileChangeRequests, employees } from '../db/schema/index.js';
import { fromDbDate } from '../db/serialize.js';
import type { AuthContext } from '../middleware/context.js';
import { forbidden, notFound } from '../utils/errors.js';
import { mask } from '../utils/mask.js';

export const isHR = (c: AuthContext) => c.role === 'hr';
export const isSelf = (c: AuthContext, employeeId: unknown) => !!c.employeeId && String(c.employeeId) === String(employeeId);

/** Employee ids the caller may see: HR = all (null), manager = self + direct reports, employee = self. */
export async function visibleEmployeeIds(c: AuthContext): Promise<string[] | null> {
  if (isHR(c)) return null;
  const ids: string[] = c.employeeId ? [c.employeeId] : [];
  if (c.role === 'manager' && c.employeeId) {
    const db = getDb();
    const reports = await db.select({ id: employees.id }).from(employees).where(eq(employees.managerId, c.employeeId));
    ids.push(...reports.map((r) => r.id));
  }
  return ids;
}

export async function directReportIds(c: AuthContext): Promise<string[]> {
  if (!c.employeeId) return [];
  const db = getDb();
  const rows = await db.select({ id: employees.id }).from(employees).where(eq(employees.managerId, c.employeeId));
  return rows.map((r) => r.id);
}

export async function assertCanView(c: AuthContext, employeeId: unknown) {
  if (isHR(c) || isSelf(c, employeeId)) return;
  if (c.role === 'manager' && employeeId) {
    const db = getDb();
    const [e] = await db.select({ managerId: employees.managerId }).from(employees).where(eq(employees.id, String(employeeId))).limit(1);
    if (e && e.managerId && String(e.managerId) === String(c.employeeId)) return;
  }
  throw notFound('Record'); // do not reveal existence
}

/** Approver rule: never yourself; HR for anyone else; manager for direct reports only. */
export async function assertCanDecide(c: AuthContext, requesterEmployeeId: unknown) {
  if (isSelf(c, requesterEmployeeId)) throw forbidden('You cannot approve or reject your own request.');
  if (isHR(c)) return;
  if (c.role === 'manager' && requesterEmployeeId) {
    const db = getDb();
    const [e] = await db.select({ managerId: employees.managerId }).from(employees).where(eq(employees.id, String(requesterEmployeeId))).limit(1);
    if (e && e.managerId && String(e.managerId) === String(c.employeeId)) return;
  }
  throw forbidden('Only HR or the employee’s reporting manager can decide this request.');
}

const SENSITIVE = ['ctcPaise', 'pan', 'uan', 'esic', 'bankAccount', 'ifsc', 'dob', 'address'] as const;

/**
 * Field-level filtering. Managers never receive pay, bank or statutory identifiers
 * for their reports. HR and the employee themselves get masked identifiers by
 * default; full values only through the audited reveal endpoint.
 */
export function serializeEmployee(
  e: any,
  c: AuthContext,
  opts: { reveal?: boolean; changeRequests?: Array<typeof employeeProfileChangeRequests.$inferSelect> } = {},
) {
  const empId = String(e.id ?? e._id);
  const base = {
    id: empId,
    _id: empId,
    code: e.code,
    name: e.name,
    email: e.email,
    phone: e.phone || '',
    gender: e.gender || '',
    doj: fromDbDate(e.doj),
    dept: e.dept,
    designation: e.designation,
    employmentType: e.employmentType || 'Full-Time',
    managerId: e.managerId ? String(e.managerId) : null,
    role: e.role,
    state: e.state,
    workLocationId: e.workLocationId ? String(e.workLocationId) : null,
    profilePhoto: e.profilePhoto || '',
    status: e.status,
    probationMonths: e.probationMonths ?? 6,
    probationEndDate: fromDbDate(e.probationEndDate),
    confirmationDate: fromDbDate(e.confirmationDate),
    lwd: fromDbDate(e.lwd),
    deactivatedAt: e.deactivatedAt || null,
    deactivationReason: e.deactivationReason || '',
    version: e.version ?? 0,
  };
  const full = isHR(c) || isSelf(c, empId);
  if (!full) return { ...base, restricted: true };
  const r = opts.reveal;
  const crList = (opts.changeRequests ?? e.profileChangeRequests ?? []).map((req: any) => ({
    ...req,
    _id: String(req.id ?? req._id),
    id: String(req.id ?? req._id),
  }));
  return {
    ...base,
    personalEmail: e.personalEmail || '',
    emergencyContact: {
      name: e.emergencyContact?.name ?? e.emergencyContactName ?? '',
      relation: e.emergencyContact?.relation ?? e.emergencyContactRelation ?? '',
      phone: e.emergencyContact?.phone ?? e.emergencyContactPhone ?? '',
    },
    dob: fromDbDate(e.dob),
    address: e.address || '',
    profileChangeRequests: crList,
    taxProfile: {
      regime: (e.taxProfile?.regime ?? e.taxRegime) === 'Old' ? 'Old' : 'New',
      declaredDeductionsPaise: e.taxProfile?.declaredDeductionsPaise ?? e.taxDeclaredDeductionsPaise ?? 0,
      notes: e.taxProfile?.notes ?? e.taxNotes ?? '',
    },
    ctcPaise: e.ctcPaise,
    pan: r ? e.pan || '' : mask(e.pan || ''),
    uan: r ? e.uan || '' : mask(e.uan || ''),
    esic: r ? e.esic || '' : mask(e.esic || ''),
    bankAccount: r ? e.bankAccount || '' : mask(e.bankAccount || ''),
    ifsc: e.ifsc || '',
    restricted: false,
  };
}
export const SENSITIVE_FIELDS = SENSITIVE;
