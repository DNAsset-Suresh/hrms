import { useEffect, useRef, useState, type ReactNode } from 'react';
import { todayIST } from '../services/format';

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

export type AddFilterProps = {
  search?: { value: string; onChange: (v: string) => void; placeholder?: string; ariaLabel?: string };
  sort?: { options: FilterOption[]; value: string; onChange: (v: string) => void };
  date?: { label?: string };
  tag?: { label?: string; options: FilterOption[]; multi?: boolean };
  status?: { label?: string; options: FilterOption[]; multi?: boolean };
  amount?: { label?: string; unit?: string };
  value: FilterValue;
  onApply: (next: FilterValue) => void;
  onClear?: () => void;
  resultCount?: number;
  extra?: ReactNode;
};

type CatKey = 'date' | 'tag' | 'status' | 'amount';

function shiftDays(iso: string, delta: number) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export function resolveDateRange(v: FilterValue): { from: string; to: string } {
  const today = todayIST();
  switch (v.datePreset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const y = shiftDays(today, -1);
      return { from: y, to: y };
    }
    case 'week':
      return { from: shiftDays(today, -6), to: today };
    case 'month':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case 'custom':
      return { from: v.dateFrom || '', to: v.dateTo || '' };
    default:
      return { from: v.dateFrom || '', to: v.dateTo || '' };
  }
}

export function matchesDateRange(dateStr: string | undefined, v: FilterValue): boolean {
  const { from, to } = resolveDateRange(v);
  if (!from && !to) return true;
  if (!dateStr) return false;
  const d = dateStr.slice(0, 10);
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

export function matchesAmount(numVal: number | undefined, v: FilterValue): boolean {
  const op = v.amountOp || 'between';
  const hasMin = v.amountMin !== undefined && v.amountMin !== '';
  const hasMax = v.amountMax !== undefined && v.amountMax !== '';
  if (!hasMin && !hasMax) return true;
  if (numVal === undefined || Number.isNaN(numVal)) return false;
  const min = hasMin ? Number(v.amountMin) : null;
  const max = hasMax ? Number(v.amountMax) : null;
  if (op === 'gt' && min !== null) return numVal > min;
  if (op === 'lt' && max !== null) return numVal < max;
  if (min !== null && numVal < min) return false;
  if (max !== null && numVal > max) return false;
  return true;
}

function countActive(v: FilterValue) {
  let n = 0;
  if (v.datePreset || v.dateFrom || v.dateTo) n += 1;
  if (v.tags?.length) n += v.tags.length;
  if (v.statuses?.length) n += v.statuses.length;
  if (v.amountMin || v.amountMax) n += 1;
  return n;
}

const SearchIc = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </svg>
);
const FunnelIc = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
  </svg>
);
const SortIc = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m3 16 4 4 4-4" />
    <path d="M7 20V4" />
    <path d="m21 8-4-4-4 4" />
    <path d="M17 4v16" />
  </svg>
);
const CalIc = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);
const TagIc = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z" />
    <path d="M7 7h.01" />
  </svg>
);
const StatusIc = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="9" y1="15" x2="15" y2="15" />
    <line x1="9" y1="11" x2="12" y2="11" />
  </svg>
);
const AmountIc = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 3h12" />
    <path d="M6 8h12" />
    <path d="m6 13 8.5 8" />
    <path d="M6 13h3" />
    <path d="M9 13c6.667 0 6.667-10 0-10" />
  </svg>
);

export function AddFilterBar({
  search,
  sort,
  date,
  tag,
  status,
  amount,
  value,
  onApply,
  onClear,
  resultCount,
  extra,
}: AddFilterProps) {
  const [open, setOpen] = useState(false);
  const availableCats: { key: CatKey; label: string; icon: ReactNode }[] = [
    ...(date ? [{ key: 'date' as const, label: date.label || 'Date', icon: <CalIc /> }] : []),
    ...(tag && tag.options.length > 0 ? [{ key: 'tag' as const, label: tag.label || 'Tag', icon: <TagIc /> }] : []),
    ...(status && status.options.length > 0 ? [{ key: 'status' as const, label: status.label || 'Status', icon: <StatusIc /> }] : []),
    ...(amount ? [{ key: 'amount' as const, label: amount.label || 'Amount', icon: <AmountIc /> }] : []),
  ];
  const [activeCat, setActiveCat] = useState<CatKey>(() => availableCats[0]?.key || 'date');
  const [draft, setDraft] = useState<FilterValue>(value);
  const [err, setErr] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setDraft(value);
      setErr('');
      if (!availableCats.some((c) => c.key === activeCat) && availableCats[0]) {
        setActiveCat(availableCats[0].key);
      }
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeCount = countActive(value);

  const toggleArr = (arr: string[] | undefined, val: string, multi = true) => {
    const cur = arr || [];
    if (!multi) return cur.includes(val) ? [] : [val];
    return cur.includes(val) ? cur.filter((x) => x !== val) : [...cur, val];
  };

  const handleApply = () => {
    setErr('');
    if (draft.datePreset === 'custom' && !draft.dateFrom && !draft.dateTo) {
      setErr('Choose a From or To date for the custom range.');
      return;
    }
    if (draft.datePreset === 'custom' && draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo) {
      setErr('From date must be before or equal to To date.');
      return;
    }
    const op = draft.amountOp || 'between';
    const minN = draft.amountMin !== undefined && draft.amountMin !== '' ? Number(draft.amountMin) : null;
    const maxN = draft.amountMax !== undefined && draft.amountMax !== '' ? Number(draft.amountMax) : null;
    if ((minN !== null && Number.isNaN(minN)) || (maxN !== null && Number.isNaN(maxN))) {
      setErr('Enter valid numeric amounts.');
      return;
    }
    if (op === 'between' && minN !== null && maxN !== null && minN > maxN) {
      setErr('Minimum amount cannot exceed maximum amount.');
      return;
    }
    onApply(draft);
    setOpen(false);
  };

  const handleClearAll = () => {
    const empty: FilterValue = {};
    setDraft(empty);
    setErr('');
    onApply(empty);
    onClear?.();
    setOpen(false);
  };

  const catHasSelection = (k: CatKey, src: FilterValue) => {
    if (k === 'date') return !!(src.datePreset || src.dateFrom || src.dateTo);
    if (k === 'tag') return !!src.tags?.length;
    if (k === 'status') return !!src.statuses?.length;
    if (k === 'amount') return !!(src.amountMin || src.amountMax);
    return false;
  };

  return (
    <div className="af-root" ref={wrapRef}>
      <div className="af-toolbar">
        {search && (
          <div className="af-search">
            <SearchIc />
            <input
              type="search"
              placeholder={search.placeholder || 'Search…'}
              aria-label={search.ariaLabel || 'Search'}
              value={search.value}
              onChange={(e) => search.onChange(e.target.value)}
            />
          </div>
        )}

        {availableCats.length > 0 && (
          <div className="af-btn-wrap">
            <button
              type="button"
              className={`af-trigger ${open || activeCount > 0 ? 'is-active' : ''}`}
              aria-expanded={open}
              aria-haspopup="dialog"
              onClick={() => setOpen((o) => !o)}
            >
              <FunnelIc />
              <span>Filter</span>
              {activeCount > 0 && <span className="af-count">{activeCount}</span>}
            </button>

            {open && (
              <div className="af-popup" role="dialog" aria-label="Add Filter">
                <div className="af-pop-head">
                  <h4>Add Filter</h4>
                  {activeCount > 0 && <span className="sm muted">{activeCount} active</span>}
                </div>

                <div className="af-cat-grid">
                  {availableCats.map((c) => {
                    const isSelected = activeCat === c.key;
                    const hasVal = catHasSelection(c.key, draft);
                    return (
                      <button
                        key={c.key}
                        type="button"
                        className={`af-cat-card ${isSelected ? 'is-selected' : ''} ${hasVal ? 'has-val' : ''}`}
                        onClick={() => {
                          setActiveCat(c.key);
                          setErr('');
                        }}
                      >
                        <span className="af-cat-ic">{c.icon}</span>
                        <span className="af-cat-lbl">{c.label}</span>
                        {hasVal && <span className="af-cat-dot" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>

                <div className="af-config">
                  {activeCat === 'date' && date && (
                    <div className="af-cfg-block">
                      <div className="af-chips af-chips-grid">
                        {(
                          [
                            ['today', 'Today'],
                            ['yesterday', 'Yesterday'],
                            ['week', 'This week'],
                            ['month', 'This month'],
                            ['year', 'This year'],
                            ['custom', 'Custom range'],
                          ] as [DatePreset, string][]
                        ).map(([p, lbl]) => (
                          <button
                            key={p}
                            type="button"
                            className={`af-chip ${draft.datePreset === p ? 'on' : ''}`}
                            onClick={() =>
                              setDraft((d) => ({
                                ...d,
                                datePreset: d.datePreset === p ? '' : p,
                                ...(p !== 'custom' ? { dateFrom: '', dateTo: '' } : {}),
                              }))
                            }
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                      {draft.datePreset === 'custom' && (
                        <div className="af-date-range">
                          <div className="fld">
                            <label htmlFor="af-d-from">From</label>
                            <input
                              id="af-d-from"
                              type="date"
                              value={draft.dateFrom || ''}
                              onChange={(e) => setDraft((d) => ({ ...d, dateFrom: e.target.value }))}
                            />
                          </div>
                          <div className="fld">
                            <label htmlFor="af-d-to">To</label>
                            <input
                              id="af-d-to"
                              type="date"
                              value={draft.dateTo || ''}
                              onChange={(e) => setDraft((d) => ({ ...d, dateTo: e.target.value }))}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {activeCat === 'tag' && tag && (
                    <div className="af-cfg-block">
                      <div className="af-chips">
                        {tag.options.map((o) => {
                          const on = draft.tags?.includes(o.value);
                          return (
                            <button
                              key={o.value}
                              type="button"
                              className={`af-chip ${on ? 'on' : ''}`}
                              onClick={() => setDraft((d) => ({ ...d, tags: toggleArr(d.tags, o.value, tag.multi !== false) }))}
                            >
                              {on && <span aria-hidden="true">✓ </span>}
                              {o.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {activeCat === 'status' && status && (
                    <div className="af-cfg-block">
                      <div className="af-chips">
                        {status.options.map((o) => {
                          const on = draft.statuses?.includes(o.value);
                          return (
                            <button
                              key={o.value}
                              type="button"
                              className={`af-chip ${on ? 'on' : ''}`}
                              onClick={() => setDraft((d) => ({ ...d, statuses: toggleArr(d.statuses, o.value, status.multi !== false) }))}
                            >
                              {on && <span aria-hidden="true">✓ </span>}
                              {o.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {activeCat === 'amount' && amount && (
                    <div className="af-cfg-block">
                      <div className="af-chips" style={{ marginBottom: 8 }}>
                        {(
                          [
                            ['between', 'Between'],
                            ['gt', 'Greater than (>)'],
                            ['lt', 'Less than (<)'],
                          ] as [AmountOp, string][]
                        ).map(([op, lbl]) => (
                          <button
                            key={op}
                            type="button"
                            className={`af-chip ${(draft.amountOp || 'between') === op ? 'on' : ''}`}
                            onClick={() => setDraft((d) => ({ ...d, amountOp: op }))}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                      <div className="af-date-range">
                        {(draft.amountOp || 'between') !== 'lt' && (
                          <div className="fld">
                            <label htmlFor="af-a-min">
                              {(draft.amountOp || 'between') === 'gt' ? 'Greater than' : 'Min'} {amount.unit ? `(${amount.unit})` : ''}
                            </label>
                            <input
                              id="af-a-min"
                              type="number"
                              inputMode="decimal"
                              placeholder="0"
                              value={draft.amountMin || ''}
                              onChange={(e) => setDraft((d) => ({ ...d, amountMin: e.target.value }))}
                            />
                          </div>
                        )}
                        {(draft.amountOp || 'between') !== 'gt' && (
                          <div className="fld">
                            <label htmlFor="af-a-max">
                              {(draft.amountOp || 'between') === 'lt' ? 'Less than' : 'Max'} {amount.unit ? `(${amount.unit})` : ''}
                            </label>
                            <input
                              id="af-a-max"
                              type="number"
                              inputMode="decimal"
                              placeholder="Any"
                              value={draft.amountMax || ''}
                              onChange={(e) => setDraft((d) => ({ ...d, amountMax: e.target.value }))}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {err && <div className="form-err" role="alert">{err}</div>}

                <div className="af-pop-foot">
                  <button type="button" className="btn sm ghost" onClick={handleClearAll}>
                    Clear All
                  </button>
                  <div className="row">
                    <button type="button" className="btn sm" onClick={() => setOpen(false)}>
                      Cancel
                    </button>
                    <button type="button" className="btn sm primary" onClick={handleApply}>
                      Apply Filters
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {sort && (
          <label className="af-sort">
            <SortIc />
            <select aria-label="Sort by" value={sort.value} onChange={(e) => sort.onChange(e.target.value)}>
              {sort.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
        )}

        {extra}

        {typeof resultCount === 'number' && (
          <span className="sm muted" style={{ marginLeft: 'auto' }}>
            {resultCount} {resultCount === 1 ? 'result' : 'results'}
          </span>
        )}
      </div>

      {activeCount > 0 && (
        <div className="af-active-bar">
          {(value.datePreset || value.dateFrom || value.dateTo) && (
            <button
              type="button"
              className="af-active-pill"
              onClick={() => onApply({ ...value, datePreset: '', dateFrom: '', dateTo: '' })}
            >
              <span>
                {date?.label || 'Date'}:{' '}
                {value.datePreset === 'custom'
                  ? `${value.dateFrom || '…'} to ${value.dateTo || '…'}`
                  : value.datePreset}
              </span>
              <span aria-hidden="true">×</span>
            </button>
          )}
          {value.tags?.map((t) => (
            <button
              key={`tag-${t}`}
              type="button"
              className="af-active-pill"
              onClick={() => onApply({ ...value, tags: value.tags?.filter((x) => x !== t) })}
            >
              <span>{tag?.options.find((o) => o.value === t)?.label || t}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
          {value.statuses?.map((s) => (
            <button
              key={`st-${s}`}
              type="button"
              className="af-active-pill"
              onClick={() => onApply({ ...value, statuses: value.statuses?.filter((x) => x !== s) })}
            >
              <span>{status?.options.find((o) => o.value === s)?.label || s}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
          {(value.amountMin || value.amountMax) && (
            <button
              type="button"
              className="af-active-pill"
              onClick={() => onApply({ ...value, amountMin: '', amountMax: '' })}
            >
              <span>
                {amount?.label || 'Amount'}: {value.amountMin || '0'} – {value.amountMax || '∞'}
              </span>
              <span aria-hidden="true">×</span>
            </button>
          )}
          <button type="button" className="btn sm ghost" onClick={handleClearAll}>
            Clear all
          </button>
        </div>
      )}
    </div>
  );
}
