import type { RequestHandler } from 'express';
import { ctx } from '../middleware/context.js';
import { AttendanceCorrection, Employee, Exit, Expense, Leave } from '../models/index.js';
import { directReportIds, isHR } from '../services/access.js';
import { parse, z } from '../validators/common.js';

/**
 * Unified inbox across leave, expenses, attendance corrections and resignations.
 * Only items the caller may decide are listed; the caller's own requests are
 * never included. Decisions go through each module's transition endpoint.

 * GET /api/v1/approvals/
 */
export const getRoot: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const q = parse(z.object({ status: z.enum(['Pending', 'Decided']).default('Pending') }), req.query);
  if (c.role === 'employee') return res.json({ items: [] });
  let scope: any;
  if (isHR(c)) scope = c.employeeId ? { $ne: c.employeeId } : { $exists: true };
  else scope = { $in: await directReportIds(c) };
  const pending = q.status === 'Pending';
  const lim = 300;
  const [leaves, expenses, corrections, exits, profileChangeEmps] = await Promise.all([
    Leave.find({ employeeId: scope, status: pending ? 'Pending' : { $in: ['Approved', 'Rejected'] } }).sort({ updatedAt: -1 }).limit(lim).lean(),
    Expense.find({ employeeId: scope, status: pending ? 'Submitted' : { $in: ['Approved', 'Rejected', 'Paid'] } }).sort({ updatedAt: -1 }).limit(lim).lean(),
    AttendanceCorrection.find({ employeeId: scope, status: pending ? 'Pending' : { $in: ['Approved', 'Rejected'] } }).sort({ updatedAt: -1 }).limit(lim).lean(),
    Exit.find({ employeeId: scope, initiatedBy: 'Employee', status: pending ? 'Submitted' : { $in: ['Approved', 'Rejected', 'Settled'] } }).sort({ updatedAt: -1 }).limit(lim).lean(),
    isHR(c)
      ? Employee.find(
          { _id: scope, 'profileChangeRequests.status': pending ? 'Pending' : { $in: ['Approved', 'Rejected'] } },
          { code: 1, name: 1, profileChangeRequests: 1 },
        ).lean()
      : Promise.resolve([]),
  ]);
  const empIds = [...leaves, ...expenses, ...corrections, ...exits].map((x: any) => x.employeeId);
  const emps = new Map((await Employee.find({ _id: { $in: empIds } }, { code: 1, name: 1 }).lean()).map((e) => [String(e._id), e]));
  const who = (id: unknown) => ({ id: String(id), code: emps.get(String(id))?.code, name: emps.get(String(id))?.name });
  const peerLeaves = pending && leaves.length
    ? await Leave.find({
        employeeId: scope,
        status: { $in: ['Approved', 'Pending'] },
        from: { $lte: leaves.reduce((mx: string, l: any) => (l.to > mx ? l.to : mx), '') },
        to: { $gte: leaves.reduce((mn: string, l: any) => (l.from < mn ? l.from : mn), '9999-12-31') },
      })
        .populate('employeeId', 'name')
        .lean()
    : [];
  const profileChanges = (profileChangeEmps as any[]).flatMap((emp) =>
    (emp.profileChangeRequests || [])
      .filter((r: any) => (pending ? r.status === 'Pending' : r.status !== 'Pending'))
      .map((r: any) => ({
        kind: 'profile_change',
        id: String(r._id),
        employeeId: String(emp._id),
        requester: { id: String(emp._id), code: emp.code, name: emp.name },
        summary: `Profile change: ${r.label} → ${r.requestedValue}`,
        detail: r.reason,
        status: r.status,
        submittedAt: r.requestedAt,
        decidedAt: r.decidedAt,
        decisionReason: r.decisionNote,
      })),
  );
  const items = [
    ...leaves.map((l: any) => {
      const overlaps = peerLeaves.filter(
        (p: any) =>
          String(p._id) !== String(l._id) &&
          String(p.employeeId?._id ?? p.employeeId) !== String(l.employeeId) &&
          p.from <= l.to &&
          p.to >= l.from,
      );
      const overlapNames = Array.from(new Set(overlaps.map((p: any) => p.employeeId?.name).filter(Boolean)));
      return {
        kind: 'leave',
        id: String(l._id),
        requester: who(l.employeeId),
        summary: `${l.type} · ${l.days} day(s) · ${l.from} to ${l.to}`,
        detail: l.reason,
        warnings: overlapNames.length ? [`Overlaps with ${overlapNames.join(', ')}`] : undefined,
        status: l.status,
        submittedAt: l.createdAt,
        decidedAt: l.decidedAt,
        decisionReason: l.decisionReason,
      };
    }),
    ...expenses.map((x) => ({ kind: 'expense', id: String(x._id), requester: who(x.employeeId), summary: `${x.category} · ₹${(x.amountPaise / 100).toLocaleString('en-IN')} · ${x.date}`, detail: x.description, warnings: x.warnings, status: x.status, submittedAt: x.createdAt, decidedAt: x.decidedAt, decisionReason: x.decisionReason })),
    ...corrections.map((r) => ({ kind: 'correction', id: String(r._id), requester: who(r.employeeId), summary: `${r.date} · ${r.inTime}–${r.outTime} · ${r.mode}`, detail: r.reason, status: r.status, submittedAt: r.createdAt, decidedAt: r.decidedAt, decisionReason: r.decisionReason })),
    ...exits.map((x) => ({ kind: 'resignation', id: String(x._id), requester: who(x.employeeId), summary: `Resignation · proposed last day ${x.proposedLwd}`, detail: x.reason, status: x.status, submittedAt: x.createdAt, decidedAt: x.decidedAt, decisionReason: x.decisionReason })),
    ...profileChanges,
  ].sort((a: any, b: any) => +new Date(b.submittedAt) - +new Date(a.submittedAt));
  res.json({ items });
};
