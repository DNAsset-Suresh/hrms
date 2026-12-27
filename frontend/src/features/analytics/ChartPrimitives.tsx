import { useState } from 'react';

export const CHART_PALETTE: readonly string[] = [
  '#a87928',
  '#2b5ab5',
  '#1c7a3a',
  '#c25e00',
  '#6f3ec2',
  '#0f766e',
  '#b1261d',
];

export type TooltipState = {
  readonly title: string;
  readonly detail: string;
  readonly x: number;
  readonly y: number;
} | null;

export function ChartTooltip({ tip }: { readonly tip: TooltipState }) {
  if (!tip) return null;
  return (
    <div
      className="achart-tip"
      style={{ left: tip.x, top: tip.y }}
      role="status"
      aria-live="polite"
    >
      <b>{tip.title}</b>
      <span>{tip.detail}</span>
    </div>
  );
}

export function DonutChart({
  data,
  centerLabel = 'Total',
  empty = 'No data available.',
  pie = false,
}: {
  readonly data: readonly (readonly [string, number])[];
  readonly centerLabel?: string;
  readonly empty?: string;
  readonly pie?: boolean;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [tip, setTip] = useState<TooltipState>(null);

  const items = data.filter(([, v]) => v > 0);
  const total = items.reduce((s, [, v]) => s + v, 0);

  if (!items.length || total <= 0) {
    return <div className="achart-empty">{empty}</div>;
  }

  const size = 120;
  const cx = size / 2;
  const cy = size / 2;
  const radius = pie ? 24 : 42;
  const strokeWidth = pie ? 48 : 16;
  const circumference = 2 * Math.PI * radius;

  let offset = 0;
  const slices = items.map(([label, value], idx) => {
    const pct = (value / total) * 100;
    const dash = (value / total) * circumference;
    const slice = {
      label,
      value,
      pct,
      dash,
      offset,
      color: CHART_PALETTE[idx % CHART_PALETTE.length],
    };
    offset += dash;
    return slice;
  });

  return (
    <div className="achart-donut-wrap">
      <div className="achart-rel" onMouseLeave={() => { setHovered(null); setTip(null); }}>
        <svg viewBox={`0 0 ${size} ${size}`} className="achart-donut-svg" role="img" aria-label={centerLabel}>
          <g transform={`rotate(-90 ${cx} ${cy})`}>
            {slices.map((s, idx) => (
              <circle
                key={s.label}
                cx={cx}
                cy={cy}
                r={radius}
                fill="none"
                stroke={s.color}
                strokeWidth={hovered === idx ? strokeWidth + 3 : strokeWidth}
                strokeDasharray={`${s.dash} ${circumference}`}
                strokeDashoffset={-s.offset}
                style={{
                  transition: 'stroke-width .15s ease, opacity .15s ease',
                  opacity: hovered !== null && hovered !== idx ? 0.55 : 1,
                  cursor: 'pointer',
                }}
                onMouseEnter={(e) => {
                  setHovered(idx);
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                  if (rect) {
                    setTip({
                      title: s.label,
                      detail: `${s.value} (${s.pct.toFixed(1)}%)`,
                      x: e.clientX - rect.left,
                      y: e.clientY - rect.top,
                    });
                  }
                }}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                  if (rect) {
                    setTip({
                      title: s.label,
                      detail: `${s.value} (${s.pct.toFixed(1)}%)`,
                      x: e.clientX - rect.left,
                      y: e.clientY - rect.top,
                    });
                  }
                }}
              />
            ))}
          </g>
          {!pie && (
            <g>
              <text x={cx} y={cy - 2} textAnchor="middle" className="achart-donut-val">
                {hovered !== null ? slices[hovered].value : total}
              </text>
              <text x={cx} y={cy + 12} textAnchor="middle" className="achart-donut-lbl">
                {hovered !== null ? `${slices[hovered].pct.toFixed(0)}%` : centerLabel}
              </text>
            </g>
          )}
        </svg>
        <ChartTooltip tip={tip} />
      </div>

      <div className="achart-legend">
        {slices.map((s, idx) => (
          <div
            key={s.label}
            className={`achart-leg-row ${hovered === idx ? 'is-active' : ''}`}
            onMouseEnter={() => setHovered(idx)}
            onMouseLeave={() => setHovered(null)}
          >
            <span className="achart-leg-left">
              <span className="achart-dot" style={{ background: s.color }} />
              <span className="achart-leg-name" title={s.label}>{s.label}</span>
            </span>
            <span className="achart-leg-val">
              <b>{s.value}</b> <span className="muted">({s.pct.toFixed(0)}%)</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function HorizontalBarChart({
  data,
  fmt = (v: number) => String(v),
  highlight,
  empty = 'No data available.',
}: {
  readonly data: readonly (readonly [string, number])[];
  readonly fmt?: (v: number) => string;
  readonly highlight?: string;
  readonly empty?: string;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  if (!data.length) return <div className="achart-empty">{empty}</div>;

  const max = Math.max(1, ...data.map(([, v]) => v));
  const total = data.reduce((s, [, v]) => s + v, 0);

  return (
    <div className="achart-hbars">
      {data.map(([label, val], idx) => {
        const w = Math.max(val > 0 ? 4 : 0, (val / max) * 100);
        const pct = total > 0 ? ((val / total) * 100).toFixed(1) : '0.0';
        const color = CHART_PALETTE[idx % CHART_PALETTE.length];
        const dimmed = highlight ? label !== highlight : hovered !== null && hovered !== idx;
        return (
          <div
            key={label}
            className={`achart-hbar-row ${dimmed ? 'is-dim' : ''}`}
            onMouseEnter={() => setHovered(idx)}
            onMouseLeave={() => setHovered(null)}
            title={`${label}: ${fmt(val)} (${pct}%)`}
          >
            <div className="achart-hbar-head">
              <span className="achart-hbar-lbl">{label}</span>
              <span className="achart-hbar-val">
                <b>{fmt(val)}</b>
                {hovered === idx && <span className="muted"> · {pct}%</span>}
              </span>
            </div>
            <div className="achart-hbar-track">
              <div className="achart-hbar-fill" style={{ width: `${w}%`, background: color }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

const FUNNEL_COLORS: Readonly<Record<string, string>> = {
  Applied: '#2b5ab5',
  Screening: '#0f766e',
  Interview: '#a87928',
  Offer: '#6f3ec2',
  Hired: '#1c7a3a',
  Rejected: '#b1261d',
};

export function FunnelChart({
  stages,
  empty = 'No candidates in the recruitment pipeline yet.',
}: {
  readonly stages: readonly { readonly stage: string; readonly count: number }[];
  readonly empty?: string;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const total = stages.reduce((s, x) => s + x.count, 0);
  const max = Math.max(1, ...stages.map((s) => s.count));

  if (!stages.length) return <div className="achart-empty">{empty}</div>;

  return (
    <div className="achart-funnel">
      {stages.map((s, idx) => {
        const pctWidth = total > 0 ? Math.max(s.count > 0 ? 14 : 6, (s.count / max) * 100) : Math.max(18, 92 - idx * 12);
        const share = total > 0 ? ((s.count / total) * 100).toFixed(0) : '0';
        const color = FUNNEL_COLORS[s.stage] || CHART_PALETTE[idx % CHART_PALETTE.length];
        return (
          <div
            key={s.stage}
            className={`achart-funnel-row ${hovered !== null && hovered !== idx ? 'is-dim' : ''}`}
            onMouseEnter={() => setHovered(idx)}
            onMouseLeave={() => setHovered(null)}
            title={`${s.stage}: ${s.count} (${share}%)`}
          >
            <span className="achart-funnel-stage">{s.stage}</span>
            <div className="achart-funnel-track">
              <div
                className="achart-funnel-bar"
                style={{
                  width: `${pctWidth}%`,
                  background: s.count > 0 ? color : 'var(--line-2)',
                  opacity: s.count > 0 ? 1 : 0.45,
                }}
              />
            </div>
            <span className="achart-funnel-val">
              <b>{s.count}</b>
              {hovered === idx && total > 0 && <span className="muted"> ({share}%)</span>}
            </span>
          </div>
        );
      })}
      {total === 0 && <div className="sm muted" style={{ marginTop: 4 }}>{empty}</div>}
    </div>
  );
}
