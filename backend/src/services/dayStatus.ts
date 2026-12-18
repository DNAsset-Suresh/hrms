import { and, eq, gte, lte } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { attendances, leaves } from '../db/schema/index.js';
import { fromDbDate } from '../db/serialize.js';
import { isWorkingDay, type WorkCalendar } from './calendar.js';
import { eachDay } from '../utils/dates.js';

/**
 * Per-date loss-of-pay with a single precedence order, so leave and attendance
 * can never both count the same day:
 *   1. outside employment window -> not payable (handled by caller)
 *   2. approved leave covering the date (LOP leave = unpaid; CL/SL/EL = paid)
 *   3. weekend or holiday -> paid
 *   4. attendance record: Present = paid, Half-day = 0.5 LOP, Absent = 1 LOP
 *   5. no record on a past working day -> paid, but reported as "missing" warning
 */
export type DayInfo = { date: string; lop: number; kind: 'leave' | 'leave-lop' | 'off' | 'present' | 'half' | 'absent' | 'missing' | 'future' };

export async function dayInfos(employeeId: string, from: string, to: string, cal: WorkCalendar, today: string): Promise<DayInfo[]> {
  const db = getDb();
  const [leaveRows, att] = await Promise.all([
    db
      .select()
      .from(leaves)
      .where(and(eq(leaves.employeeId, employeeId), eq(leaves.status, 'Approved'), lte(leaves.from, to), gte(leaves.to, from))),
    db
      .select()
      .from(attendances)
      .where(and(eq(attendances.employeeId, employeeId), gte(attendances.date, from), lte(attendances.date, to))),
  ]);
  const attMap = new Map(att.map((a) => [fromDbDate(a.date), a]));
  const normalizedLeaves = leaveRows.map((l) => ({ ...l, from: fromDbDate(l.from), to: fromDbDate(l.to) }));
  const out: DayInfo[] = [];
  for (const d of eachDay(from, to)) {
    const lv = normalizedLeaves.find((l) => l.from <= d && l.to >= d);
    const working = isWorkingDay(cal, d);
    if (lv && working) {
      const portion = lv.halfDay ? 0.5 : 1;
      if (lv.type === 'LOP') out.push({ date: d, lop: portion, kind: 'leave-lop' });
      else out.push({ date: d, lop: 0, kind: 'leave' });
      continue;
    }
    if (!working) {
      out.push({ date: d, lop: 0, kind: 'off' });
      continue;
    }
    const a = attMap.get(d);
    if (a) {
      if (a.status === 'Absent') out.push({ date: d, lop: 1, kind: 'absent' });
      else if (a.status === 'Half-day') out.push({ date: d, lop: 0.5, kind: 'half' });
      else out.push({ date: d, lop: 0, kind: 'present' });
      continue;
    }
    out.push({ date: d, lop: 0, kind: d < today ? 'missing' : 'future' });
  }
  return out;
}
