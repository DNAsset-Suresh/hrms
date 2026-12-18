import type { Types } from 'mongoose';
import type { AuthContext } from '../middleware/context.js';
import { Employee } from '../models/index.js';
import { forbidden, notFound } from '../utils/errors.js';
import { mask } from '../utils/mask.js';

export const isHR = (c: AuthContext) => c.role === 'hr';
export const isSelf = (c: AuthContext, employeeId: unknown) => !!c.employeeId && String(c.employeeId) === String(employeeId);

/** Employee ids the caller may see: HR = all (null), manager = self + direct reports, employee = self. */
export async function visibleEmployeeIds(c: AuthContext): Promise<Types.ObjectId[] | null> {
  if (isHR(c)) return null;
  const ids: Types.ObjectId[] = c.employeeId ? [c.employeeId] : [];
  if (c.role === 'manager' && c.employeeId) {
    const reports = await Employee.find({ managerId: c.employeeId }, { _id: 1 }).lean();
    ids.push(...reports.map((r) => r._id));
  }
  return ids;
}
export async function directReportIds(c: AuthContext) {
  if (!c.employeeId) return [];
  return (await Employee.find({ managerId: c.employeeId }, { _id: 1 }).lean()).map((r) => r._id);
}

/** Filter fragment restricting a collection's employee field to what the caller may see. */
export async function scopeFilter(c: AuthContext, field = 'employeeId') {
  const ids = await visibleEmployeeIds(c);
  return ids === null ? {} : { [field]: { $in: ids } };
}

export async function assertCanView(c: AuthContext, employeeId: unknown) {
  if (isHR(c) || isSelf(c, employeeId)) return;
  if (c.role === 'manager') {
    const e = await Employee.findById(employeeId, { managerId: 1 }).lean();
    if (e && String(e.managerId) === String(c.employeeId)) return;
  }
  throw notFound('Record'); // do not reveal existence
}

/** Approver rule: never yourself; HR for anyone else; manager for direct reports only. */
export async function assertCanDecide(c: AuthContext, requesterEmployeeId: unknown) {
  if (isSelf(c, requesterEmployeeId)) throw forbidden('You cannot approve or reject your own request.');
  if (isHR(c)) return;
  if (c.role === 'manager') {
    const e = await Employee.findById(requesterEmployeeId, { managerId: 1 }).lean();
    if (e && String(e.managerId) === String(c.employeeId)) return;
  }
  throw forbidden('Only HR or the employee’s reporting manager can decide this request.');
}

const SENSITIVE = ['ctcPaise', 'pan', 'uan', 'esic', 'bankAccount', 'ifsc', 'dob', 'address'] as const;

/**
 * Field-level filtering. Managers never receive pay, bank or statutory identifiers
 * for their reports. HR and the employee themselves get masked identifiers by
 * default; full values only through the audited reveal endpoint.
 */
export function serializeEmployee(e: any, c: AuthContext, opts: { reveal?: boolean } = {}) {
  const base = {
    id: String(e._id),
    code: e.code,
    name: e.name,
    email: e.email,
    phone: e.phone,
    gender: e.gender,
    doj: e.doj,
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
    probationEndDate: e.probationEndDate || '',
    confirmationDate: e.confirmationDate || '',
    lwd: e.lwd || '',
    deactivatedAt: e.deactivatedAt || null,
    deactivationReason: e.deactivationReason || '',
    version: e.version,
  };
  const full = isHR(c) || isSelf(c, e._id);
  if (!full) return { ...base, restricted: true };
  const r = opts.reveal;
  return {
    ...base,
    personalEmail: e.personalEmail || '',
    emergencyContact: {
      name: e.emergencyContact?.name || '',
      relation: e.emergencyContact?.relation || '',
      phone: e.emergencyContact?.phone || '',
    },
    dob: e.dob,
    address: e.address,
    profileChangeRequests: e.profileChangeRequests || [],
    taxProfile: {
      regime: e.taxProfile?.regime === 'Old' ? 'Old' : 'New',
      declaredDeductionsPaise: e.taxProfile?.declaredDeductionsPaise || 0,
      notes: e.taxProfile?.notes || '',
    },
    ctcPaise: e.ctcPaise,
    pan: r ? e.pan || '' : mask(e.pan),
    uan: r ? e.uan || '' : mask(e.uan),
    esic: r ? e.esic || '' : mask(e.esic),
    bankAccount: r ? e.bankAccount || '' : mask(e.bankAccount),
    ifsc: e.ifsc || '',
    restricted: false,
  };
}
export const SENSITIVE_FIELDS = SENSITIVE;
