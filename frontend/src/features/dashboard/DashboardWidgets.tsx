import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRightIcon, ChevronRightIcon } from '../../components/Icons';

function useCountUp(target: number, duration = 560): number {
  const [val, setVal] = useState(0);
  const fromRef = useRef(0);

  useEffect(() => {
    const startVal = fromRef.current;
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || startVal === target) {
      fromRef.current = target;
      setVal(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(Math.round(startVal + (target - startVal) * eased));
      if (p < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        fromRef.current = target;
        setVal(target);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);

  return val;
}

export function AttendanceRing({ done, total }: { readonly done: number; readonly total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const r = 16;
  const c = 2 * Math.PI * r;
  const offset = c - (pct / 100) * c;
  return (
    <div className="att-ring-wrap" data-complete={pct >= 100 && total > 0 ? 'true' : 'false'} title={`${pct}% checked in today`}>
      <svg className="att-ring-svg" viewBox="0 0 40 40" aria-hidden="true">
        <circle className="att-ring-track" cx="20" cy="20" r={r} />
        <circle className="att-ring-fill" cx="20" cy="20" r={r} strokeDasharray={c} strokeDashoffset={offset} />
      </svg>
      <span className="att-ring-pct">{pct}%</span>
    </div>
  );
}

export function AnimatedCount({ value, suffix = '' }: { readonly value: number; readonly suffix?: string }) {
  const shown = useCountUp(value);
  return <>{shown}{suffix}</>;
}

export function AnimatedPair({ a, b, sep = '/' }: { readonly a: number; readonly b: number; readonly sep?: string }) {
  const va = useCountUp(a);
  const vb = useCountUp(b);
  return <>{va}{sep}{vb}</>;
}

export interface StatItem {
  readonly key: string;
  readonly label: string;
  readonly value: ReactNode;
  readonly icon: ReactNode;
  readonly to?: string;
  readonly tone?: 'gold' | 'good' | 'info' | 'warn';
  readonly warn?: boolean;
  readonly pulse?: boolean;
  readonly rawIcon?: boolean;
}

export function StatCardGrid({ stats }: { readonly stats: readonly StatItem[] }) {
  return (
    <section className="stat-grid" aria-label="Dashboard statistics">
      {stats.map((s, idx) => {
        const inner = (
          <>
            <div className="stat-geo" aria-hidden="true">
              <span /><span /><span />
            </div>
            <div className="stat-top">
              {s.rawIcon ? s.icon : <span className={`stat-icon tone-${s.tone ?? 'gold'}`}>{s.icon}</span>}
              {s.to && <ArrowUpRightIcon size={16} className="stat-arrow" />}
            </div>
            <div className="stat-body">
              <span className="stat-label">
                <span>{s.label}</span>
                {s.pulse && <span className="warn-pulse" aria-hidden="true" />}
              </span>
              <span className="stat-value">{s.value}</span>
            </div>
          </>
        );
        const cls = `stat-card tone-${s.tone ?? 'gold'}${s.to ? ' is-interactive' : ''}${s.warn ? ' is-warning' : ''}`;
        const style = { animationDelay: `${idx * 50}ms` };
        return s.to ? (
          <Link key={s.key} className={cls} to={s.to} style={style}>{inner}</Link>
        ) : (
          <div key={s.key} className={cls} style={style}>{inner}</div>
        );
      })}
    </section>
  );
}

export interface QuickActionItem {
  readonly key: string;
  readonly label: string;
  readonly desc: string;
  readonly to: string;
  readonly icon: ReactNode;
}

export function QuickActionsCard({ items }: { readonly items: readonly QuickActionItem[] }) {
  return (
    <div className="qa-grid">
      {items.map((qa) => (
        <Link key={qa.key} className="qa-item" to={qa.to}>
          <span className="qa-icon">{qa.icon}</span>
          <span className="qa-text">
            <b>{qa.label}</b>
            <small>{qa.desc}</small>
          </span>
          <ChevronRightIcon size={15} className="qa-chev" />
        </Link>
      ))}
    </div>
  );
}
