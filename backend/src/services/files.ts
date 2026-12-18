import { Candidate, Case, Employee, Expense, StoredFile } from '../models/index.js';
import type { AuthContext } from '../middleware/context.js';
import { isHR, isSelf } from './access.js';
import { badRequest } from '../utils/errors.js';

/** Allowed content types per upload purpose, and the size limit. */
export const FILE_TYPES: Record<string, string[]> = {
  receipt: ['application/pdf', 'image/jpeg', 'image/png'],
  resume: ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  document: ['application/pdf', 'image/jpeg', 'image/png'],
  case: ['application/pdf', 'image/jpeg', 'image/png'],
  logo: ['image/png', 'image/jpeg'],
  work_report: ['application/pdf', 'image/jpeg', 'image/png'],
  exit: ['application/pdf', 'image/jpeg', 'image/png'],
};
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Object-level check for downloading a stored file. */
export async function canDownload(c: AuthContext, f: any) {
  if (String(f.uploadedBy) === String(c.userId)) return true;
  if (f.purpose === 'receipt') {
    const x = await Expense.findOne({ receiptFileId: f._id }, { employeeId: 1 }).lean();
    if (!x) return isHR(c);
    if (isHR(c) || isSelf(c, x.employeeId)) return true;
    const e = await Employee.findById(x.employeeId, { managerId: 1 }).lean();
    return c.role === 'manager' && !!e && String(e.managerId) === String(c.employeeId);
  }
  if (f.purpose === 'case') {
    const k = await Case.findOne({ attachmentFileIds: f._id }, { requesterId: 1 }).lean();
    if (!k) return false;
    return isSelf(c, k.requesterId) || (isHR(c) && c.permissions.includes('cases'));
  }
  if (f.purpose === 'resume') return isHR(c) && !!(await Candidate.exists({ resumeFileId: f._id }));
  if (f.purpose === 'exit') return isHR(c) || isSelf(c, f.ownerEmployeeId);
  if (f.purpose === 'logo') return true;
  return isHR(c) || isSelf(c, f.ownerEmployeeId);
}

/** Confirms an uploaded file belongs to the user and purpose before it is attached to a record. */
export async function assertAttachable(fileId: string | undefined, userId: unknown, purpose: string) {
  if (!fileId) return undefined;
  const f = await StoredFile.findById(fileId).lean();
  if (!f || f.status !== 'uploaded' || String(f.uploadedBy) !== String(userId) || f.purpose !== purpose) throw badRequest('The attached file is missing or was not uploaded completely.');
  return f._id;
}
