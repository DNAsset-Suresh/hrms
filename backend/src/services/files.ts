import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { candidates, cases, employees, expenses, storedFiles } from '../db/schema/index.js';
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
export async function canDownload(c: AuthContext, f: { id?: string; _id?: string; uploadedBy: string; purpose: string; ownerEmployeeId: string | null }) {
  const fileId = f.id ?? f._id!;
  if (String(f.uploadedBy) === String(c.userId)) return true;
  const db = getDb();
  if (f.purpose === 'receipt') {
    const [x] = await db.select({ employeeId: expenses.employeeId }).from(expenses).where(eq(expenses.receiptFileId, fileId)).limit(1);
    if (!x) return isHR(c);
    if (isHR(c) || isSelf(c, x.employeeId)) return true;
    const [e] = await db.select({ managerId: employees.managerId }).from(employees).where(eq(employees.id, x.employeeId)).limit(1);
    return c.role === 'manager' && !!e && String(e.managerId) === String(c.employeeId);
  }
  if (f.purpose === 'case') {
    const [k] = await db
      .select({ requesterId: cases.requesterId })
      .from(cases)
      .where(sql`EXISTS (SELECT 1 FROM case_attachments ca WHERE ca.case_id = ${cases.id} AND ca.file_id = ${fileId})`)
      .limit(1);
    if (!k) return false;
    return isSelf(c, k.requesterId) || (isHR(c) && c.permissions.includes('cases'));
  }
  if (f.purpose === 'resume') {
    if (!isHR(c)) return false;
    const [cand] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.resumeFileId, fileId)).limit(1);
    return !!cand;
  }
  if (f.purpose === 'exit') return isHR(c) || isSelf(c, f.ownerEmployeeId);
  if (f.purpose === 'logo') return true;
  return isHR(c) || isSelf(c, f.ownerEmployeeId);
}

/** Confirms an uploaded file belongs to the user and purpose before it is attached to a record. */
export async function assertAttachable(fileId: string | undefined, userId: unknown, purpose: string) {
  if (!fileId) return undefined;
  const db = getDb();
  const [f] = await db
    .select()
    .from(storedFiles)
    .where(and(eq(storedFiles.id, fileId), eq(storedFiles.status, 'uploaded'), eq(storedFiles.uploadedBy, String(userId)), eq(storedFiles.purpose, purpose)))
    .limit(1);
  if (!f) throw badRequest('The attached file is missing or was not uploaded completely.');
  return f.id;
}
