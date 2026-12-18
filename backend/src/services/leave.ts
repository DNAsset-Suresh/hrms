import type { Request } from 'express';
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { employees, leaveHistory, leaves, leaveYearSplits, payrollRuns } from '../db/schema/index.js';
import { fromDbDate, withId } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { todayIST } from '../utils/dates.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { assertCanDecide, isHR, isSelf } from './access.js';
import { audit } from './audit.js';
import { loadCalendar, workingDays } from './calendar.js';
import { notifyLeaveDecision } from './notifications.js';
import { getSettings } from './settings.js';
import { withTxn } from './txn.js';

type LeaveType = 'CL' | 'SL' | 'EL' | 'LOP';

function formatLeaveRow(
  lv: typeof leaves.$inferSelect,
  splitRows: (typeof leaveYearSplits.$inferSelect)[] = [],
  histRows: (typeof leaveHistory.$inferSelect)[] = [],
) {
  return {
    ...withId(lv),
    from: fromDbDate(lv.from),
    to: fromDbDate(lv.to),
    split: splitRows.map((s) => ({ year: s.year, days: s.days })),
    history: histRows.map((h) => ({
      ...withId(h),
      by: h.byUserId,
    })),
  };
}

/**
 * Entitlement policy: per calendar year (Jan-Dec), no carry-forward unless HR
 * changes the policy. A request spanning two years is split by working days and
 * each part is checked against that year's balance. Pending and approved
 * requests both reserve balance.
 */
export async function balances(employeeId: string, year: number) {
  const db = getDb();
  const s = await getSettings();
  const ent: Record<string, number> = { CL: s.leave?.CL ?? 0, SL: s.leave?.SL ?? 0, EL: s.leave?.EL ?? 0 };
  const rows = await db
    .select({
      type: leaves.type,
      status: leaves.status,
      days: leaveYearSplits.days,
    })
    .from(leaveYearSplits)
    .innerJoin(leaves, eq(leaveYearSplits.leaveId, leaves.id))
    .where(and(eq(leaves.employeeId, employeeId), inArray(leaves.status, ['Pending', 'Approved']), eq(leaveYearSplits.year, year)));

  const out: Record<string, { entitlement: number | null; used: number; pending: number; balance: number | null }> = {};
  for (const t of ['CL', 'SL', 'EL', 'LOP'] as LeaveType[]) {
    let used = 0;
    let pending = 0;
    for (const r of rows) {
      if (r.type !== t) continue;
      if (r.status === 'Approved') used += r.days;
      else pending += r.days;
    }
    const e = t === 'LOP' ? null : ent[t];
    out[t] = { entitlement: e, used, pending, balance: e == null ? null : e - used - pending };
  }
  return out;
}

export async function applyLeave(
  req: Request,
  input: { type: LeaveType; from: string; to: string; halfDay?: boolean; reason: string },
  forEmployeeId?: string,
) {
  const c = ctx(req);
  const db = getDb();
  const employeeId = forEmployeeId ?? String(c.employeeId);
  if (!employeeId || employeeId === 'null') throw forbidden('No employee profile is linked to your account.');
  if (forEmployeeId && !isHR(c) && !isSelf(c, forEmployeeId)) throw forbidden();
  if (input.from > input.to) throw badRequest('The end date must be on or after the start date.');
  if (input.halfDay && input.from !== input.to) throw badRequest('A half-day leave must start and end on the same date.');
  const [emp] = await db.select().from(employees).where(eq(employees.id, employeeId)).limit(1);
  if (!emp || emp.status === 'Exited') throw notFound('Employee');
  if (input.from < fromDbDate(emp.doj)) throw badRequest('Leave cannot start before the joining date.');
  const empLwd = fromDbDate(emp.lwd);
  if (empLwd && input.to > empLwd) throw badRequest('Leave cannot extend beyond the last working day.');
  const s = await getSettings();
  const cal = await loadCalendar(input.from, input.to, s.weekendDays);
  const wd = workingDays(cal, input.from, input.to);
  if (!wd.length) throw unprocessable('These dates contain no working days (weekends and holidays are excluded).');
  const perDay = input.halfDay ? 0.5 : 1;
  const split = new Map<number, number>();
  for (const d of wd) split.set(+d.slice(0, 4), (split.get(+d.slice(0, 4)) || 0) + perDay);
  const days = wd.length * perDay;

  return withTxn(async (tx) => {
    // Serialize concurrent leave applications for the same employee using row lock.
    await tx.execute(sql`SELECT id FROM employees WHERE id = ${employeeId} FOR UPDATE`);
    const [overlap] = await tx
      .select()
      .from(leaves)
      .where(and(eq(leaves.employeeId, employeeId), inArray(leaves.status, ['Pending', 'Approved']), lte(leaves.from, input.to), gte(leaves.to, input.from)))
      .limit(1);
    if (overlap) {
      throw conflict(`These dates overlap an existing ${overlap.status.toLowerCase()} leave (${fromDbDate(overlap.from)} to ${fromDbDate(overlap.to)}).`);
    }
    if (input.type !== 'LOP') {
      for (const [year, need] of split) {
        const ent = (s.leave as any)?.[input.type] ?? 0;
        const [{ reserved }] = await tx
          .select({ reserved: sql<number>`coalesce(sum(${leaveYearSplits.days}), 0)::float8` })
          .from(leaveYearSplits)
          .innerJoin(leaves, eq(leaveYearSplits.leaveId, leaves.id))
          .where(
            and(
              eq(leaves.employeeId, employeeId),
              eq(leaves.type, input.type),
              inArray(leaves.status, ['Pending', 'Approved']),
              eq(leaveYearSplits.year, year),
            ),
          );
        if (reserved + need > ent) {
          throw unprocessable(`Not enough ${input.type} balance for ${year}: ${Math.max(0, ent - reserved)} day(s) available, ${need} requested.`);
        }
      }
    }
    const [lv] = await tx
      .insert(leaves)
      .values({
        employeeId,
        type: input.type,
        from: input.from,
        to: input.to,
        halfDay: !!input.halfDay,
        days,
        reason: input.reason,
        status: 'Pending',
      })
      .returning();

    const splitValues = [...split].map(([year, d]) => ({ leaveId: lv.id, year, days: d }));
    const insertedSplits = splitValues.length ? await tx.insert(leaveYearSplits).values(splitValues).returning() : [];
    await audit(req, 'Leave requested', 'Leave', lv.id, { type: input.type, from: input.from, to: input.to, days }, tx);
    return formatLeaveRow(lv, insertedSplits, []);
  });
}

export async function decideLeave(req: Request, id: string, approve: boolean, reason?: string) {
  const c = ctx(req);
  const db = getDb();
  const [lv] = await db.select().from(leaves).where(eq(leaves.id, id)).limit(1);
  if (!lv) throw notFound('Leave request');
  await assertCanDecide(c, lv.employeeId);
  if (!approve && !reason) throw badRequest('Give a reason when rejecting.');

  const result = await withTxn(async (tx) => {
    const now = new Date();
    const toStatus = approve ? 'Approved' : 'Rejected';
    const [upd] = await tx
      .update(leaves)
      .set({
        status: toStatus,
        reviewerId: c.userId,
        decidedAt: now,
        decisionReason: reason || '',
        updatedAt: now,
      })
      .where(and(eq(leaves.id, id), eq(leaves.status, 'Pending')))
      .returning();
    if (!upd) throw conflict('This request has already been decided or cancelled.');

    await tx.insert(leaveHistory).values({
      leaveId: upd.id,
      action: toStatus,
      byUserId: c.userId,
      byName: c.displayName,
      role: c.role,
      at: now,
      note: reason || '',
      fromStatus: 'Pending',
      toStatus,
    });
    const [splits, hist] = await Promise.all([
      tx.select().from(leaveYearSplits).where(eq(leaveYearSplits.leaveId, upd.id)),
      tx.select().from(leaveHistory).where(eq(leaveHistory.leaveId, upd.id)),
    ]);
    await audit(req, approve ? 'Leave approved' : 'Leave rejected', 'Leave', id, { reason }, tx);
    return formatLeaveRow(upd, splits, hist);
  });

  await notifyLeaveDecision({
    leaveId: result.id,
    employeeId: result.employeeId,
    leaveType: result.type,
    from: result.from,
    to: result.to,
    approved: approve,
    reason,
    reviewerName: c.displayName,
    reviewerRole: c.role,
  });
  return result;
}

/**
 * Cancellation: the requester may cancel a pending request, or an approved one
 * that has not started. HR may cancel an approved leave unless a locked payroll
 * already covers any of its dates.
 */
export async function cancelLeave(req: Request, id: string) {
  const c = ctx(req);
  const db = getDb();
  const [lv] = await db.select().from(leaves).where(eq(leaves.id, id)).limit(1);
  if (!lv) throw notFound('Leave request');
  const own = isSelf(c, lv.employeeId);
  if (!own && !isHR(c)) throw forbidden();
  const lvFrom = fromDbDate(lv.from);
  const lvTo = fromDbDate(lv.to);
  if (lv.status === 'Approved') {
    if (own && !isHR(c) && lvFrom <= todayIST()) throw unprocessable('Approved leave that has started can only be cancelled by HR.');
    const [locked] = await db
      .select({ period: payrollRuns.period })
      .from(payrollRuns)
      .where(and(eq(payrollRuns.status, 'Locked'), gte(payrollRuns.period, lvFrom.slice(0, 7)), lte(payrollRuns.period, lvTo.slice(0, 7))))
      .limit(1);
    if (locked) throw unprocessable(`Payroll for ${locked.period} is locked; this leave can no longer be cancelled. Use a payroll adjustment.`);
  } else if (lv.status !== 'Pending') {
    throw conflict('Only pending or approved leave can be cancelled.');
  }

  const [upd] = await db
    .update(leaves)
    .set({ status: 'Cancelled', decidedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(leaves.id, id), eq(leaves.status, lv.status)))
    .returning();
  if (!upd) throw conflict('This request changed. Refresh and try again.');
  const [splits, hist] = await Promise.all([
    db.select().from(leaveYearSplits).where(eq(leaveYearSplits.leaveId, upd.id)),
    db.select().from(leaveHistory).where(eq(leaveHistory.leaveId, upd.id)),
  ]);
  await audit(req, 'Leave cancelled', 'Leave', id, {});
  return formatLeaveRow(upd, splits, hist);
}

export async function reconsiderLeave(req: Request, id: string, reason?: string) {
  const c = ctx(req);
  const db = getDb();
  if (!isHR(c)) throw forbidden('Only HR admins can reconsider rejected leave requests.');
  const [lv] = await db.select().from(leaves).where(eq(leaves.id, id)).limit(1);
  if (!lv) throw notFound('Leave request');
  if (isSelf(c, lv.employeeId)) throw forbidden('You cannot reconsider your own leave request.');
  if (lv.status !== 'Rejected') throw conflict('Only rejected leave requests can be reconsidered.');

  const now = new Date();
  const result = await withTxn(async (tx) => {
    const [upd] = await tx
      .update(leaves)
      .set({ status: 'Pending', updatedAt: now })
      .where(and(eq(leaves.id, id), eq(leaves.status, 'Rejected')))
      .returning();
    if (!upd) throw conflict('This leave request has already been updated.');
    await tx.insert(leaveHistory).values({
      leaveId: upd.id,
      action: 'Reconsidered',
      byUserId: c.userId,
      byName: c.displayName,
      role: c.role,
      at: now,
      note: reason || '',
      fromStatus: 'Rejected',
      toStatus: 'Pending',
    });
    const [splits, hist] = await Promise.all([
      tx.select().from(leaveYearSplits).where(eq(leaveYearSplits.leaveId, upd.id)),
      tx.select().from(leaveHistory).where(eq(leaveHistory.leaveId, upd.id)),
    ]);
    await audit(req, 'Leave reconsidered', 'Leave', id, { reason: reason || '', previousReason: lv.decisionReason || '' }, tx);
    return formatLeaveRow(upd, splits, hist);
  });

  try {
    const { createNotification } = await import('./notifications.js');
    await createNotification({
      recipientEmployeeId: result.employeeId,
      type: 'leave_decision',
      title: 'Leave Request Reopened for Review',
      message: `Your ${result.type} leave request (${result.from} to ${result.to}) was reopened for review by ${c.displayName}.${reason ? ` Note: ${reason}` : ''}`,
      relatedEntity: 'Leave',
      relatedId: result.id,
      actionUrl: '/leave',
      dedupeKey: `leave-reconsider:${result.id}:${now.getTime()}`,
    });
  } catch {
    // Non-blocking notification
  }
  return result;
}
