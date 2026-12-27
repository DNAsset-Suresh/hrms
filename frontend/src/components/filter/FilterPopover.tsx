import { type Dispatch, type ReactNode, type SetStateAction } from 'react';
import {
  categoryHasSelection,
  toggleFilterSelection,
  type AmountOp,
  type DatePreset,
  type FilterCategoryKey,
  type FilterOption,
  type FilterValue,
} from './filterUtils';

export interface FilterCategoryDescriptor {
  readonly key: FilterCategoryKey;
  readonly label: string;
  readonly icon: ReactNode;
}

export interface FilterPopoverProps {
  readonly categories: readonly FilterCategoryDescriptor[];
  readonly activeCat: FilterCategoryKey;
  readonly setActiveCat: (cat: FilterCategoryKey) => void;
  readonly activeCount: number;
  readonly draft: FilterValue;
  readonly setDraft: Dispatch<SetStateAction<FilterValue>>;
  readonly errorMessage: string;
  readonly clearError: () => void;
  readonly tag?: { readonly options: readonly FilterOption[]; readonly multi?: boolean };
  readonly status?: { readonly options: readonly FilterOption[]; readonly multi?: boolean };
  readonly amount?: { readonly unit?: string };
  readonly onApply: () => void;
  readonly onClearAll: () => void;
  readonly onClose: () => void;
}

const DATE_PRESETS: readonly (readonly [DatePreset, string])[] = [
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['week', 'This week'],
  ['month', 'This month'],
  ['year', 'This year'],
  ['custom', 'Custom range'],
];

const AMOUNT_OPS: readonly (readonly [AmountOp, string])[] = [
  ['between', 'Between'],
  ['gt', 'Greater than (>)'],
  ['lt', 'Less than (<)'],
];

export function FilterPopover({
  categories,
  activeCat,
  setActiveCat,
  activeCount,
  draft,
  setDraft,
  errorMessage,
  clearError,
  tag,
  status,
  amount,
  onApply,
  onClearAll,
  onClose,
}: FilterPopoverProps) {
  const currentOp = draft.amountOp ?? 'between';

  return (
    <div className="af-popup" role="dialog" aria-label="Add Filter">
      <div className="af-pop-head">
        <h4>Add Filter</h4>
        {activeCount > 0 && <span className="sm muted">{activeCount} active</span>}
      </div>

      <div className="af-cat-grid">
        {categories.map((cat) => {
          const isSelected = activeCat === cat.key;
          const hasVal = categoryHasSelection(cat.key, draft);
          return (
            <button
              key={cat.key}
              type="button"
              className={`af-cat-card ${isSelected ? 'is-selected' : ''} ${hasVal ? 'has-val' : ''}`}
              onClick={() => {
                setActiveCat(cat.key);
                clearError();
              }}
            >
              <span className="af-cat-ic">{cat.icon}</span>
              <span className="af-cat-lbl">{cat.label}</span>
              {hasVal && <span className="af-cat-dot" aria-hidden="true" />}
            </button>
          );
        })}
      </div>

      <div className="af-config">
        {activeCat === 'date' && (
          <div className="af-cfg-block">
            <div className="af-chips af-chips-grid">
              {DATE_PRESETS.map(([preset, lbl]) => (
                <button
                  key={preset}
                  type="button"
                  className={`af-chip ${draft.datePreset === preset ? 'on' : ''}`}
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      datePreset: prev.datePreset === preset ? '' : preset,
                      ...(preset !== 'custom' ? { dateFrom: '', dateTo: '' } : {}),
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
                    value={draft.dateFrom ?? ''}
                    onChange={(e) => setDraft((prev) => ({ ...prev, dateFrom: e.target.value }))}
                  />
                </div>
                <div className="fld">
                  <label htmlFor="af-d-to">To</label>
                  <input
                    id="af-d-to"
                    type="date"
                    value={draft.dateTo ?? ''}
                    onChange={(e) => setDraft((prev) => ({ ...prev, dateTo: e.target.value }))}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {activeCat === 'tag' && tag && (
          <div className="af-cfg-block">
            <div className="af-chips">
              {tag.options.map((option) => {
                const selected = Boolean(draft.tags?.includes(option.value));
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={`af-chip ${selected ? 'on' : ''}`}
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        tags: toggleFilterSelection(prev.tags, option.value, tag.multi !== false),
                      }))
                    }
                  >
                    {selected && <span aria-hidden="true">✓ </span>}
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {activeCat === 'status' && status && (
          <div className="af-cfg-block">
            <div className="af-chips">
              {status.options.map((option) => {
                const selected = Boolean(draft.statuses?.includes(option.value));
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={`af-chip ${selected ? 'on' : ''}`}
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        statuses: toggleFilterSelection(prev.statuses, option.value, status.multi !== false),
                      }))
                    }
                  >
                    {selected && <span aria-hidden="true">✓ </span>}
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {activeCat === 'amount' && amount && (
          <div className="af-cfg-block">
            <div className="af-chips" style={{ marginBottom: 8 }}>
              {AMOUNT_OPS.map(([op, lbl]) => (
                <button
                  key={op}
                  type="button"
                  className={`af-chip ${currentOp === op ? 'on' : ''}`}
                  onClick={() => setDraft((prev) => ({ ...prev, amountOp: op }))}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="af-date-range">
              {currentOp !== 'lt' && (
                <div className="fld">
                  <label htmlFor="af-a-min">
                    {currentOp === 'gt' ? 'Greater than' : 'Min'} {amount.unit ? `(${amount.unit})` : ''}
                  </label>
                  <input
                    id="af-a-min"
                    type="number"
                    inputMode="decimal"
                    placeholder="0"
                    value={draft.amountMin ?? ''}
                    onChange={(e) => setDraft((prev) => ({ ...prev, amountMin: e.target.value }))}
                  />
                </div>
              )}
              {currentOp !== 'gt' && (
                <div className="fld">
                  <label htmlFor="af-a-max">
                    {currentOp === 'lt' ? 'Less than' : 'Max'} {amount.unit ? `(${amount.unit})` : ''}
                  </label>
                  <input
                    id="af-a-max"
                    type="number"
                    inputMode="decimal"
                    placeholder="Any"
                    value={draft.amountMax ?? ''}
                    onChange={(e) => setDraft((prev) => ({ ...prev, amountMax: e.target.value }))}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {errorMessage && (
        <div className="form-err" role="alert">
          {errorMessage}
        </div>
      )}

      <div className="af-pop-foot">
        <button type="button" className="btn sm ghost" onClick={onClearAll}>
          Clear All
        </button>
        <div className="row">
          <button type="button" className="btn sm" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn sm primary" onClick={onApply}>
            Apply Filters
          </button>
        </div>
      </div>
    </div>
  );
}
