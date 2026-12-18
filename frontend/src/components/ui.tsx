import { createContext, useContext, useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from '../services/api';

export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return <input {...props} type="password" />;
}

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
          {title && <h3>{title}</h3>}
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
export function Progress({ done, total }: { done: number; total: number }) {
  return (
    <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
      <div className="prog" style={{ flex: 1 }} role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={total}>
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
            <tr key={keyOf ? keyOf(r, i) : ((r as any).id || (r as any)._id || i)}>
              {cols.map((c) => <td key={c.h} className={c.num ? 'num' : ''}>{c.f ? c.f(r) : String((r as any)[c.k as string] ?? '')}</td>)}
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

// ---------------- Modal with focus management ----------------
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    const first = el.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea,button:not(.dlg-x)');
    (first || el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
      if (e.key === 'Tab') {
        const f = Array.from(el.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])'));
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref} tabIndex={-1}>
        <div className="dlg-h">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn dlg-x" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="dlg-b">{children}</div>
      </div>
    </div>
  );
}

// ---------------- Forms ----------------
export type Field = {
  n: string;
  l?: string;
  t?: 'text' | 'email' | 'number' | 'date' | 'month' | 'time' | 'select' | 'textarea' | 'checkbox' | 'password' | 'file' | 'static';
  o?: (string | [string, string])[];
  req?: boolean;
  help?: ReactNode;
  ph?: string;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  full?: boolean;
  html?: ReactNode;
  accept?: string;
  disabled?: boolean;
  uppercaseAlnum?: boolean;
  maxLength?: number;
  rows?: number;
};
export function FormFields({ fields, values, set }: { fields: Field[]; values: Record<string, any>; set: (n: string, v: any) => void }) {
  return (
    <>
      {fields.map((f) => {
        const id = `f_${f.n}`;
        const v = values[f.n] ?? '';
        let input: ReactNode;
        if (f.t === 'select') input = (
          <select id={id} value={v} required={f.req} disabled={f.disabled} onChange={(e) => set(f.n, e.target.value)}>
            {(f.o || []).map((o) => { const [ov, ol] = Array.isArray(o) ? o : [o, o]; return <option key={ov} value={ov}>{ol}</option>; })}
          </select>
        );
        else if (f.t === 'textarea') input = <textarea id={id} rows={f.rows ?? 4} value={v} required={f.req} placeholder={f.ph} onChange={(e) => set(f.n, e.target.value)} />;
        else if (f.t === 'checkbox') input = <label className="chk"><input type="checkbox" id={id} checked={!!v} onChange={(e) => set(f.n, e.target.checked)} /> {f.help}</label>;
        else if (f.t === 'static') input = <div>{f.html}</div>;
        else if (f.t === 'file') input = <input id={id} type="file" accept={f.accept} disabled={f.disabled} onChange={(e) => set(f.n, e.target.files?.[0] || null)} />;
        else if (f.t === 'password') input = <PasswordInput id={id} value={v} required={f.req} placeholder={f.ph} disabled={f.disabled} autoComplete="off" onChange={(e) => set(f.n, e.target.value)} />;
        else input = <input id={id} type={f.t || 'text'} value={v} required={f.req} min={f.min} max={f.max} step={f.step} maxLength={f.maxLength} placeholder={f.ph} disabled={f.disabled} autoComplete="off" onChange={(e) => set(f.n, f.uppercaseAlnum ? e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') : e.target.value)} />;
        return (
          <div key={f.n} className={`fld ${f.full || f.t === 'textarea' || f.t === 'static' ? 'full' : ''}`}>
            {f.l && f.t !== 'checkbox' && <label htmlFor={id}>{f.l}{f.req && <span className="req"> *</span>}</label>}
            {f.t === 'checkbox' && f.l && <label htmlFor={id}>{f.l}</label>}
            {input}
            {f.help && f.t !== 'checkbox' && <small>{f.help}</small>}
          </div>
        );
      })}
    </>
  );
}
/** Modal form. onSubmit may throw; the server's message is shown inline and the form stays open. */
export function FormModal({ title, fields, initial = {}, onSubmit, onClose, ok = 'Save', intro, wide }: { title: string; fields: Field[]; initial?: Record<string, any>; onSubmit: (v: Record<string, any>) => Promise<unknown>; onClose: () => void; ok?: string; intro?: ReactNode; wide?: boolean }) {
  const [values, setValues] = useState<Record<string, any>>(() => {
    const v: Record<string, any> = { ...initial };
    for (const f of fields) if (v[f.n] === undefined && f.t === 'select' && f.o?.length) v[f.n] = Array.isArray(f.o[0]) ? f.o[0][0] : f.o[0];
    return v;
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (n: string, v: any) => setValues((x) => ({ ...x, [n]: v }));
  return (
    <Modal title={title} onClose={onClose} wide={wide}>
      <form
        className="grid-form"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          const missing = fields.find((f) => f.req && (values[f.n] === undefined || values[f.n] === '' || values[f.n] === null));
          if (missing) { setErr(`${missing.l} is required.`); return; }
          setBusy(true);
          setErr('');
          try {
            await onSubmit(values);
            onClose();
          } catch (ex) {
            setErr(ex instanceof ApiError || ex instanceof Error ? ex.message : 'Could not save. Try again.');
          } finally {
            setBusy(false);
          }
        }}
      >
        {intro && <div className="full">{intro}</div>}
        <FormFields fields={fields} values={values} set={set} />
        {err && <div className="form-err full" role="alert">{err}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Saving…' : ok}</button>
        </div>
      </form>
    </Modal>
  );
}
export function Confirm({ title = 'Please confirm', message, ok = 'Confirm', danger, onConfirm, onClose, reason }: { title?: string; message: ReactNode; ok?: string; danger?: boolean; onConfirm: (reason: string) => Promise<unknown>; onClose: () => void; reason?: 'required' | 'optional' }) {
  const [r, setR] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <div>{message}</div>
      {reason && (
        <div className="fld">
          <label htmlFor="confirm-reason">Reason{reason === 'required' && <span className="req"> *</span>}</label>
          <textarea id="confirm-reason" rows={3} value={r} onChange={(e) => setR(e.target.value)} />
        </div>
      )}
      {err && <div className="form-err" role="alert">{err}</div>}
      <div className="dlg-actions">
        <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        <button
          type="button"
          className={`btn ${danger ? 'danger' : 'primary'}`}
          disabled={busy}
          onClick={async () => {
            if (reason === 'required' && !r.trim()) { setErr('Please give a reason.'); return; }
            setBusy(true);
            try { await onConfirm(r.trim()); onClose(); } catch (ex) { setErr(ex instanceof ApiError ? ex.message : 'Action failed.'); } finally { setBusy(false); }
          }}
        >
          {busy ? 'Working…' : ok}
        </button>
      </div>
    </Modal>
  );
}
