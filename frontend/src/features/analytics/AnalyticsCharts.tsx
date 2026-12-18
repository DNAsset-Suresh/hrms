import { useState } from 'react';

export const CHART_PALETTE = [
  '#a87928', // DNAsset gold
  '#2b5ab5', // Corporate blue
  '#1c7a3a', // Forest green
  '#c25e00', // Warm amber
  '#6f3ec2', // Indigo violet
  '#0f766e', // Teal
  '#b1261d', // Crimson
];

type TooltipState = {
  title: string;
  detail: string;
  x: number;
  y: number;
} | null;

function ChartTooltip({ tip }: { tip: TooltipState }) {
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
  data: [string, number][];
  centerLabel?: string;
  empty?: string;
  pie?: boolean;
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
  data: [string, number][];
  fmt?: (v: number) => string;
  highlight?: string;
  empty?: string;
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

const FUNNEL_COLORS: Record<string, string> = {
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
  stages: { stage: string; count: number }[];
  empty?: string;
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

export function AreaLineChart({
  points,
  empty = 'No attendance data available.',
}: {
  points: { date: string; label: string; pct: number; present: number; headcount: number }[];
  empty?: string;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [tip, setTip] = useState<TooltipState>(null);

  if (!points.length) return <div className="achart-empty">{empty}</div>;

  const w = 360;
  const h = 148;
  const padL = 32;
  const padR = 10;
  const padT = 12;
  const padB = 22;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  const coords = points.map((p, i) => {
    const x = padL + (points.length > 1 ? (i / (points.length - 1)) * innerW : innerW / 2);
    const y = padT + innerH - (Math.min(100, Math.max(0, p.pct)) / 100) * innerH;
    return { ...p, x, y };
  });

  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padT + innerH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + innerH).toFixed(1)} Z`;

  return (
    <div className="achart-rel" onMouseLeave={() => { setHovered(null); setTip(null); }}>
      <svg viewBox={`0 0 ${w} ${h}`} className="achart-svg" role="img" aria-label="Attendance percentage trend">
        <defs>
          <linearGradient id="attAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#a87928" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#a87928" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {[0, 50, 100].map((tick) => {
          const y = padT + innerH - (tick / 100) * innerH;
          return (
            <g key={tick}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--line)" strokeDasharray="3 3" />
              <text x={padL - 5} y={y + 3} textAnchor="end" className="achart-axis">{tick}%</text>
            </g>
          );
        })}

        <path d={areaPath} fill="url(#attAreaGrad)" />
        <path d={linePath} fill="none" stroke="#a87928" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />

        {coords.map((c, i) => {
          const showLabel = i === 0 || i === coords.length - 1 || i % 2 === 0;
          return (
            <g key={c.date}>
              {showLabel && (
                <text x={c.x} y={h - 6} textAnchor="middle" className="achart-axis">
                  {c.date.slice(8)}
                </text>
              )}
              <circle
                cx={c.x}
                cy={c.y}
                r={hovered === i ? 5 : 3.2}
                fill={hovered === i ? '#a87928' : 'var(--panel)'}
                stroke="#a87928"
                strokeWidth="2"
                style={{ cursor: 'pointer', transition: 'r .12s ease' }}
                onMouseEnter={(e) => {
                  setHovered(i);
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                  if (rect) {
                    setTip({
                      title: c.label,
                      detail: `${c.pct}% (${c.present}/${c.headcount} present)`,
                      x: e.clientX - rect.left,
                      y: e.clientY - rect.top,
                    });
                  }
                }}
              />
            </g>
          );
        })}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  );
}

export function GroupedBarChart({
  groups,
  seriesA,
  seriesB,
  fmt = (v: number) => String(v),
  empty = 'No data available.',
}: {
  groups: { label: string; fullLabel: string; a: number; b: number }[];
  seriesA: { name: string; color: string };
  seriesB: { name: string; color: string };
  fmt?: (v: number) => string;
  empty?: string;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [tip, setTip] = useState<TooltipState>(null);

  if (!groups.length) return <div className="achart-empty">{empty}</div>;

  const w = 360;
  const h = 148;
  const padL = 42;
  const padR = 10;
  const padT = 12;
  const padB = 22;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const maxVal = Math.max(1, ...groups.flatMap((g) => [g.a, g.b]));
  const slotW = innerW / groups.length;
  const barW = Math.min(14, Math.max(7, slotW * 0.26));

  const formatAxis = (v: number) => {
    if (v >= 100_000_00) return `${(v / 100_000_00).toFixed(1)}Cr`;
    if (v >= 1_00_000) return `${(v / 1_00_000).toFixed(0)}L`;
    if (v >= 1000) return `${(v / 1000).toFixed(0)}k`;
    return String(v);
  };

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="achart-inline-leg">
        <span><i className="achart-dot" style={{ background: seriesA.color }} /> {seriesA.name}</span>
        <span><i className="achart-dot" style={{ background: seriesB.color }} /> {seriesB.name}</span>
      </div>
      <div className="achart-rel" onMouseLeave={() => { setHovered(null); setTip(null); }}>
        <svg viewBox={`0 0 ${w} ${h}`} className="achart-svg" role="img" aria-label={`${seriesA.name} vs ${seriesB.name}`}>
          {[0, 0.5, 1].map((ratio) => {
            const val = Math.round(maxVal * ratio);
            const y = padT + innerH - ratio * innerH;
            return (
              <g key={ratio}>
                <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--line)" strokeDasharray="3 3" />
                <text x={padL - 5} y={y + 3} textAnchor="end" className="achart-axis">
                  {fmt(val).startsWith('₹') ? `₹${formatAxis(Math.round(val / 100))}` : formatAxis(val)}
                </text>
              </g>
            );
          })}

          {groups.map((g, idx) => {
            const cx = padL + slotW * idx + slotW / 2;
            const hA = g.a > 0 ? Math.max(3, (g.a / maxVal) * innerH) : 0;
            const hB = g.b > 0 ? Math.max(3, (g.b / maxVal) * innerH) : 0;
            const active = hovered === idx;
            return (
              <g
                key={g.fullLabel}
                style={{ cursor: 'pointer', opacity: hovered !== null && !active ? 0.55 : 1, transition: 'opacity .12s ease' }}
                onMouseEnter={(e) => {
                  setHovered(idx);
                  const rect = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                  if (rect) {
                    setTip({
                      title: g.fullLabel,
                      detail: `${seriesA.name}: ${fmt(g.a)} · ${seriesB.name}: ${fmt(g.b)}`,
                      x: e.clientX - rect.left,
                      y: e.clientY - rect.top,
                    });
                  }
                }}
              >
                <rect x={cx - slotW / 2} y={padT} width={slotW} height={innerH} fill="transparent" />
                <rect
                  x={cx - barW - 2}
                  y={padT + innerH - hA}
                  width={barW}
                  height={hA}
                  rx="3"
                  fill={seriesA.color}
                />
                <rect
                  x={cx + 2}
                  y={padT + innerH - hB}
                  width={barW}
                  height={hB}
                  rx="3"
                  fill={seriesB.color}
                />
                <text x={cx} y={h - 6} textAnchor="middle" className="achart-axis">
                  {g.label}
                </text>
              </g>
            );
          })}
        </svg>
        <ChartTooltip tip={tip} />
      </div>
    </div>
  );
}
