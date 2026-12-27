import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from '../services/api';
import {
  Confirm,
  FormFields,
  FormModal,
  Modal,
  PasswordInput,
  type Field,
  type FormValue,
  type FormValues,
} from './FormDialog';

export {
  Confirm,
  FormFields,
  FormModal,
  Modal,
  PasswordInput,
  type Field,
  type FormValue,
  type FormValues,
};

// ---------------- Status pill ----------------
export function statusKind(s: string) {
  const v = String(s).toLowerCase();
  if (/reject|absent|exited|cancel|lop|overdue|withdrawn|missing|declined|disabled|retired|damaged|lost/.test(v)) return 'bad';
  if (/verified|approved|active|present|paid|locked|done|hired|resolved|completed|filed|closed|returned|enrolled|reviewed|settled|assigned|accepted|ready|ok|in stock|filled/.test(v)) return 'good';
  if (/outside|flagged|unavailable|pending|submitted|draft|notice|open|progress|interview|screen|offer|wfh|half|invited|repair|hold|sent|self-assessed|goals submitted/.test(v)) return 'warn';
  return 'info';
}
export const Pill = ({ children, kind }: { children: ReactNode; kind?: string }) => <span className={`pill ${kind ?? statusKind(String(children))}`}>{children}</span>;

// ---------------- Layout helpers ----------------
export function PageHead({ title, desc, actions }: { title: string; desc?: ReactNode; actions?: ReactNode }) {
  const { pathname } = useLocation();
  const nav = useNavigate();
  useEffect(() => {
    document.title = `${title} · DNAsset HRMS`;
  }, [title]);
  return (
    <div className="phead">
      <div>
        {pathname !== '/' && (
          <div className="no-print" style={{ marginBottom: 6 }}>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => (window.history.length > 1 ? nav(-1) : nav('/'))}
              aria-label="Go back"
            >
              ← Back
            </button>
          </div>
        )}
        <h1>{title}</h1>
        {desc && <p>{desc}</p>}
      </div>
      {actions && <div className="row no-print">{actions}</div>}
    </div>
  );
}
export function Card({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <div className="card-h">
          {title && <h2>{title}</h2>}
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
export function Kpi({ label, value, sub, to }: { label: string; value: ReactNode; sub?: ReactNode; to?: string }) {
  const inner = (
    <>
      <span className="l">{label}</span>
      <span className="v">{value}</span>
      {sub !== undefined && sub !== null && sub !== '' && <span className="s">{sub}</span>}
    </>
  );
  return to ? <Link className="kpi" to={to}>{inner}</Link> : <div className="kpi">{inner}</div>;
}
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skel-wrap" aria-hidden="true">
      <div className="skel-line skel-title" />
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="skel-row">
          <div className="skel-line" style={{ width: i % 2 === 0 ? '38%' : '28%' }} />
          <div className="skel-line" style={{ width: '24%' }} />
          <div className="skel-line" style={{ width: '18%' }} />
        </div>
      ))}
    </div>
  );
}
export const Loading = ({ label = 'Loading…', skeleton = false }: { label?: string; skeleton?: boolean }) => (
  <div className={skeleton ? 'loading-skel' : 'loading'} role="status" aria-label={label}>
    {skeleton ? <Skeleton /> : <><span className="spin" aria-hidden /> {label}</>}
  </div>
);
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;
export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const msg = error instanceof ApiError ? error.message : 'Could not load this. Check your connection and try again.';
  return (
    <div className="alert bad" role="alert">
      <b>Something went wrong</b>
      <span>{msg}</span>
      {retry && (
        <span>
          <button className="btn sm" onClick={retry}>Try again</button>
        </span>
      )}
    </div>
  );
}
/** Renders loading / error / content for a react-query result. */
export function Async<T>({ q, children }: { q: { isLoading: boolean; error: unknown; data: T | undefined; refetch: () => unknown }; children: (d: T) => ReactNode }) {
  if (q.isLoading) return <Loading skeleton />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (q.data === undefined) return null;
  return <>{children(q.data)}</>;
}

export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt>{k}</dt>
          <dd>{v === '' || v == null ? <span className="muted">—</span> : v}</dd>
        </div>
      ))}
    </dl>
  );
}
export function Progress({ done, total, label = 'Completion progress' }: { done: number; total: number; label?: string }) {
  return (
    <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
      <div className="prog" style={{ flex: 1 }} role="progressbar" aria-label={label} aria-valuenow={done} aria-valuemin={0} aria-valuemax={total}>
        <i style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
      </div>
      <span className="sm muted">{done}/{total}</span>
    </div>
  );
}
export function HBars({ data, fmt = (v: number) => String(v) }: { data: [string, number][]; fmt?: (v: number) => string }) {
  if (!data.length) return <Empty>No data yet.</Empty>;
  const max = Math.max(1, ...data.map((d) => d[1]));
  return (
    <div className="hbars">
      {data.map(([l, v]) => (
        <div className="hb" key={l}>
          <span className="hb-l" title={l}>{l}</span>
          <span className="hb-t"><span className="hb-f" style={{ width: `${(v / max) * 100}%` }} /></span>
          <span className="hb-v">{fmt(v)}</span>
        </div>
      ))}
    </div>
  );
}

export function ClampText({ text, title = 'Full details', sub = false }: { text?: string | null; title?: string; sub?: boolean }) {
  const [open, setOpen] = useState(false);
  const val = String(text || '').trim();
  if (!val) return <span className="muted">—</span>;
  const isLong = val.length > 85 || val.includes('\n');
  if (!isLong) return <span className={sub ? 'sm muted' : undefined}>{val}</span>;
  return (
    <>
      <button
        type="button"
        className={`clamp-btn ${sub ? 'sm muted' : ''}`}
        title="Click to read full text"
        onClick={() => setOpen(true)}
      >
        <span className="clamp-2">{val}</span>
      </button>
      {open && (
        <Modal title={title} onClose={() => setOpen(false)}>
          <div className="clamp-full">{val}</div>
          <div className="dlg-actions">
            <button type="button" className="btn primary sm" onClick={() => setOpen(false)}>Close</button>
          </div>
        </Modal>
      )}
    </>
  );
}

// ---------------- Tabs ----------------
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([k, l]) => (
        <button key={k} type="button" role="tab" aria-selected={k === value} className={`tab ${k === value ? 'on' : ''}`} onClick={() => onChange(k)}>
          {l}
        </button>
      ))}
    </div>
  );
}

// ---------------- Table ----------------
function readRowField(row: unknown, key: string): unknown {
  if (typeof row === 'object' && row !== null && key in row) {
    return (row as Readonly<Record<string, unknown>>)[key];
  }
  return undefined;
}

export type Col<T> = { h: string; k?: keyof T | string; f?: (r: T) => ReactNode; num?: boolean };
export function Table<T>({ cols, rows, empty = 'Nothing here yet.', foot, keyOf }: { cols: Col<T>[]; rows: T[]; empty?: ReactNode; foot?: ReactNode; keyOf?: (r: T, i: number) => string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="tbl-wrap">
      <table>
        <thead>
          <tr>{cols.map((c) => <th key={c.h} className={c.num ? 'num' : ''} scope="col">{c.h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={keyOf ? keyOf(r, i) : String(readRowField(r, 'id') ?? readRowField(r, '_id') ?? i)}>
              {cols.map((c) => <td key={c.h} className={c.num ? 'num' : ''}>{c.f ? c.f(r) : String((c.k ? readRowField(r, String(c.k)) : undefined) ?? '')}</td>)}
            </tr>
          ))}
          {foot}
        </tbody>
      </table>
    </div>
  );
}

// ---------------- Toasts ----------------
const ToastCtx = createContext<(msg: string) => void>(() => undefined);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string }[]>([]);
  const push = (msg: string) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, msg }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), 4500);
  };
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div id="toasts" aria-live="polite">
        {items.map((t) => <div key={t.id} className="toast">{t.msg}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

