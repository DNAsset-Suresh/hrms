import { Holiday } from '../models/index.js';
import { eachDay, weekday } from '../utils/dates.js';

export type WorkCalendar = { weekend: Set<number>; holidays: Set<string> };

export async function loadCalendar(from: string, to: string, weekendDays: number[]): Promise<WorkCalendar> {
  const hs = await Holiday.find({ date: { $gte: from, $lte: to }, optional: { $ne: true } }).lean();
  return { weekend: new Set(weekendDays), holidays: new Set(hs.map((h) => h.date)) };
}
export const isWorkingDay = (cal: WorkCalendar, d: string) => !cal.weekend.has(weekday(d)) && !cal.holidays.has(d);
export function workingDays(cal: WorkCalendar, from: string, to: string) {
  const out: string[] = [];
  for (const d of eachDay(from, to)) if (isWorkingDay(cal, d)) out.push(d);
  return out;
}
