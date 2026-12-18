import type { Types } from 'mongoose';
import { SalaryRevision } from '../models/index.js';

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

export async function revisionsByEmployee(ids: Types.ObjectId[]) {
  const revs = await SalaryRevision.find({ employeeId: { $in: ids } }, { employeeId: 1, effectiveFrom: 1, ctcPaise: 1, previousCtcPaise: 1 }).lean();
  const map = new Map<string, Rev[]>();
  for (const r of revs) {
    const k = String(r.employeeId);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push({ effectiveFrom: r.effectiveFrom!, ctcPaise: r.ctcPaise, previousCtcPaise: r.previousCtcPaise });
  }
  return map;
}
