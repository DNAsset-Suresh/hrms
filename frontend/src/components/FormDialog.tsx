import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { ApiError } from '../services/api';

export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return <input {...props} type="password" />;
}

export function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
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

export type FormValue = string | number | boolean | File | null | undefined;
export type FormValues = Record<string, FormValue>;

export function FormFields({ fields, values, set }: { fields: Field[]; values: FormValues; set: (n: string, v: FormValue) => void }) {
  return (
    <>
      {fields.map((f) => {
        const id = `f_${f.n}`;
        const rawVal = values[f.n];
        const v = typeof rawVal === 'string' || typeof rawVal === 'number' ? rawVal : '';
        let input: ReactNode;
        if (f.t === 'select') input = (
          <select id={id} value={v} required={f.req} disabled={f.disabled} onChange={(e) => set(f.n, e.target.value)}>
            {(f.o || []).map((o) => { const [ov, ol] = Array.isArray(o) ? o : [o, o]; return <option key={ov} value={ov}>{ol}</option>; })}
          </select>
        );
        else if (f.t === 'textarea') input = <textarea id={id} rows={f.rows ?? 4} value={v} required={f.req} placeholder={f.ph} onChange={(e) => set(f.n, e.target.value)} />;
        else if (f.t === 'checkbox') input = <label className="chk"><input type="checkbox" id={id} checked={Boolean(rawVal)} onChange={(e) => set(f.n, e.target.checked)} /> {f.help}</label>;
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

export function FormModal({ title, fields, initial = {}, onSubmit, onClose, ok = 'Save', intro, wide }: { title: string; fields: Field[]; initial?: FormValues; onSubmit: (v: FormValues) => Promise<unknown>; onClose: () => void; ok?: string; intro?: ReactNode; wide?: boolean }) {
  const [values, setValues] = useState<FormValues>(() => {
    const v: FormValues = { ...initial };
    for (const f of fields) if (v[f.n] === undefined && f.t === 'select' && f.o?.length) v[f.n] = Array.isArray(f.o[0]) ? f.o[0][0] : f.o[0];
    return v;
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (n: string, v: FormValue) => setValues((x) => ({ ...x, [n]: v }));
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
