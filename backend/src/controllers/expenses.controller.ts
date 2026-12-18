import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { Employee, Expense } from '../models/index.js';
import { assertCanDecide, assertCanView, isSelf, scopeFilter } from '../services/access.js';
import { audit } from '../services/audit.js';
import { assertAttachable } from '../services/files.js';
import { createNotification } from '../services/notifications.js';
import { getSettings } from '../services/settings.js';
import { addDays, todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { formatINR } from '../utils/money.js';
import { dateStr, objectId, parse, reqStr, str, z } from '../validators/common.js';

/** GET /api/v1/expenses/policy */
export const getPolicy: RequestHandler = async (_req, res) => {
  const s = await getSettings();
  res.json({ maxAgeDays: s.expensePolicy?.maxAgeDays ?? 90, limitsPaise: s.expensePolicy?.limitsPaise ?? {} });
};

/** GET /api/v1/expenses/ */
export const getRoot: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(z.object({ status: z.enum(['Submitted', 'Approved', 'Rejected', 'Paid', 'Cancelled']).optional(), mine: z.enum(['1', '0']).optional() }), req.query);
  const f: any = q.mine === '1' ? { employeeId: c.employeeId } : await scopeFilter(c);
  if (q.status) f.status = q.status;
  const items = await Expense.find(f).sort({ createdAt: -1 }).limit(500).populate('employeeId', 'code name dept').populate('receiptFileId', 'filename size').lean();
  res.json({ items });
};

/** POST /api/v1/expenses/ */
export const postRoot: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const s = await getSettings();
  const limits: Record<string, number> = (s.expensePolicy?.limitsPaise as any) || {};
  const b = parse(
    z.object({ category: reqStr(60), date: dateStr, amount: z.coerce.number().finite().positive('Amount must be greater than zero.').max(1e7), description: reqStr(500), receiptFileId: objectId.optional() }),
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
  const x = await Expense.create(<any>{ employeeId: c.employeeId, category: b.category, date: b.date, amountPaise, description: b.description, receiptFileId, warnings, status: 'Submitted' });
  await audit(req, 'Expense submitted', 'Expense', x._id, { amountPaise, category: b.category });
  const emp = await Employee.findById(c.employeeId, { name: 1, managerId: 1 }).lean();
  if (emp?.managerId) {
    await createNotification({
      recipientEmployeeId: emp.managerId,
      type: 'hr_update',
      title: 'New Expense Claim Submitted',
      message: `${emp.name} submitted a ${b.category} claim for ${formatINR(amountPaise)}.`,
      relatedEntity: 'Expense',
      relatedId: String(x._id),
      actionUrl: '/expenses',
      dedupeKey: `expense_submit:${String(x._id)}:${String(emp.managerId)}`,
    });
  } else {
    const hrs = await Employee.find({ role: 'hr', status: { $nin: ['Exited', 'Inactive'] } }, { _id: 1 }).lean();
    for (const h of hrs) {
      if (String(h._id) === String(c.employeeId)) continue;
      await createNotification({
        recipientEmployeeId: h._id,
        type: 'hr_update',
        title: 'New Expense Claim Submitted',
        message: `${emp?.name || c.displayName} submitted a ${b.category} claim for ${formatINR(amountPaise)}.`,
        relatedEntity: 'Expense',
        relatedId: String(x._id),
        actionUrl: '/expenses',
        dedupeKey: `expense_submit:${String(x._id)}:${String(h._id)}`,
      });
    }
  }
  res.status(201).json(x.toObject());
};

/** POST /api/v1/expenses/:id/:action */
export const postByIdByAction: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const id = parse(objectId, req.params.id);
  const action = parse(z.enum(['approve', 'reject', 'cancel', 'mark-paid']), req.params.action);
  const b = parse(z.object({ reason: str(500).optional(), reference: str(100).optional() }), req.body);
  const x = await Expense.findById(id).lean();
  if (!x) throw notFound('Expense');
  let upd;
  if (action === 'cancel') {
    if (!isSelf(c, x.employeeId)) throw forbidden();
    upd = await Expense.findOneAndUpdate({ _id: id, status: 'Submitted' }, { status: 'Cancelled' }, { returnDocument: 'after' });
    if (!upd) throw conflict('Only submitted claims can be withdrawn.');
  } else if (action === 'mark-paid') {
    // Direct payment outside payroll: HR only, never your own claim, exactly once.
    if (c.role !== 'hr') throw forbidden();
    if (isSelf(c, x.employeeId)) throw forbidden('You cannot mark your own claim as paid.');
    if (!b.reference) throw badRequest('Enter the payment reference (e.g. UTR number).');
    upd = await Expense.findOneAndUpdate(
      { _id: id, status: 'Approved', 'payment.via': { $exists: false } },
      { status: 'Paid', payment: { via: 'direct', ref: b.reference, at: new Date(), byUserId: c.userId }, reservedByRunId: null },
      { returnDocument: 'after' },
    );
    if (!upd) throw conflict('Only approved, unpaid claims can be marked as paid.');
  } else {
    await assertCanDecide(c, x.employeeId);
    if (action === 'reject' && !b.reason) throw badRequest('Give a reason when rejecting.');
    upd = await Expense.findOneAndUpdate(
      { _id: id, status: 'Submitted' },
      { status: action === 'approve' ? 'Approved' : 'Rejected', reviewerId: c.userId, decidedAt: new Date(), decisionReason: b.reason || '' },
      { returnDocument: 'after' },
    );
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
  res.json(upd.toObject());
};

/** GET /api/v1/expenses/:id */
export const getById: RequestHandler = async (req, res) => {
  const x = await Expense.findById(parse(objectId, req.params.id)).populate('employeeId', 'code name').populate('receiptFileId', 'filename size').lean();
  if (!x) throw notFound('Expense');
  await assertCanView(ctx(req), (x.employeeId as any)._id);
  res.json(x);
};
