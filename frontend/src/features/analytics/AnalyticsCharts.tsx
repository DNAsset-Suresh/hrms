import { useState } from 'react';
import {
  CHART_PALETTE,
  ChartTooltip,
  DonutChart,
  FunnelChart,
  HorizontalBarChart,
  type TooltipState,
} from './ChartPrimitives';

export { CHART_PALETTE, DonutChart, FunnelChart, HorizontalBarChart };

export function AreaLineChart({
  points,
  empty = 'No attendance data available.',
}: {
  readonly points: readonly {
    readonly date: string;
    readonly label: string;
    readonly pct: number;
    readonly present: number;
    readonly headcount: number;
  }[];
  readonly empty?: string;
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
  readonly groups: readonly { readonly label: string; readonly fullLabel: string; readonly a: number; readonly b: number }[];
  readonly seriesA: { readonly name: string; readonly color: string };
  readonly seriesB: { readonly name: string; readonly color: string };
  readonly fmt?: (v: number) => string;
  readonly empty?: string;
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
