import { inArray } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { salaryRevisions } from '../db/schema/index.js';
import { fromDbDate } from '../db/serialize.js';

export type Rev = { effectiveFrom: string; ctcPaise: number; previousCtcPaise: number };

/**
 * Annual CTC effective on a date. Revisions form a chain; a revision with a
 * future effective date never changes pay before that date.
 */
export function ctcAt(baseCtcPaise: number, revs: Rev[], date: string) {
  const sorted = [...revs].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  let cur: number | null = null;
  for (const r of sorted) if (r.effectiveFrom <= date) cur = r.ctcPaise;
  if (cur !== null) return cur;
  return sorted.length ? sorted[0].previousCtcPaise : baseCtcPaise;
}

export async function revisionsByEmployee(ids: string[]) {
  if (!ids.length) return new Map<string, Rev[]>();
  const db = getDb();
  const revs = await db
    .select({
      employeeId: salaryRevisions.employeeId,
      effectiveFrom: salaryRevisions.effectiveFrom,
      ctcPaise: salaryRevisions.ctcPaise,
      previousCtcPaise: salaryRevisions.previousCtcPaise,
    })
    .from(salaryRevisions)
    .where(inArray(salaryRevisions.employeeId, ids));
  const map = new Map<string, Rev[]>();
  for (const r of revs) {
    const k = String(r.employeeId);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push({
      effectiveFrom: fromDbDate(r.effectiveFrom),
      ctcPaise: r.ctcPaise,
      previousCtcPaise: r.previousCtcPaise,
    });
  }
  return map;
}
