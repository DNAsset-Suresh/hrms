import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AmountIc, CalIc, FunnelIc, SearchIc, SortIc, StatusIc, TagIc } from './filter/FilterIcons';
import { FilterPopover, type FilterCategoryDescriptor } from './filter/FilterPopover';
import {
  countActiveFilters,
  matchesAmount,
  matchesDateRange,
  resolveDateRange,
  validateFilterDraft,
  type AmountOp,
  type DatePreset,
  type FilterCategoryKey,
  type FilterOption,
  type FilterValue,
} from './filter/filterUtils';

export {
  matchesAmount,
  matchesDateRange,
  resolveDateRange,
  type AmountOp,
  type DatePreset,
  type FilterOption,
  type FilterValue,
};

export type AddFilterProps = {
  readonly search?: { readonly value: string; readonly onChange: (v: string) => void; readonly placeholder?: string; readonly ariaLabel?: string };
  readonly sort?: { readonly options: readonly FilterOption[]; readonly value: string; readonly onChange: (v: string) => void };
  readonly date?: { readonly label?: string };
  readonly tag?: { readonly label?: string; readonly options: readonly FilterOption[]; readonly multi?: boolean };
  readonly status?: { readonly label?: string; readonly options: readonly FilterOption[]; readonly multi?: boolean };
  readonly amount?: { readonly label?: string; readonly unit?: string };
  readonly value: FilterValue;
  readonly onApply: (next: FilterValue) => void;
  readonly onClear?: () => void;
  readonly resultCount?: number;
  readonly extra?: ReactNode;
};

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
  const categories: FilterCategoryDescriptor[] = [
    ...(date ? [{ key: 'date' as const, label: date.label ?? 'Date', icon: <CalIc /> }] : []),
    ...(tag && tag.options.length > 0 ? [{ key: 'tag' as const, label: tag.label ?? 'Tag', icon: <TagIc /> }] : []),
    ...(status && status.options.length > 0 ? [{ key: 'status' as const, label: status.label ?? 'Status', icon: <StatusIc /> }] : []),
    ...(amount ? [{ key: 'amount' as const, label: amount.label ?? 'Amount', icon: <AmountIc /> }] : []),
  ];

  const [activeCat, setActiveCat] = useState<FilterCategoryKey>(() => categories[0]?.key ?? 'date');
  const [draft, setDraft] = useState<FilterValue>(value);
  const [err, setErr] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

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

  const activeCount = countActiveFilters(value);

  const togglePopover = () => {
    setOpen((wasOpen) => {
      const nextOpen = !wasOpen;
      if (nextOpen) {
        setDraft(value);
        setErr('');
        if (!categories.some((c) => c.key === activeCat) && categories[0]) {
          setActiveCat(categories[0].key);
        }
      }
      return nextOpen;
    });
  };

  const handleApply = () => {
    const validationError = validateFilterDraft(draft);
    if (validationError) {
      setErr(validationError);
      return;
    }
    setErr('');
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

  return (
    <div className="af-root" ref={wrapRef}>
      <div className="af-toolbar">
        {search && (
          <div className="af-search">
            <SearchIc />
            <input
              type="search"
              placeholder={search.placeholder ?? 'Search…'}
              aria-label={search.ariaLabel ?? 'Search'}
              value={search.value}
              onChange={(e) => search.onChange(e.target.value)}
            />
          </div>
        )}

        {categories.length > 0 && (
          <div className="af-btn-wrap">
            <button
              type="button"
              className={`af-trigger ${open || activeCount > 0 ? 'is-active' : ''}`}
              aria-expanded={open}
              aria-haspopup="dialog"
              onClick={togglePopover}
            >
              <FunnelIc />
              <span>Filter</span>
              {activeCount > 0 && <span className="af-count">{activeCount}</span>}
            </button>

            {open && (
              <FilterPopover
                categories={categories}
                activeCat={activeCat}
                setActiveCat={setActiveCat}
                activeCount={activeCount}
                draft={draft}
                setDraft={setDraft}
                errorMessage={err}
                clearError={() => setErr('')}
                tag={tag}
                status={status}
                amount={amount}
                onApply={handleApply}
                onClearAll={handleClearAll}
                onClose={() => setOpen(false)}
              />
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
                {date?.label ?? 'Date'}:{' '}
                {value.datePreset === 'custom'
                  ? `${value.dateFrom ?? '…'} to ${value.dateTo ?? '…'}`
                  : value.datePreset}
              </span>
              <span aria-hidden="true">×</span>
            </button>
          )}
          {value.tags?.map((tagVal) => (
            <button
              key={`tag-${tagVal}`}
              type="button"
              className="af-active-pill"
              onClick={() => onApply({ ...value, tags: value.tags?.filter((x) => x !== tagVal) })}
            >
              <span>{tag?.options.find((o) => o.value === tagVal)?.label ?? tagVal}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
          {value.statuses?.map((statusVal) => (
            <button
              key={`st-${statusVal}`}
              type="button"
              className="af-active-pill"
              onClick={() => onApply({ ...value, statuses: value.statuses?.filter((x) => x !== statusVal) })}
            >
              <span>{status?.options.find((o) => o.value === statusVal)?.label ?? statusVal}</span>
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
                {amount?.label ?? 'Amount'}: {value.amountMin ?? '0'} – {value.amountMax ?? '∞'}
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
