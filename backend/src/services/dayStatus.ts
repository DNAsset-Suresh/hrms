import type { Types } from 'mongoose';
import { Attendance, Leave } from '../models/index.js';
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

export async function dayInfos(employeeId: Types.ObjectId, from: string, to: string, cal: WorkCalendar, today: string): Promise<DayInfo[]> {
  const [leaves, att] = await Promise.all([
    Leave.find({ employeeId, status: 'Approved', from: { $lte: to }, to: { $gte: from } }).lean(),
    Attendance.find({ employeeId, date: { $gte: from, $lte: to } }).lean(),
  ]);
  const attMap = new Map(att.map((a) => [a.date, a]));
  const out: DayInfo[] = [];
  for (const d of eachDay(from, to)) {
    const lv = leaves.find((l) => l.from <= d && l.to >= d);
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
