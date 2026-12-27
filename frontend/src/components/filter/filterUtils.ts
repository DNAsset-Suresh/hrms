import { todayIST } from '../../services/format';

export type DatePreset = '' | 'today' | 'yesterday' | 'week' | 'month' | 'year' | 'custom';
export type AmountOp = 'between' | 'gt' | 'lt';

export type FilterValue = {
  datePreset?: DatePreset;
  dateFrom?: string;
  dateTo?: string;
  tags?: string[];
  statuses?: string[];
  amountOp?: AmountOp;
  amountMin?: string;
  amountMax?: string;
};

export type FilterOption = { value: string; label: string };
export type FilterCategoryKey = 'date' | 'tag' | 'status' | 'amount';

function shiftDays(iso: string, delta: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function resolveDateRange(value: FilterValue): { from: string; to: string } {
  const today = todayIST();
  switch (value.datePreset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const yesterday = shiftDays(today, -1);
      return { from: yesterday, to: yesterday };
    }
    case 'week':
      return { from: shiftDays(today, -6), to: today };
    case 'month':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case 'custom':
    default:
      return { from: value.dateFrom ?? '', to: value.dateTo ?? '' };
  }
}

export function matchesDateRange(dateStr: string | undefined, value: FilterValue): boolean {
  const { from, to } = resolveDateRange(value);
  if (!from && !to) return true;
  if (!dateStr) return false;
  const isoDay = dateStr.slice(0, 10);
  if (from && isoDay < from) return false;
  if (to && isoDay > to) return false;
  return true;
}

export function matchesAmount(numVal: number | undefined, value: FilterValue): boolean {
  const op = value.amountOp ?? 'between';
  const hasMin = value.amountMin !== undefined && value.amountMin !== '';
  const hasMax = value.amountMax !== undefined && value.amountMax !== '';
  if (!hasMin && !hasMax) return true;
  if (numVal === undefined || Number.isNaN(numVal)) return false;
  const min = hasMin ? Number(value.amountMin) : null;
  const max = hasMax ? Number(value.amountMax) : null;
  if (op === 'gt' && min !== null) return numVal > min;
  if (op === 'lt' && max !== null) return numVal < max;
  if (min !== null && numVal < min) return false;
  if (max !== null && numVal > max) return false;
  return true;
}

export function countActiveFilters(value: FilterValue): number {
  let count = 0;
  if (value.datePreset || value.dateFrom || value.dateTo) count += 1;
  if (value.tags?.length) count += value.tags.length;
  if (value.statuses?.length) count += value.statuses.length;
  if (value.amountMin || value.amountMax) count += 1;
  return count;
}

export function categoryHasSelection(category: FilterCategoryKey, value: FilterValue): boolean {
  if (category === 'date') return Boolean(value.datePreset || value.dateFrom || value.dateTo);
  if (category === 'tag') return Boolean(value.tags?.length);
  if (category === 'status') return Boolean(value.statuses?.length);
  return Boolean(value.amountMin || value.amountMax);
}

export function toggleFilterSelection(
  current: readonly string[] | undefined,
  val: string,
  multi = true,
): string[] {
  const list = current ? [...current] : [];
  if (!multi) return list.includes(val) ? [] : [val];
  return list.includes(val) ? list.filter((x) => x !== val) : [...list, val];
}

export function validateFilterDraft(draft: FilterValue): string | null {
  if (draft.datePreset === 'custom' && !draft.dateFrom && !draft.dateTo) {
    return 'Choose a From or To date for the custom range.';
  }
  if (draft.datePreset === 'custom' && draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo) {
    return 'From date must be before or equal to To date.';
  }
  const op = draft.amountOp ?? 'between';
  const minVal = draft.amountMin !== undefined && draft.amountMin !== '' ? Number(draft.amountMin) : null;
  const maxVal = draft.amountMax !== undefined && draft.amountMax !== '' ? Number(draft.amountMax) : null;
  if ((minVal !== null && Number.isNaN(minVal)) || (maxVal !== null && Number.isNaN(maxVal))) {
    return 'Enter valid numeric amounts.';
  }
  if (op === 'between' && minVal !== null && maxVal !== null && minVal > maxVal) {
    return 'Minimum amount cannot exceed maximum amount.';
  }
  return null;
}
