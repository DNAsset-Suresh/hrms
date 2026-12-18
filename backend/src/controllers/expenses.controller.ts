import type { RequestHandler } from 'express';
import { and, desc, eq, inArray, isNull, ne, type SQL } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { employees, expenses, storedFiles } from '../db/schema/index.js';
import { fromDbDate, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { assertCanDecide, assertCanView, isSelf, visibleEmployeeIds } from '../services/access.js';
import { audit } from '../services/audit.js';
import { assertAttachable } from '../services/files.js';
import { createNotification } from '../services/notifications.js';
import { getSettings } from '../services/settings.js';
import { addDays, todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { formatINR } from '../utils/money.js';
import { dateStr, objectId, parse, reqStr, str, z } from '../validators/common.js';

function serializeExpense(x: typeof expenses.$inferSelect) {
  return {
    ...withId(x),
    date: fromDbDate(x.date),
    payment: x.paymentVia
      ? {
          via: x.paymentVia,
          ref: x.paymentRef,
          at: x.paymentAt,
          byUserId: x.paymentByUserId,
        }
      : undefined,
  };
}

/** GET /api/v1/expenses/policy */
export const getPolicy: RequestHandler = async (_req, res) => {
  const s = await getSettings();
  res.json({ maxAgeDays: s.expensePolicy?.maxAgeDays ?? 90, limitsPaise: s.expensePolicy?.limitsPaise ?? {} });
};

/** GET /api/v1/expenses/ */
export const getRoot: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const q = parse(z.object({ status: z.enum(['Submitted', 'Approved', 'Rejected', 'Paid', 'Cancelled']).optional(), mine: z.enum(['1', '0']).optional() }), req.query);
  const conds: SQL[] = [];
  if (q.mine === '1') {
    if (!c.employeeId) return res.json({ items: [] });
    conds.push(eq(expenses.employeeId, c.employeeId));
  } else {
    const scopeIds = await visibleEmployeeIds(c);
    if (scopeIds !== null) {
      if (!scopeIds.length) return res.json({ items: [] });
      conds.push(inArray(expenses.employeeId, scopeIds));
    }
  }
  if (q.status) conds.push(eq(expenses.status, q.status));

  const rows = await db
    .select({
      exp: expenses,
      emp: { id: employees.id, code: employees.code, name: employees.name, dept: employees.dept },
      file: { id: storedFiles.id, filename: storedFiles.filename, size: storedFiles.size },
    })
    .from(expenses)
    .leftJoin(employees, eq(expenses.employeeId, employees.id))
    .leftJoin(storedFiles, eq(expenses.receiptFileId, storedFiles.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(expenses.createdAt))
    .limit(500);

  res.json({
    items: rows.map(({ exp, emp, file }) => ({
      ...serializeExpense(exp),
      employeeId: emp ? { id: emp.id, _id: emp.id, code: emp.code, name: emp.name, dept: emp.dept } : exp.employeeId,
      receiptFileId: file?.id ? { id: file.id, _id: file.id, filename: file.filename, size: file.size } : null,
    })),
  });
};

/** POST /api/v1/expenses/ */
export const postRoot: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  if (!c.employeeId) throw forbidden();
  const s = await getSettings();
  const limits: Record<string, number> = (s.expensePolicy?.limitsPaise as any) || {};
  const b = parse(
    z.object({
      category: reqStr(60),
      date: dateStr,
      amount: z.coerce.number().finite().positive('Amount must be greater than zero.').max(1e7),
      description: reqStr(500),
      receiptFileId: objectId.optional(),
    }),
    req.body,
  );
  if (!(b.category in limits)) throw badRequest(`Unknown category. Choose one of: ${Object.keys(limits).join(', ')}.`);
  const today = todayIST();
  if (b.date > today) throw badRequest('Expense date cannot be in the future.');
  const maxAge = s.expensePolicy?.maxAgeDays ?? 90;
  if (b.date < addDays(today, -maxAge)) throw badRequest(`Claims must be submitted within ${maxAge} days of the expense.`);
  const amountPaise = Math.round(b.amount * 100);
  const warnings: string[] = [];
  if (amountPaise > limits[b.category]) warnings.push(`Over the ${b.category} limit of ${formatINR(limits[b.category])}. Needs approver attention.`);
  const receiptFileId = await assertAttachable(b.receiptFileId, c.userId, 'receipt');
  if (!receiptFileId) warnings.push('No receipt attached.');

  const [x] = await db
    .insert(expenses)
    .values({
      employeeId: c.employeeId,
      category: b.category,
      date: b.date,
      amountPaise,
      description: b.description,
      receiptFileId: receiptFileId ?? null,
      warnings,
      status: 'Submitted',
    })
    .returning();

  await audit(req, 'Expense submitted', 'Expense', x.id, { amountPaise, category: b.category });
  const [emp] = await db.select({ name: employees.name, managerId: employees.managerId }).from(employees).where(eq(employees.id, c.employeeId)).limit(1);
  if (emp?.managerId) {
    await createNotification({
      recipientEmployeeId: emp.managerId,
      type: 'hr_update',
      title: 'New Expense Claim Submitted',
      message: `${emp.name} submitted a ${b.category} claim for ${formatINR(amountPaise)}.`,
      relatedEntity: 'Expense',
      relatedId: x.id,
      actionUrl: '/expenses',
      dedupeKey: `expense_submit:${x.id}:${emp.managerId}`,
    });
  } else {
    const hrs = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.role, 'hr'), ne(employees.status, 'Exited'), ne(employees.status, 'Inactive')));
    for (const h of hrs) {
      if (h.id === String(c.employeeId)) continue;
      await createNotification({
        recipientEmployeeId: h.id,
        type: 'hr_update',
        title: 'New Expense Claim Submitted',
        message: `${emp?.name || c.displayName} submitted a ${b.category} claim for ${formatINR(amountPaise)}.`,
        relatedEntity: 'Expense',
        relatedId: x.id,
        actionUrl: '/expenses',
        dedupeKey: `expense_submit:${x.id}:${h.id}`,
      });
    }
  }
  res.status(201).json(serializeExpense(x));
};

/** POST /api/v1/expenses/:id/:action */
export const postByIdByAction: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const action = parse(z.enum(['approve', 'reject', 'cancel', 'mark-paid']), req.params.action);
  const b = parse(z.object({ reason: str(500).optional(), reference: str(100).optional() }), req.body);
  const [x] = await db.select().from(expenses).where(eq(expenses.id, id)).limit(1);
  if (!x) throw notFound('Expense');

  const now = new Date();
  let upd: typeof expenses.$inferSelect | undefined;
  if (action === 'cancel') {
    if (!isSelf(c, x.employeeId)) throw forbidden();
    [upd] = await db
      .update(expenses)
      .set({ status: 'Cancelled', updatedAt: now })
      .where(and(eq(expenses.id, id), eq(expenses.status, 'Submitted')))
      .returning();
    if (!upd) throw conflict('Only submitted claims can be withdrawn.');
  } else if (action === 'mark-paid') {
    if (c.role !== 'hr') throw forbidden();
    if (isSelf(c, x.employeeId)) throw forbidden('You cannot mark your own claim as paid.');
    if (!b.reference) throw badRequest('Enter the payment reference (e.g. UTR number).');
    [upd] = await db
      .update(expenses)
      .set({
        status: 'Paid',
        paymentVia: 'direct',
        paymentRef: b.reference,
        paymentAt: now,
        paymentByUserId: c.userId,
        reservedByRunId: null,
        updatedAt: now,
      })
      .where(and(eq(expenses.id, id), eq(expenses.status, 'Approved'), isNull(expenses.paymentVia)))
      .returning();
    if (!upd) throw conflict('Only approved, unpaid claims can be marked as paid.');
  } else {
    await assertCanDecide(c, x.employeeId);
    if (action === 'reject' && !b.reason) throw badRequest('Give a reason when rejecting.');
    [upd] = await db
      .update(expenses)
      .set({
        status: action === 'approve' ? 'Approved' : 'Rejected',
        reviewerId: c.userId,
        decidedAt: now,
        decisionReason: b.reason || '',
        updatedAt: now,
      })
      .where(and(eq(expenses.id, id), eq(expenses.status, 'Submitted')))
      .returning();
    if (!upd) throw conflict('This claim has already been decided.');
  }
  await audit(req, `Expense ${action}`, 'Expense', id, { reason: b.reason, reference: b.reference });
  if (action !== 'cancel' && !isSelf(c, x.employeeId)) {
    const label = action === 'approve' ? 'Approved' : action === 'reject' ? 'Rejected' : 'Marked Paid';
    await createNotification({
      recipientEmployeeId: x.employeeId,
      type: 'hr_update',
      title: `Expense Claim ${label}`,
      message: `Your ${x.category} claim (${formatINR(x.amountPaise)}) was ${label.toLowerCase()} by ${c.displayName}${b.reason ? `: ${b.reason}` : b.reference ? ` (Ref: ${b.reference})` : '.'}`,
      relatedEntity: 'Expense',
      relatedId: id,
      actionUrl: '/expenses',
      dedupeKey: `expense_${action}:${id}`,
    });
  }
  res.json(serializeExpense(upd));
};

/** GET /api/v1/expenses/:id */
export const getById: RequestHandler = async (req, res) => {
  const db = getDb();
  const id = parse(objectId, req.params.id);
  const [row] = await db
    .select({
      exp: expenses,
      emp: { id: employees.id, code: employees.code, name: employees.name },
      file: { id: storedFiles.id, filename: storedFiles.filename, size: storedFiles.size },
    })
    .from(expenses)
    .leftJoin(employees, eq(expenses.employeeId, employees.id))
    .leftJoin(storedFiles, eq(expenses.receiptFileId, storedFiles.id))
    .where(eq(expenses.id, id))
    .limit(1);
  if (!row) throw notFound('Expense');
  await assertCanView(ctx(req), row.emp?.id ?? row.exp.employeeId);
  res.json({
    ...serializeExpense(row.exp),
    employeeId: row.emp ? { id: row.emp.id, _id: row.emp.id, code: row.emp.code, name: row.emp.name } : row.exp.employeeId,
    receiptFileId: row.file?.id ? { id: row.file.id, _id: row.file.id, filename: row.file.filename, size: row.file.size } : null,
  });
};
