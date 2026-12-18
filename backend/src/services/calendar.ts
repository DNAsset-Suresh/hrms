import { and, gte, lte, ne } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { holidays } from '../db/schema/index.js';
import { fromDbDate } from '../db/serialize.js';
import { eachDay, weekday } from '../utils/dates.js';

export type WorkCalendar = { weekend: Set<number>; holidays: Set<string> };

export async function loadCalendar(from: string, to: string, weekendDays: number[]): Promise<WorkCalendar> {
  const db = getDb();
  const hs = await db
    .select({ date: holidays.date })
    .from(holidays)
    .where(and(gte(holidays.date, from), lte(holidays.date, to), ne(holidays.optional, true)));
  return { weekend: new Set(weekendDays), holidays: new Set(hs.map((h) => fromDbDate(h.date))) };
}

export const isWorkingDay = (cal: WorkCalendar, d: string) => !cal.weekend.has(weekday(d)) && !cal.holidays.has(d);

export function workingDays(cal: WorkCalendar, from: string, to: string) {
  const out: string[] = [];
  for (const d of eachDay(from, to)) if (isWorkingDay(cal, d)) out.push(d);
  return out;
}
