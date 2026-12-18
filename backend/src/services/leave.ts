import type { Request } from 'express';
import type { Types } from 'mongoose';
import { Employee, Leave, PayrollRun } from '../models/index.js';
import { getSettings } from './settings.js';
import { loadCalendar, workingDays } from './calendar.js';
import { withTxn } from './txn.js';
import { audit } from './audit.js';
import { notifyLeaveDecision } from './notifications.js';
import { assertCanDecide, isHR, isSelf } from './access.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { todayIST } from '../utils/dates.js';
import { ctx } from '../middleware/context.js';

type LeaveType = 'CL' | 'SL' | 'EL' | 'LOP';

/**
 * Entitlement policy: per calendar year (Jan-Dec), no carry-forward unless HR
 * changes the policy. A request spanning two years is split by working days and
 * each part is checked against that year's balance. Pending and approved
 * requests both reserve balance.
 */
export async function balances(employeeId: Types.ObjectId | string, year: number) {
  const s = await getSettings();
  const ent: Record<string, number> = { CL: s.leave?.CL ?? 0, SL: s.leave?.SL ?? 0, EL: s.leave?.EL ?? 0 };
  const ls = await Leave.find({ employeeId, status: { $in: ['Pending', 'Approved'] }, 'split.year': year }).lean();
  const out: Record<string, { entitlement: number | null; used: number; pending: number; balance: number | null }> = {};
  for (const t of ['CL', 'SL', 'EL', 'LOP'] as LeaveType[]) {
    let used = 0, pending = 0;
    for (const l of ls) {
      if (l.type !== t) continue;
      const part = (l.split || []).find((p) => p.year === year)?.days || 0;
      if (l.status === 'Approved') used += part;
      else pending += part;
    }
    const e = t === 'LOP' ? null : ent[t];
    out[t] = { entitlement: e, used, pending, balance: e == null ? null : e - used - pending };
  }
  return out;
}

export async function applyLeave(req: Request, input: { type: LeaveType; from: string; to: string; halfDay?: boolean; reason: string }, forEmployeeId?: string) {
  const c = ctx(req);
  const employeeId = forEmployeeId ?? String(c.employeeId);
  if (!employeeId || employeeId === 'null') throw forbidden('No employee profile is linked to your account.');
  if (forEmployeeId && !isHR(c) && !isSelf(c, forEmployeeId)) throw forbidden();
  if (input.from > input.to) throw badRequest('The end date must be on or after the start date.');
  if (input.halfDay && input.from !== input.to) throw badRequest('A half-day leave must start and end on the same date.');
  const emp = await Employee.findById(employeeId).lean();
  if (!emp || emp.status === 'Exited') throw notFound('Employee');
  if (input.from < emp.doj) throw badRequest('Leave cannot start before the joining date.');
  if (emp.lwd && input.to > emp.lwd) throw badRequest('Leave cannot extend beyond the last working day.');
  const s = await getSettings();
  const cal = await loadCalendar(input.from, input.to, s.weekendDays);
  const wd = workingDays(cal, input.from, input.to);
  if (!wd.length) throw unprocessable('These dates contain no working days (weekends and holidays are excluded).');
  const perDay = input.halfDay ? 0.5 : 1;
  const split = new Map<number, number>();
  for (const d of wd) split.set(+d.slice(0, 4), (split.get(+d.slice(0, 4)) || 0) + perDay);
  const days = wd.length * perDay;

  return withTxn(async (session) => {
    // Touch the employee document so concurrent requests for the same person conflict and retry.
    await Employee.updateOne({ _id: employeeId }, { $inc: { leaveLock: 1 } }, { session });
    const overlap = await Leave.findOne({ employeeId, status: { $in: ['Pending', 'Approved'] }, from: { $lte: input.to }, to: { $gte: input.from } }).session(session).lean();
    if (overlap) throw conflict(`These dates overlap an existing ${overlap.status.toLowerCase()} leave (${overlap.from} to ${overlap.to}).`);
    if (input.type !== 'LOP') {
      for (const [year, need] of split) {
        const ent = (s.leave as any)?.[input.type] ?? 0;
        const taken = await Leave.find({ employeeId, type: input.type, status: { $in: ['Pending', 'Approved'] }, 'split.year': year }).session(session).lean();
        const reserved = taken.reduce((sum, l) => sum + ((l.split || []).find((p) => p.year === year)?.days || 0), 0);
        if (reserved + need > ent) throw unprocessable(`Not enough ${input.type} balance for ${year}: ${Math.max(0, ent - reserved)} day(s) available, ${need} requested.`);
      }
    }
    const [lv] = await Leave.create(
      [{ employeeId, type: input.type, from: input.from, to: input.to, halfDay: !!input.halfDay, days, split: [...split].map(([year, d]) => ({ year, days: d })), reason: input.reason, status: 'Pending' }],
      { session },
    );
    await audit(req, 'Leave requested', 'Leave', lv._id, { type: input.type, from: input.from, to: input.to, days }, session);
    return lv.toObject();
  });
}

export async function decideLeave(req: Request, id: string, approve: boolean, reason?: string) {
  const c = ctx(req);
  const lv = await Leave.findById(id).lean();
  if (!lv) throw notFound('Leave request');
  await assertCanDecide(c, lv.employeeId);
  if (!approve && !reason) throw badRequest('Give a reason when rejecting.');
  const upd = await Leave.findOneAndUpdate(
    { _id: id, status: 'Pending' },
    {
      status: approve ? 'Approved' : 'Rejected',
      reviewerId: c.userId,
      decidedAt: new Date(),
      decisionReason: reason || '',
      $push: {
        history: {
          action: approve ? 'Approved' : 'Rejected',
          by: c.userId,
          byName: c.displayName,
          role: c.role,
          at: new Date(),
          note: reason || '',
          fromStatus: 'Pending',
          toStatus: approve ? 'Approved' : 'Rejected',
        },
      },
    },
    { returnDocument: 'after' },
  );
  if (!upd) throw conflict('This request has already been decided or cancelled.');
  await audit(req, approve ? 'Leave approved' : 'Leave rejected', 'Leave', id, { reason });
  await notifyLeaveDecision({
    leaveId: upd._id,
    employeeId: upd.employeeId,
    leaveType: upd.type,
    from: upd.from,
    to: upd.to,
    approved: approve,
    reason,
    reviewerName: c.displayName,
    reviewerRole: c.role,
  });
  return upd.toObject();
}

/**
 * Cancellation: the requester may cancel a pending request, or an approved one
 * that has not started. HR may cancel an approved leave unless a locked payroll
 * already covers any of its dates.
 */
export async function cancelLeave(req: Request, id: string) {
  const c = ctx(req);
  const lv = await Leave.findById(id).lean();
  if (!lv) throw notFound('Leave request');
  const own = isSelf(c, lv.employeeId);
  if (!own && !isHR(c)) throw forbidden();
  if (lv.status === 'Approved') {
    if (own && !isHR(c) && lv.from <= todayIST()) throw unprocessable('Approved leave that has started can only be cancelled by HR.');
    const locked = await PayrollRun.findOne({ status: 'Locked', period: { $gte: lv.from.slice(0, 7), $lte: lv.to.slice(0, 7) } }).lean();
    if (locked) throw unprocessable(`Payroll for ${locked.period} is locked; this leave can no longer be cancelled. Use a payroll adjustment.`);
  } else if (lv.status !== 'Pending') throw conflict('Only pending or approved leave can be cancelled.');
  const upd = await Leave.findOneAndUpdate({ _id: id, status: lv.status }, { status: 'Cancelled', decidedAt: new Date() }, { returnDocument: 'after' });
  if (!upd) throw conflict('This request changed. Refresh and try again.');
  await audit(req, 'Leave cancelled', 'Leave', id, {});
  return upd.toObject();
}

export async function reconsiderLeave(req: Request, id: string, reason?: string) {
  const c = ctx(req);
  if (!isHR(c)) throw forbidden('Only HR admins can reconsider rejected leave requests.');
  const lv = await Leave.findById(id).lean();
  if (!lv) throw notFound('Leave request');
  if (isSelf(c, lv.employeeId)) throw forbidden('You cannot reconsider your own leave request.');
  if (lv.status !== 'Rejected') throw conflict('Only rejected leave requests can be reconsidered.');

  const now = new Date();
  const upd = await Leave.findOneAndUpdate(
    { _id: id, status: 'Rejected' },
    {
      status: 'Pending',
      $push: {
        history: {
          action: 'Reconsidered',
          by: c.userId,
          byName: c.displayName,
          role: c.role,
          at: now,
          note: reason || '',
          fromStatus: 'Rejected',
          toStatus: 'Pending',
        },
      },
    },
    { returnDocument: 'after' },
  );
  if (!upd) throw conflict('This leave request has already been updated.');
  await audit(req, 'Leave reconsidered', 'Leave', id, { reason: reason || '', previousReason: lv.decisionReason || '' });
  try {
    const { createNotification } = await import('./notifications.js');
    await createNotification({
      recipientEmployeeId: upd.employeeId,
      type: 'leave_decision',
      title: 'Leave Request Reopened for Review',
      message: `Your ${upd.type} leave request (${upd.from} to ${upd.to}) was reopened for review by ${c.displayName}.${reason ? ` Note: ${reason}` : ''}`,
      relatedEntity: 'Leave',
      relatedId: String(upd._id),
      actionUrl: '/leave',
      dedupeKey: `leave-reconsider:${upd._id}:${now.getTime()}`,
    });
  } catch {
    // Non-blocking notification
  }
  return upd.toObject();
}
