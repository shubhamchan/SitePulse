/* Small dependency-free SVG charts sized to their container. */
import { useEffect, useRef, useState } from 'react';

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}
const fmt = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 }));
const shortDate = (k) => new Date(`${k}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

/** Planned (dashed) vs actual (solid) cumulative progress over time. */
export function PlanActualChart({ points, unit, height = 260 }) {
  const [ref, width] = useWidth();
  const pad = { l: 52, r: 16, t: 16, b: 34 };
  const data = (points || []).filter((p) => p.planned != null || p.actual != null);
  if (!data.length) return <div ref={ref} className="chart-empty">No plan or progress data yet.</div>;
  const max = Math.max(1, ...data.map((p) => Math.max(p.planned ?? 0, p.actual ?? 0)));
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const x = (i) => pad.l + (data.length === 1 ? iw / 2 : (i / (data.length - 1)) * iw);
  const y = (v) => pad.t + ih - (v / max) * ih;
  const line = (key) => data.map((p, i) => (p[key] == null ? null : `${x(i)},${y(p[key])}`)).filter(Boolean).join(' ');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  const labelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iw / 70))));
  const last = [...data].reverse().find((p) => p.actual != null);
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label="Planned versus actual progress">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="chart-grid" />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" className="chart-axis">{fmt(t)}</text>
          </g>
        ))}
        {data.map((p, i) => ((i % labelEvery === 0 && data.length - 1 - i >= labelEvery * 0.7) || i === data.length - 1) && (
          <text key={p.date} x={x(i)} y={height - 10} textAnchor="middle" className="chart-axis">{shortDate(p.date)}</text>
        ))}
        <polyline points={line('planned')} className="chart-line planned" />
        <polyline points={line('actual')} className="chart-line actual" />
        {last && <circle cx={x(data.indexOf(last))} cy={y(last.actual)} r="4.5" className="chart-dot" />}
      </svg>
      <div className="chart-legend"><span className="lg planned" />Planned{unit ? ` (${unit})` : ''}<span className="lg actual" />Actual{last ? `: ${fmt(last.actual)}` : ''}</div>
    </div>
  );
}

/** Daily output vs target, one pair of bars per update. */
export function DailyBars({ rows, unit, height = 220 }) {
  const [ref, width] = useWidth();
  const data = (rows || []).filter((r) => r.actual != null || r.target != null).slice(-14);
  if (!data.length) return <div ref={ref} className="chart-empty">No daily output recorded yet.</div>;
  const pad = { l: 40, r: 10, t: 18, b: 30 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const max = Math.max(1, ...data.map((d) => Math.max(d.actual ?? 0, d.target ?? 0)));
  const gw = iw / data.length;
  const bw = Math.min(22, gw * 0.32);
  const y = (v) => pad.t + ih - (v / max) * ih;
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label="Daily output versus target">
        <line x1={pad.l} x2={width - pad.r} y1={y(0)} y2={y(0)} className="chart-grid" />
        {data.map((d, i) => {
          const cx = pad.l + gw * i + gw / 2;
          const short = d.target != null && d.actual != null && d.actual < d.target;
          return (
            <g key={`${d.label}-${i}`}>
              {d.target != null && <rect x={cx - bw - 1} y={y(d.target)} width={bw} height={y(0) - y(d.target)} className="bar target" rx="2" />}
              {d.actual != null && <rect x={cx + 1} y={y(d.actual)} width={bw} height={y(0) - y(d.actual)} className={`bar actual ${short ? 'short' : ''}`} rx="2" />}
              {d.actual != null && <text x={cx + 1 + bw / 2} y={y(d.actual) - 4} textAnchor="middle" className="chart-value">{fmt(d.actual)}</text>}
              <text x={cx} y={height - 10} textAnchor="middle" className="chart-axis">{d.label}</text>
            </g>
          );
        })}
      </svg>
      <div className="chart-legend"><span className="lg target" />Target{unit ? ` (${unit})` : ''}<span className="lg actual" />Actual<span className="lg short" />Below target</div>
    </div>
  );
}

/** Progress bar with a marker for where the plan says it should be. */
export function PlanBar({ percent = 0, plannedPercent = null, behind }) {
  const p = Math.max(0, Math.min(100, percent));
  const pl = plannedPercent == null ? null : Math.max(0, Math.min(100, plannedPercent));
  return (
    <div className="planbar" title={pl == null ? `${p}% complete` : `${p}% complete · plan ${pl}%`}>
      <div className="planbar-track">
        <div className={`planbar-fill ${behind ? 'behind' : ''} ${p >= 100 ? 'done' : ''}`} style={{ width: `${p}%` }} />
        {pl != null && <div className="planbar-marker" style={{ left: `${pl}%` }} />}
      </div>
      <span className="planbar-label">{fmt(p)}%</span>
    </div>
  );
}
