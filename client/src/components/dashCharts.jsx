/* Dashboard charts (dependency-free SVG). Planned blue/grey, achieved green, expected orange dashed, behind red. */
import { useEffect, useRef, useState } from 'react';
import { COLORS, num, dlong, mon } from '../lib/dash.js';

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
/**
 * Y axis with round steps (1, 2, 2.5, 5 × 10ⁿ) and at most five ticks; whole steps when the data are whole
 * numbers (no "1, 1, 1, 0" from rounding). fixedMax: e.g. 100 for percentages.
 */
function niceScale(values, fixedMax, format = short) {
  const vals = values.filter((v) => v !== null && v !== undefined && Number.isFinite(v));
  const whole = vals.every((v) => Number.isInteger(v));
  const top = fixedMax || Math.max(0, ...vals);
  let max;
  let step;
  if (!top) { max = whole ? 4 : 1; step = whole ? 1 : 0.25; } else {
    const raw = top / 4;
    const p = 10 ** Math.floor(Math.log10(raw));
    const steps = whole && p <= 1 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
    step = steps.map((m) => m * p).find((x) => x >= raw - 1e-9);
    if (whole) step = Math.max(1, Math.round(step));
    max = fixedMax || Math.ceil(top / step - 1e-9) * step;
  }
  const ticks = [];
  for (let t = 0; t <= max + 1e-9; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
  const fmt = step < 1 ? (v) => num(v, 2) : format;
  // room on the left for the widest tick label
  const left = Math.max(34, Math.max(...ticks.map((t) => String(fmt(t)).length)) * 7 + 14);
  return { max, ticks, fmt, left };
}

/* ---------- x-axis labels: months on two lines ("Jan" / "2026"), thinned so they never overlap ---------- */
const MONTH_YY = /^([A-Z][a-z]{2}) (\d{2})$/; // what mon() gives: "Jan 26"
const PAD_B = 48; // room for two label lines under the axis
/** Show every n-th label: as many as fit side by side at the widest label's width. */
function tickEvery(labels, iw) {
  const widest = Math.max(...labels.map((l) => (MONTH_YY.test(l) ? 4 : Math.min(String(l).length, 14)) * 6.6 + 14));
  return Math.max(1, Math.ceil(labels.length / Math.max(1, Math.floor(iw / widest))));
}
/** Every n-th label and the last one; a label too close to the last one is left out instead of overlapping it. */
const showTick = (i, n, every) => i === n - 1 || (i % every === 0 && n - 1 - i >= every);
function TickLabel({ x, y, label }) {
  const m = MONTH_YY.exec(label);
  const text = String(label);
  return (
    <text x={x} y={y} textAnchor="middle" className="chart-axis">
      {m ? <><tspan x={x}>{m[1]}</tspan><tspan x={x} dy="13">{`20${m[2]}`}</tspan></> : (text.length > 14 ? `${text.slice(0, 13)}…` : text)}
    </text>
  );
}

/** A category label under a bar group: up to two lines that fit the band (full text on hover). */
function CatLabel({ x, y, label, width }) {
  const text = String(label);
  const fit = Math.max(4, Math.floor((width - 6) / 6.4));
  const words = text.split(/\s+/);
  const lines = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if (!cur) lines[lines.length - 1] = w;
    else if ((`${cur} ${w}`).length <= fit) lines[lines.length - 1] = `${cur} ${w}`;
    else lines.push(w);
  }
  const shown = lines.slice(0, 2).map((l, i) => (l.length > fit || (i === 1 && lines.length > 2) ? `${l.slice(0, Math.max(1, fit - 1))}…` : l));
  return (
    <text x={x} y={y} textAnchor="middle" className="chart-axis">
      <title>{text}</title>
      {shown.map((l, i) => <tspan key={i} x={x} dy={i ? 13 : 0}>{l}</tspan>)}
    </text>
  );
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
 * stacked: the series are stacked in one bar per category (2 px gap between the parts); the label is the total.
 */
export function GroupedBars({ categories, series, markers = [], refLine, height = 280, format = short, empty = 'No data for this selection.', stacked = false }) {
  const [ref, width] = useWidth();
  const has = series.some((s) => s.values.some((v) => v !== null && v !== undefined)) || markers.some((m) => m.values.some((v) => v !== null && v !== undefined));
  if (!categories.length || !has) return <div ref={ref} className="chart-empty">{empty}</div>;
  const totals = categories.map((_, ci) => series.reduce((t, s) => t + Math.max(0, Number(s.values[ci]) || 0), 0));
  const all = [...(stacked ? totals : series.flatMap((s) => s.values)), ...markers.flatMap((m) => m.values), refLine?.value];
  const sc = niceScale(all, undefined, format);
  const pad = { l: sc.left, r: markers.length ? 40 : 12, t: 18, b: PAD_B };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const { max, ticks } = sc;
  const y = (v) => pad.t + ih - (Math.min(v, max) / max) * ih;
  const band = iw / categories.length;
  const gw = Math.min(band * 0.72, (stacked ? 1 : series.length) * 46); // bars never wider than 46 px
  const bw = stacked ? gw : gw / series.length;
  const labelEvery = band >= 34 ? 1 : tickEvery(categories, iw);
  const showVals = categories.length * (stacked ? 1 : series.length) <= 24 && bw >= 18;
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label={series.map((s) => s.name).join(', ')}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="chart-grid" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="chart-axis">{sc.fmt(t)}</text>
          </g>
        ))}
        {categories.map((c, ci) => {
          const x0 = pad.l + ci * band + (band - gw) / 2;
          if (stacked) {
            let acc = 0;
            const parts = series.map((s) => { const v = Math.max(0, Number(s.values[ci]) || 0); const from = acc; acc += v; return { s, v, from }; }).filter((x) => x.v > 0);
            return (
              <g key={c}>
                {parts.map(({ s, v, from }, k) => {
                  const top = y(from + v);
                  const h = Math.max(0, y(from) - top - (k > 0 ? 2 : 0)); // a 2 px gap under each part above the first
                  return <rect key={s.name} x={x0 + 1} y={top} width={Math.max(1, gw - 2)} height={Math.max(h, 1)} rx="2" fill={s.color}><title>{`${c} · ${s.name}: ${num(v)}${parts.length > 1 ? ` (total ${num(totals[ci])})` : ''}`}</title></rect>;
                })}
                {showVals && totals[ci] > 0 && <text x={x0 + gw / 2} y={y(totals[ci]) - 4} textAnchor="middle" className="chart-val">{format(totals[ci])}</text>}
                {(labelEvery === 1 || showTick(ci, categories.length, labelEvery)) && (labelEvery === 1 ? <CatLabel x={pad.l + ci * band + band / 2} y={height - pad.b + 16} label={c} width={band} /> : <TickLabel x={pad.l + ci * band + band / 2} y={height - pad.b + 16} label={c} />)}
              </g>
            );
          }
          return (
            <g key={c}>
              {series.map((s, si) => {
                const v = s.values[ci];
                const x = x0 + si * bw;
                if (v === null || v === undefined) return null; // not reported: no bar, no label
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
              {(labelEvery === 1 || showTick(ci, categories.length, labelEvery)) && (labelEvery === 1 ? <CatLabel x={pad.l + ci * band + band / 2} y={height - pad.b + 16} label={c} width={band} /> : <TickLabel x={pad.l + ci * band + band / 2} y={height - pad.b + 16} label={c} />)}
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
  const sc = niceScale([...series.flatMap((s) => s.values), ...refLines.map((r) => r.value)], yMax, format);
  const pad = { l: sc.left, r: 16, t: 16, b: PAD_B };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const { max, ticks } = sc;
  const x = (i) => pad.l + (labels.length === 1 ? iw / 2 : (i / (labels.length - 1)) * iw);
  const y = (v) => pad.t + ih - (Math.min(v, max) / max) * ih;
  const paths = (vals) => {
    const segs = [];
    let cur = [];
    vals.forEach((v, i) => { if (v === null || v === undefined || !Number.isFinite(v)) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${x(i)},${y(v)}`); });
    if (cur.length) segs.push(cur);
    return segs;
  };
  const labelEvery = tickEvery(labels, iw);
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label={series.map((s) => s.name).join(', ')}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="chart-grid" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="chart-axis">{sc.fmt(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (showTick(i, labels.length, labelEvery) ? <TickLabel key={`${l}${i}`} x={x(i)} y={height - pad.b + 16} label={l} /> : null))}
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
export function ComboChart({ labels, bars, lines, height = 300, format = short, empty = 'No figures reported yet.' }) {
  const [ref, width] = useWidth();
  const any = [...bars, ...lines].some((s) => s.values.some((v) => v != null && v > 0));
  if (!labels.length || !any) return <div ref={ref} className="chart-empty">{empty}</div>;
  const L = niceScale(bars.flatMap((s) => s.values), undefined, format);
  // the right axis uses as many ticks as the left one, so their grid lines are the same
  const n = L.ticks.length - 1;
  const rawR = Math.max(0, ...lines.flatMap((s) => s.values).filter((v) => v != null && Number.isFinite(v))) / n || 1 / n;
  const pR = 10 ** Math.floor(Math.log10(rawR));
  const stepR = [1, 2, 2.5, 5, 10].map((m) => m * pR).find((x) => x >= rawR - 1e-9);
  const maxR = stepR * n;
  const ticksR = L.ticks.map((_, i) => Math.round(stepR * i * 1e6) / 1e6);
  const pad = { l: L.left, r: Math.max(40, Math.max(...ticksR.map((t) => String(format(t)).length)) * 7 + 14), t: 16, b: PAD_B };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const maxL = L.max;
  const band = iw / labels.length;
  const labelEvery = tickEvery(labels, iw);
  const gw = Math.min(band * 0.7, bars.length * 40);
  const bw = gw / bars.length;
  const yl = (v) => pad.t + ih - (v / maxL) * ih;
  const yr = (v) => pad.t + ih - (v / maxR) * ih;
  const cx = (i) => pad.l + i * band + band / 2;
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label="Monthly and cumulative">
        {L.ticks.map((t, i) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={yl(t)} y2={yl(t)} className="chart-grid" />
            <text x={pad.l - 6} y={yl(t) + 4} textAnchor="end" className="chart-axis">{L.fmt(t)}</text>
            <text x={width - pad.r + 6} y={yr(ticksR[i]) + 4} className="chart-axis">{format(ticksR[i])}</text>
          </g>
        ))}
        {labels.map((l, i) => (
          <g key={l}>
            {bars.map((s, si) => (s.values[i] == null ? null : <rect key={s.name} x={pad.l + i * band + (band - gw) / 2 + si * bw + 1} y={yl(s.values[i])} width={Math.max(1, bw - 2)} height={yl(0) - yl(s.values[i])} rx="2" fill={s.color}><title>{`${l} · ${s.name}: ${format(s.values[i])}`}</title></rect>))}
            {showTick(i, labels.length, labelEvery) && <TickLabel x={cx(i)} y={height - pad.b + 16} label={l} />}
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

// why a phase is expected when it is (tooltip)
const BASIS = {
  finished: 'finished',
  piling_rate: 'at the current piling rate',
  slab_cycle: 'from the average slab cycle so far',
  after_previous: 'moved by the delay of the phase before it',
  open: 'not finished and its baseline finish has passed: one more day late every day until it is marked finished',
  plan: 'on plan',
};
const daysText = (d) => `${d} day${d === 1 ? '' : 's'}`;
const dayAfter = (k) => new Date(new Date(`${k}T00:00:00Z`).getTime() + 864e5).toISOString().slice(0, 10);

/**
 * Program Gantt: the baseline phase bars, and under each the expected bar. The days an expected bar runs past its
 * baseline finish are drawn in red with "+N d", so a delay is seen at once — and it grows day by day while a phase
 * that should be finished is not.
 */
export function Gantt({ rows, today }) {
  const [ref, width] = useWidth(420);
  const all = rows.flatMap((r) => r.phases.flatMap((p) => [p.start, p.finish, p.expectedStart, p.expectedFinish])).filter(Boolean).concat(today ? [today] : []).sort();
  if (!all.length) return <div ref={ref} className="chart-empty">No program dates.</div>;
  const from = `${all[0].slice(0, 7)}-01`;
  const last = all[all.length - 1];
  const to = new Date(Date.UTC(+last.slice(0, 4), +last.slice(5, 7), 0)).toISOString().slice(0, 10);
  const span = (new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 864e5 + 1;
  const labelW = Math.min(130, width * 0.22);
  const iw = width - labelW - 14;
  const rowH = 50;
  const top = 26;
  const height = top + rows.length * rowH + 30;
  const xOf = (k) => labelW + ((new Date(`${k}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 864e5 / span) * iw;
  const end = (k) => xOf(dayAfter(k));
  const months = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 7));
  const every = Math.max(1, Math.ceil(months.length / Math.max(3, Math.floor(iw / 58))));
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label="Program Gantt chart: baseline and expected phases">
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
              {r.phases.map((p, j) => {
                const late = p.delayDays > 0;
                const ex0 = xOf(p.expectedStart);
                const ex1 = end(p.expectedFinish);
                const over0 = Math.max(ex0, end(p.finish)); // the part beyond the baseline finish: the days added
                const tip = `${p.name}: baseline ${dlong(p.start)} – ${dlong(p.finish)} · expected ${dlong(p.expectedStart)} – ${dlong(p.expectedFinish)}${late ? ` (${daysText(p.delayDays)} late)` : ''} — ${BASIS[p.basis] || BASIS.plan}`;
                const label = `${p.finished ? '✓ ' : ''}${late ? `+${p.delayDays} d` : ''}`.trim();
                const roomRight = width - ex1 > 50;
                return (
                  <g key={p.phase}>
                    <rect x={xOf(p.start)} y={y0 + 6} width={Math.max(2, end(p.finish) - xOf(p.start))} height={15} fill={COLORS.phase[j % 4]} stroke="#fff"><title>{`${p.name}: ${dlong(p.start)} – ${dlong(p.finish)} (baseline)`}</title></rect>
                    {end(p.finish) - xOf(p.start) > 26 && <text x={(xOf(p.start) + end(p.finish)) / 2} y={y0 + 17} textAnchor="middle" className="gantt-phase">P{p.phase}</text>}
                    <rect x={ex0} y={y0 + 25} width={Math.max(2, ex1 - ex0)} height={12} fill={late ? '#FBE4E2' : '#E3F4EA'} stroke={late ? COLORS.behind : COLORS.achieved} strokeDasharray={p.finished ? undefined : '4 3'}><title>{tip}</title></rect>
                    {late && ex1 > over0 && <rect x={over0} y={y0 + 25} width={Math.max(2, ex1 - over0)} height={12} fill={COLORS.behind} opacity={p.finished ? 0.6 : 0.9}><title>{tip}</title></rect>}
                    {label && <text x={roomRight ? ex1 + 4 : ex1 - 4} y={y0 + 35} textAnchor={roomRight ? 'start' : 'end'} className="gantt-delay" fill={late ? (roomRight ? COLORS.behind : '#fff') : COLORS.achieved}>{label}<title>{tip}</title></text>}
                  </g>
                );
              })}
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
      <Legend items={[{ name: 'Baseline (P1 piling · P2 structure · P3 PHE/MEP · P4 finishing)', color: COLORS.planned }, { name: 'Expected', color: COLORS.achieved, dashed: true }, { name: 'Days late (beyond the baseline)', color: COLORS.behind }, { name: 'Today', color: COLORS.behind, kind: 'marker' }]} />
    </div>
  );
}

/**
 * How late the building is: planned vs expected handover, the days late now, and how many days were added since
 * yesterday, in the last 7 and in the last 30 days — plus the phase that makes it late.
 */
export function DelaySummary({ delay }) {
  if (!delay) return null;
  const late = delay.days > 0;
  const ch = (v) => (v == null ? '—' : v > 0 ? `+${daysText(v)}` : v < 0 ? `−${daysText(-v)}` : 'no change');
  const tone = (v) => (v > 0 ? 'bad' : v < 0 ? 'good' : '');
  return (
    <div className="delay-summary">
      <div className="delay-tiles">
        <div className="delay-tile"><span>Planned handover</span><strong>{dlong(delay.plannedHandover)}</strong></div>
        <div className={`delay-tile ${late ? 'bad' : 'good'}`}><span>{delay.finished ? 'Handed over' : 'Expected handover'}</span><strong>{dlong(delay.expectedHandover)}</strong></div>
        <div className={`delay-tile ${late ? 'bad' : 'good'}`}><span>Late by</span><strong>{late ? daysText(delay.days) : 'On plan'}</strong></div>
        <div className={`delay-tile ${tone(delay.change?.day)}`}><span>Since yesterday</span><strong>{ch(delay.change?.day)}</strong></div>
        <div className={`delay-tile ${tone(delay.change?.week)}`}><span>Last 7 days</span><strong>{ch(delay.change?.week)}</strong></div>
        <div className={`delay-tile ${tone(delay.change?.month)}`}><span>Last 30 days</span><strong>{ch(delay.change?.month)}</strong></div>
      </div>
      {delay.cause && (
        <p className="delay-cause">
          Running late: <strong>Phase {delay.cause.phase} · {delay.cause.name}</strong> (+{daysText(delay.cause.days)}) — {BASIS[delay.cause.basis] || ''}.
          {delay.cause.basis === 'open' && ' Enter its "Finished on" date on the Buildings page once it is complete.'}
        </p>
      )}
    </div>
  );
}

/** Days late, day by day: one line per building (or the building and the phase that makes it late). */
export function DelayTrend({ lines, height = 240 }) {
  const dates = [...new Set(lines.flatMap((l) => l.dates))].sort();
  if (dates.length < 2) return <div className="chart-empty">The day-by-day delay appears from the second day of the program.</div>;
  const series = lines.map((l) => {
    const at = new Map(l.dates.map((d, i) => [d, l.values[i]]));
    return { name: l.name, color: l.color, dashed: l.dashed, values: dates.map((d) => (at.has(d) ? at.get(d) : null)) };
  });
  const lbl = dates.map((d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }));
  return <LineChart labels={lbl} series={series} height={height} format={(v) => num(v, 0)} />;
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
