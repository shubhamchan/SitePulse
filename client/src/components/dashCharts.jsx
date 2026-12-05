/* Dashboard charts (dependency-free SVG). Planned blue/grey, achieved green, expected orange dashed, behind red. */
import { useEffect, useRef, useState } from 'react';
import { COLORS, NR, num, dlong, mon } from '../lib/dash.js';

function useWidth(min = 280) {
  const ref = useRef(null);
  const [w, setW] = useState(640);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(min, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [min]);
  return [ref, w];
}
const short = (v) => {
  if (v === null || v === undefined) return '';
  const a = Math.abs(v);
  if (a >= 1e7) return `${(v / 1e7).toFixed(a >= 1e8 ? 0 : 1)}cr`;
  if (a >= 1e5) return `${(v / 1e5).toFixed(a >= 1e6 ? 0 : 1)}L`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(0)}k`;
  return num(v, a < 10 ? 1 : 0);
};
function niceMax(v) {
  if (!v || v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((m) => m >= v);
}

/** Card frame every chart sits in: title, unit and "Data as of". */
export function ChartCard({ title, unit, asOf, note, actions, children, className = '' }) {
  return (
    <section className={`card chart-card ${className}`}>
      <header className="chart-card-head">
        <div>
          <h2>{title}</h2>
          <div className="chart-meta">{[unit ? `Unit: ${unit}` : null, asOf ? `Data as of ${dlong(asOf)}` : null, note].filter(Boolean).join(' · ')}</div>
        </div>
        {actions && <div className="card-actions no-print">{actions}</div>}
      </header>
      <div className="chart-card-body">{children}</div>
    </section>
  );
}

export function Legend({ items }) {
  return (
    <div className="legend">
      {items.map((i) => (
        <span key={i.name} className="legend-item">
          {i.kind === 'line' || i.dashed ? (
            <svg width="22" height="10" aria-hidden="true"><line x1="1" y1="5" x2="21" y2="5" stroke={i.color} strokeWidth="2.5" strokeDasharray={i.dashed ? '5 3' : undefined} /></svg>
          ) : i.kind === 'marker' ? (
            <svg width="22" height="10" aria-hidden="true"><line x1="3" y1="5" x2="19" y2="5" stroke={i.color} strokeWidth="3" /></svg>
          ) : <span className="legend-swatch" style={{ background: i.color }} />}
          {i.name}
        </span>
      ))}
    </div>
  );
}

/**
 * Grouped bars per category, optional markers (e.g. total scope) and a horizontal reference line.
 * series: [{ name, color, values }]; markers: [{ name, color, values }]; refLine: { value, label, color }
 */
export function GroupedBars({ categories, series, markers = [], refLine, height = 280, format = short, empty = 'No data for this selection.' }) {
  const [ref, width] = useWidth();
  if (!categories.length) return <div ref={ref} className="chart-empty">{empty}</div>;
  const pad = { l: 48, r: 12, t: 18, b: 40 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const all = [...series.flatMap((s) => s.values), ...markers.flatMap((m) => m.values), refLine?.value].filter((v) => v !== null && v !== undefined);
  const max = niceMax(Math.max(1, ...all));
  const y = (v) => pad.t + ih - (v / max) * ih;
  const band = iw / categories.length;
  const gw = band * 0.78;
  const bw = gw / series.length;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => max * f);
  const labelEvery = Math.max(1, Math.ceil(categories.length / Math.max(2, Math.floor(iw / 64))));
  const showVals = categories.length * series.length <= 24 && bw >= 18;
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label={series.map((s) => s.name).join(', ')}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="chart-grid" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="chart-axis">{short(t)}</text>
          </g>
        ))}
        {categories.map((c, ci) => {
          const x0 = pad.l + ci * band + (band - gw) / 2;
          return (
            <g key={c}>
              {series.map((s, si) => {
                const v = s.values[ci];
                const x = x0 + si * bw;
                if (v === null || v === undefined) {
                  return <text key={s.name} x={x + bw / 2} y={y(0) - 4} textAnchor="middle" className="chart-nr" transform={`rotate(-90 ${x + bw / 2} ${y(0) - 4})`}>{NR}</text>;
                }
                return (
                  <g key={s.name}>
                    <rect x={x + 1} y={y(Math.max(0, v))} width={Math.max(1, bw - 2)} height={Math.max(0, y(0) - y(Math.max(0, v)))} rx="2" fill={s.colors ? s.colors[ci] : s.color}><title>{`${c} · ${s.name}: ${num(v)}`}</title></rect>
                    {showVals && <text x={x + bw / 2} y={y(Math.max(0, v)) - 4} textAnchor="middle" className="chart-val">{format(v)}</text>}
                  </g>
                );
              })}
              {markers.map((m) => (m.values[ci] === null || m.values[ci] === undefined ? null : (
                <g key={m.name}>
                  <line x1={x0 - 4} x2={x0 + gw + 4} y1={y(m.values[ci])} y2={y(m.values[ci])} stroke={m.color} strokeWidth="3" />
                  <text x={x0 + gw + 6} y={y(m.values[ci]) + 4} className="chart-val">{format(m.values[ci])}</text>
                  <title>{`${c} · ${m.name}: ${num(m.values[ci])}`}</title>
                </g>
              )))}
              {ci % labelEvery === 0 && <text x={pad.l + ci * band + band / 2} y={height - pad.b + 16} textAnchor="middle" className="chart-axis">{c.length > 14 ? `${c.slice(0, 13)}…` : c}</text>}
            </g>
          );
        })}
        {refLine && (
          <g>
            <line x1={pad.l} x2={width - pad.r} y1={y(refLine.value)} y2={y(refLine.value)} stroke={refLine.color || COLORS.behind} strokeWidth="1.8" strokeDasharray="6 4" />
            <text x={width - pad.r} y={y(refLine.value) - 5} textAnchor="end" className="chart-axis" fill={refLine.color || COLORS.behind}>{refLine.label}</text>
          </g>
        )}
      </svg>
      <Legend items={[...series.map((s) => ({ name: s.name, color: s.color })), ...markers.map((m) => ({ name: m.name, color: m.color, kind: 'marker' })), ...(refLine ? [{ name: refLine.label, color: refLine.color || COLORS.behind, dashed: true }] : [])]} />
    </div>
  );
}

/** Lines over categorical labels; nulls leave gaps. series: [{ name, color, values, dashed }] */
export function LineChart({ labels, series, height = 280, refLines = [], yMax, format = short, markToday }) {
  const [ref, width] = useWidth();
  const has = series.some((s) => s.values.some((v) => v !== null && v !== undefined));
  if (!labels.length || !has) return <div ref={ref} className="chart-empty">No data for this selection.</div>;
  const pad = { l: 50, r: 14, t: 16, b: 40 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const all = [...series.flatMap((s) => s.values), ...refLines.map((r) => r.value)].filter((v) => v !== null && v !== undefined && Number.isFinite(v));
  const max = yMax || niceMax(Math.max(1, ...all));
  const x = (i) => pad.l + (labels.length === 1 ? iw / 2 : (i / (labels.length - 1)) * iw);
  const y = (v) => pad.t + ih - (Math.min(v, max) / max) * ih;
  const paths = (vals) => {
    const segs = [];
    let cur = [];
    vals.forEach((v, i) => { if (v === null || v === undefined || !Number.isFinite(v)) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${x(i)},${y(v)}`); });
    if (cur.length) segs.push(cur);
    return segs;
  };
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => max * f);
  const labelEvery = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor(iw / 62))));
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label={series.map((s) => s.name).join(', ')}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="chart-grid" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="chart-axis">{format(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (i % labelEvery === 0 || i === labels.length - 1 ? <text key={`${l}${i}`} x={x(i)} y={height - pad.b + 16} textAnchor="middle" className="chart-axis">{l}</text> : null))}
        {markToday != null && <g><line x1={x(markToday)} x2={x(markToday)} y1={pad.t} y2={pad.t + ih} stroke={COLORS.muted} strokeDasharray="2 3" /><text x={x(markToday) + 4} y={pad.t + 10} className="chart-axis">As of</text></g>}
        {refLines.map((r) => <line key={r.name} x1={pad.l} x2={width - pad.r} y1={y(r.value)} y2={y(r.value)} stroke={r.color} strokeWidth="1.5" strokeDasharray="6 4" />)}
        {series.map((s) => (
          <g key={s.name}>
            {paths(s.values).map((seg, k) => <polyline key={k} points={seg.join(' ')} fill="none" stroke={s.color} strokeWidth="2.4" strokeDasharray={s.dashed ? '7 5' : undefined} strokeLinejoin="round" />)}
            {!s.dashed && s.values.length <= 40 && s.values.map((v, i) => (v === null || v === undefined || !Number.isFinite(v) ? null : <circle key={i} cx={x(i)} cy={y(v)} r="3" fill={s.color}><title>{`${labels[i]} · ${s.name}: ${num(v, 2)}`}</title></circle>))}
          </g>
        ))}
      </svg>
      <Legend items={[...series.map((s) => ({ name: s.name, color: s.color, kind: 'line', dashed: s.dashed })), ...refLines.map((r) => ({ name: r.name, color: r.color, dashed: true }))]} />
    </div>
  );
}

/** Bars (left axis) with lines on a secondary right axis (e.g. monthly vs cumulative invoice). */
export function ComboChart({ labels, bars, lines, height = 300, format = short }) {
  const [ref, width] = useWidth();
  if (!labels.length) return <div ref={ref} className="chart-empty">No data for this selection.</div>;
  const pad = { l: 50, r: 54, t: 16, b: 40 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const maxL = niceMax(Math.max(1, ...bars.flatMap((s) => s.values).filter((v) => v != null)));
  const maxR = niceMax(Math.max(1, ...lines.flatMap((s) => s.values).filter((v) => v != null)));
  const band = iw / labels.length;
  const gw = band * 0.7;
  const bw = gw / bars.length;
  const yl = (v) => pad.t + ih - (v / maxL) * ih;
  const yr = (v) => pad.t + ih - (v / maxR) * ih;
  const cx = (i) => pad.l + i * band + band / 2;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label="Monthly and cumulative">
        {ticks.map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={width - pad.r} y1={yl(maxL * f)} y2={yl(maxL * f)} className="chart-grid" />
            <text x={pad.l - 6} y={yl(maxL * f) + 4} textAnchor="end" className="chart-axis">{format(maxL * f)}</text>
            <text x={width - pad.r + 6} y={yr(maxR * f) + 4} className="chart-axis">{format(maxR * f)}</text>
          </g>
        ))}
        {labels.map((l, i) => (
          <g key={l}>
            {bars.map((s, si) => (s.values[i] == null ? null : <rect key={s.name} x={pad.l + i * band + (band - gw) / 2 + si * bw + 1} y={yl(s.values[i])} width={bw - 2} height={yl(0) - yl(s.values[i])} rx="2" fill={s.color}><title>{`${l} · ${s.name}: ${format(s.values[i])}`}</title></rect>))}
            <text x={cx(i)} y={height - pad.b + 16} textAnchor="middle" className="chart-axis">{l}</text>
          </g>
        ))}
        {lines.map((s) => {
          const pts = s.values.map((v, i) => (v == null ? null : `${cx(i)},${yr(v)}`)).filter(Boolean);
          return (
            <g key={s.name}>
              <polyline points={pts.join(' ')} fill="none" stroke={s.color} strokeWidth="2.4" strokeDasharray={s.dashed ? '7 5' : undefined} />
              {s.values.map((v, i) => (v == null ? null : <circle key={i} cx={cx(i)} cy={yr(v)} r="3" fill={s.color}><title>{`${labels[i]} · ${s.name}: ${format(v)}`}</title></circle>))}
            </g>
          );
        })}
      </svg>
      <Legend items={[...bars.map((s) => ({ name: s.name, color: s.color })), ...lines.map((s) => ({ name: `${s.name} (right axis)`, color: s.color, kind: 'line', dashed: s.dashed }))]} />
    </div>
  );
}

/** Program Gantt: baseline phase bars and expected bars underneath, with a "today" line. */
export function Gantt({ rows, today }) {
  const [ref, width] = useWidth(420);
  const all = rows.flatMap((r) => r.phases.flatMap((p) => [p.start, p.finish, p.expectedStart, p.expectedFinish])).filter(Boolean).sort();
  if (!all.length) return <div ref={ref} className="chart-empty">No program dates.</div>;
  const from = `${all[0].slice(0, 7)}-01`;
  const last = all[all.length - 1];
  const to = new Date(Date.UTC(+last.slice(0, 4), +last.slice(5, 7), 0)).toISOString().slice(0, 10);
  const span = (new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 864e5 + 1;
  const labelW = Math.min(130, width * 0.22);
  const iw = width - labelW - 14;
  const rowH = 46;
  const top = 26;
  const height = top + rows.length * rowH + 30;
  const xOf = (k) => labelW + ((new Date(`${k}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 864e5 / span) * iw;
  const end = (k) => xOf(new Date(new Date(`${k}T00:00:00Z`).getTime() + 864e5).toISOString().slice(0, 10));
  const months = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 7));
  const every = Math.max(1, Math.ceil(months.length / Math.max(3, Math.floor(iw / 58))));
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label="Program Gantt chart">
        {months.map((m, i) => (i % every === 0 ? (
          <g key={m}>
            <line x1={xOf(`${m}-01`)} x2={xOf(`${m}-01`)} y1={top - 6} y2={height - 26} className="chart-grid" />
            <text x={xOf(`${m}-01`) + 3} y={top - 10} className="chart-axis">{mon(m)}</text>
          </g>
        ) : null))}
        {rows.map((r, i) => {
          const y0 = top + i * rowH;
          return (
            <g key={r.label}>
              <text x={0} y={y0 + rowH / 2 + 4} className="gantt-label">{r.label.length > 16 ? `${r.label.slice(0, 15)}…` : r.label}</text>
              {r.phases.map((p, j) => (
                <g key={p.phase}>
                  <rect x={xOf(p.start)} y={y0 + 6} width={Math.max(2, end(p.finish) - xOf(p.start))} height={15} fill={COLORS.phase[j % 4]} stroke="#fff"><title>{`${p.name}: ${dlong(p.start)} – ${dlong(p.finish)} (baseline)`}</title></rect>
                  {end(p.finish) - xOf(p.start) > 26 && <text x={(xOf(p.start) + end(p.finish)) / 2} y={y0 + 17} textAnchor="middle" className="gantt-phase">P{p.phase}</text>}
                  <rect x={xOf(p.expectedStart)} y={y0 + 24} width={Math.max(2, end(p.expectedFinish) - xOf(p.expectedStart))} height={11} fill={p.delayDays > 0 ? '#FBE3CF' : '#E3F4EA'} stroke={p.delayDays > 0 ? COLORS.expected : COLORS.achieved} strokeDasharray="4 3"><title>{`${p.name}: expected ${dlong(p.expectedStart)} – ${dlong(p.expectedFinish)}${p.delayDays ? ` (${p.delayDays} days late)` : ''}`}</title></rect>
                </g>
              ))}
            </g>
          );
        })}
        {today && today >= from && today <= to && (
          <g>
            <line x1={xOf(today)} x2={xOf(today)} y1={top - 6} y2={height - 24} stroke={COLORS.behind} strokeWidth="2" />
            <text x={xOf(today)} y={height - 10} textAnchor="middle" className="chart-axis" fill={COLORS.behind}>Today</text>
          </g>
        )}
      </svg>
      <Legend items={[{ name: 'Baseline (P1 piling · P2 structure · P3 PHE/MEP · P4 finishing)', color: COLORS.planned }, { name: 'Expected', color: COLORS.expected, dashed: true }, { name: 'Today', color: COLORS.behind, kind: 'marker' }]} />
    </div>
  );
}

/** Recurrence timeline: one row per constraint type, a dot on each day it was reported. */
export function DotTimeline({ rows, from, to, colorOf = () => COLORS.behind }) {
  const [ref, width] = useWidth(420);
  if (!rows.length) return <div ref={ref} className="chart-empty">No constraints in this period.</div>;
  const day = (k) => Math.round((new Date(`${k}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 864e5);
  const span = day(to) + 1;
  const labelW = Math.min(210, width * 0.32);
  const iw = width - labelW - 12;
  const rowH = 24;
  const top = 22;
  const height = top + rows.length * rowH + 8;
  const x = (k) => labelW + ((day(k) + 0.5) / span) * iw;
  const months = [];
  for (let d = new Date(`${from.slice(0, 7)}-01T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 10));
  const r = Math.max(2.5, Math.min(5, iw / span / 2.2));
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label="Days each constraint was reported">
        {months.map((m) => (m >= from ? <g key={m}><line x1={x(m)} x2={x(m)} y1={top - 6} y2={height - 6} className="chart-grid" /><text x={x(m) + 3} y={top - 10} className="chart-axis">{mon(m)}</text></g> : null))}
        {rows.map((row, i) => {
          const y = top + i * rowH + rowH / 2;
          return (
            <g key={row.id}>
              {i % 2 === 0 && <rect x={0} y={top + i * rowH} width={width} height={rowH} fill="#f6f7f9" />}
              <text x={4} y={y + 4} className="gantt-label">{row.label.length > 30 ? `${row.label.slice(0, 29)}…` : row.label}</text>
              {row.dates.filter((d) => d >= from && d <= to).map((d) => <circle key={d} cx={x(d)} cy={y} r={r} fill={colorOf(row)}><title>{`${row.label}: ${dlong(d)}`}</title></circle>)}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
