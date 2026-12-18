import type { RequestHandler } from 'express';
import { and, desc, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import {
  attendanceCorrections,
  employeeProfileChangeRequests,
  employees,
  exits,
  expenses,
  leaves,
} from '../db/schema/index.js';
import { fromDbDate } from '../db/serialize.js';
import { ctx } from '../middleware/context.js';
import { directReportIds, isHR } from '../services/access.js';
import { parse, z } from '../validators/common.js';

/**
 * Unified inbox across leave, expenses, attendance corrections and resignations.
 * Only items the caller may decide are listed; the caller's own requests are
 * never included. Decisions go through each module's transition endpoint.
 *
 * GET /api/v1/approvals/
 */
export const getRoot: RequestHandler = async (req, res) => {
  const c = ctx(req);
  const db = getDb();
  const q = parse(z.object({ status: z.enum(['Pending', 'Decided']).default('Pending') }), req.query);
  if (c.role === 'employee') return res.json({ items: [] });

  let scopeIds: string[] | null = null;
  if (!isHR(c)) {
    scopeIds = await directReportIds(c);
    if (!scopeIds.length) return res.json({ items: [] });
  }

  const empScopeFor = <T extends { employeeId: any }>(col: T['employeeId']) => {
    if (isHR(c)) return c.employeeId ? ne(col, c.employeeId) : undefined;
    return inArray(col, scopeIds!);
  };

  const pending = q.status === 'Pending';
  const lim = 300;
  const [leaveRows, expenseRows, correctionRows, exitRows, profileChangeRows] = await Promise.all([
    db
      .select()
      .from(leaves)
      .where(and(empScopeFor(leaves.employeeId), pending ? eq(leaves.status, 'Pending') : inArray(leaves.status, ['Approved', 'Rejected'])))
      .orderBy(desc(leaves.updatedAt))
      .limit(lim),
    db
      .select()
      .from(expenses)
      .where(and(empScopeFor(expenses.employeeId), pending ? eq(expenses.status, 'Submitted') : inArray(expenses.status, ['Approved', 'Rejected', 'Paid'])))
      .orderBy(desc(expenses.updatedAt))
      .limit(lim),
    db
      .select()
      .from(attendanceCorrections)
      .where(and(empScopeFor(attendanceCorrections.employeeId), pending ? eq(attendanceCorrections.status, 'Pending') : inArray(attendanceCorrections.status, ['Approved', 'Rejected'])))
      .orderBy(desc(attendanceCorrections.updatedAt))
      .limit(lim),
    db
      .select()
      .from(exits)
      .where(
        and(
          empScopeFor(exits.employeeId),
          eq(exits.initiatedBy, 'Employee'),
          pending ? eq(exits.status, 'Submitted') : inArray(exits.status, ['Approved', 'Rejected', 'Settled']),
        ),
      )
      .orderBy(desc(exits.updatedAt))
      .limit(lim),
    isHR(c)
      ? db
          .select({
            req: employeeProfileChangeRequests,
            emp: { id: employees.id, code: employees.code, name: employees.name },
          })
          .from(employeeProfileChangeRequests)
          .innerJoin(employees, eq(employeeProfileChangeRequests.employeeId, employees.id))
          .where(
            and(
              c.employeeId ? ne(employees.id, c.employeeId) : undefined,
              pending
                ? eq(employeeProfileChangeRequests.status, 'Pending')
                : inArray(employeeProfileChangeRequests.status, ['Approved', 'Rejected']),
            ),
          )
      : Promise.resolve([]),
  ]);

  const empIds = Array.from(new Set([...leaveRows, ...expenseRows, ...correctionRows, ...exitRows].map((x) => x.employeeId)));
  const empRows = empIds.length
    ? await db.select({ id: employees.id, code: employees.code, name: employees.name }).from(employees).where(inArray(employees.id, empIds))
    : [];
  const emps = new Map(empRows.map((e) => [e.id, e]));
  const who = (id: string) => ({ id, code: emps.get(id)?.code, name: emps.get(id)?.name });

  const normalizedLeaves = leaveRows.map((l) => ({ ...l, from: fromDbDate(l.from), to: fromDbDate(l.to) }));
  const peerLeaves =
    pending && normalizedLeaves.length
      ? await db
          .select({
            id: leaves.id,
            employeeId: leaves.employeeId,
            from: leaves.from,
            to: leaves.to,
            empName: employees.name,
          })
          .from(leaves)
          .leftJoin(employees, eq(leaves.employeeId, employees.id))
          .where(
            and(
              empScopeFor(leaves.employeeId),
              inArray(leaves.status, ['Approved', 'Pending']),
              lte(leaves.from, normalizedLeaves.reduce((mx, l) => (l.to > mx ? l.to : mx), '')),
              gte(leaves.to, normalizedLeaves.reduce((mn, l) => (l.from < mn ? l.from : mn), '9999-12-31')),
            ),
          )
      : [];

  const profileChanges = profileChangeRows.map(({ req: r, emp }) => ({
    kind: 'profile_change',
    id: r.id,
    employeeId: emp.id,
    requester: { id: emp.id, code: emp.code, name: emp.name },
    summary: `Profile change: ${r.label} → ${r.requestedValue}`,
    detail: r.reason,
    status: r.status,
    submittedAt: r.requestedAt,
    decidedAt: r.decidedAt,
    decisionReason: r.decisionNote,
  }));

  const items = [
    ...normalizedLeaves.map((l) => {
      const overlaps = peerLeaves.filter(
        (p) => p.id !== l.id && p.employeeId !== l.employeeId && fromDbDate(p.from) <= l.to && fromDbDate(p.to) >= l.from,
      );
      const overlapNames = Array.from(new Set(overlaps.map((p) => p.empName).filter(Boolean) as string[]));
      return {
        kind: 'leave',
        id: l.id,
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
    ...expenseRows.map((x) => ({
      kind: 'expense',
      id: x.id,
      requester: who(x.employeeId),
      summary: `${x.category} · ₹${(x.amountPaise / 100).toLocaleString('en-IN')} · ${fromDbDate(x.date)}`,
      detail: x.description,
      warnings: x.warnings,
      status: x.status,
      submittedAt: x.createdAt,
      decidedAt: x.decidedAt,
      decisionReason: x.decisionReason,
    })),
    ...correctionRows.map((r) => ({
      kind: 'correction',
      id: r.id,
      requester: who(r.employeeId),
      summary: `${fromDbDate(r.date)} · ${r.inTime}–${r.outTime} · ${r.mode}`,
      detail: r.reason,
      status: r.status,
      submittedAt: r.createdAt,
      decidedAt: r.decidedAt,
      decisionReason: r.decisionReason,
    })),
    ...exitRows.map((x) => ({
      kind: 'resignation',
      id: x.id,
      requester: who(x.employeeId),
      summary: `Resignation · proposed last day ${fromDbDate(x.proposedLwd)}`,
      detail: x.reason,
      status: x.status,
      submittedAt: x.createdAt,
      decidedAt: x.decidedAt,
      decisionReason: x.decisionReason,
    })),
    ...profileChanges,
  ].sort((a, b) => +new Date(b.submittedAt) - +new Date(a.submittedAt));

  res.json({ items });
};
