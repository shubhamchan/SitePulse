/* One building = all its floors, in one compact card: a summary line, then the activities as a table
 * (the most behind first, six at a time), as a chart, or as progress over time. */
import { Fragment, useState } from 'react';
import { FiChevronDown, FiChevronRight } from 'react-icons/fi';
import { ChartCard, GroupedBars, LineChart } from './dashCharts.jsx';
import { Segmented } from './ui.jsx';
import { PlanBar } from './charts.jsx';
import { COLORS, num, pct, dshort } from '../lib/dash.js';

const LIMIT = 6;
const doneText = (t) => (t.measure === 'quantity' ? `${num(t.done)} / ${num(t.total)} ${t.unit || ''}` : `avg of ${t.floors} floor${t.floors === 1 ? '' : 's'}`);
const pts = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${num(v)} pts`);
// the most behind first: floors behind, then furthest below plan, then least done
const order = (a, z) => (z.behindFloors || 0) - (a.behindFloors || 0) || (a.variancePts ?? 0) - (z.variancePts ?? 0) || (a.actualPct ?? 0) - (z.actualPct ?? 0);

export default function BuildingRollup({ rollup, name, asOf }) {
  const [open, setOpen] = useState({});
  const [view, setView] = useState('table');
  const [all, setAll] = useState(false);
  if (!rollup) return null;
  const o = rollup.overall;
  const types = [...rollup.byType].sort(order);
  const shown = all ? types : types.slice(0, LIMIT);
  const tl = (rollup.timeline || []).filter((p) => p.actualPct != null || p.plannedPct != null);
  const behindPlan = o.plannedPct != null && o.actualPct != null && o.actualPct < o.plannedPct - 5;
  const views = [{ value: 'table', label: 'Table' }, { value: 'chart', label: 'Chart' }, ...(tl.length > 1 ? [{ value: 'trend', label: 'Over time' }] : [])];
  return (
    <ChartCard title={`${name ? `${name} · ` : ''}activities, all floors together`} asOf={asOf}
      note={view === 'table' ? 'the most behind first · click a row for its floors' : 'quantity: floors added up · %: average of the floors'}
      actions={<Segmented value={view} onChange={setView} options={views} />}>
      <div className="rollup-strip">
        <span className={behindPlan ? 'bad' : ''}><strong>{pct(o.actualPct)}</strong> complete</span>
        <span><strong>{pct(o.plannedPct)}</strong> planned till date</span>
        <span><strong>{num(o.activities, 0)}</strong> activities · {o.types} type{o.types === 1 ? '' : 's'} · {o.floorCount || 0} floor{o.floorCount === 1 ? '' : 's'}</span>
        <span className={o.behind ? 'bad' : 'good'}><strong>{num(o.behind, 0)}</strong> behind plan</span>
        {o.completed > 0 && <span><strong>{num(o.completed, 0)}</strong> completed</span>}
      </div>

      {view === 'chart' && (
        <GroupedBars height={240} categories={types.map((t) => t.activity)} format={(v) => num(v, 0)}
          series={[{ name: 'Planned till date', color: COLORS.planned, values: types.map((t) => t.plannedPct) }, { name: 'Actual', color: COLORS.achieved, values: types.map((t) => t.actualPct) }]} />
      )}
      {view === 'trend' && (
        <LineChart height={230} labels={tl.map((p) => dshort(p.date))} format={(v) => num(v, 0)} yMax={100}
          series={[{ name: 'Planned', color: COLORS.planned, values: tl.map((p) => p.plannedPct) }, { name: 'Actual', color: COLORS.achieved, values: tl.map((p) => p.actualPct) }]} />
      )}
      {view === 'table' && (
        <>
          <div className="table-wrap">
            <table className="table compact rollup-table">
              <thead><tr><th>Activity</th><th className="right">Floors</th><th className="rollup-progress">Progress <span className="muted small">(| = plan)</span></th><th>Done</th><th className="right">Vs plan</th><th className="right">Behind</th><th>Last reason</th></tr></thead>
              <tbody>
                {shown.map((t) => (
                  <Fragment key={t.key}>
                    <tr className="clickable" onClick={() => setOpen({ ...open, [t.key]: !open[t.key] })}>
                      <td className="rollup-name" title={t.activity}><span className="inline-icon">{open[t.key] ? <FiChevronDown /> : <FiChevronRight />}</span> <strong>{t.activity}</strong></td>
                      <td className="right">{t.floors}</td>
                      <td><PlanBar percent={t.actualPct || 0} plannedPercent={t.plannedPct} behind={t.behindFloors > 0} /></td>
                      <td className="nowrap small">{doneText(t)}</td>
                      <td className={`right nowrap ${t.variancePts < -5 ? 'danger-text' : ''}`}>{pts(t.variancePts)}</td>
                      <td className={`right nowrap ${t.behindFloors ? 'danger-text' : ''}`}>{t.behindFloors} of {t.floors}</td>
                      <td className="rollup-reason small" title={t.lastReason ? `${t.lastReason.text}${t.lastReason.floor ? ` (${t.lastReason.floor})` : ''}` : ''}>
                        {t.lastReason ? <>“{t.lastReason.text}” <span className="muted">{[t.lastReason.floor, t.lastReason.date && dshort(t.lastReason.date)].filter(Boolean).join(' · ')}</span></> : <span className="muted">—</span>}
                      </td>
                    </tr>
                    {open[t.key] && t.floorRows.map((f) => (
                      <tr key={f.id} className="sub-row">
                        <td className="small">↳ {f.floor}</td><td />
                        <td><PlanBar percent={f.actualPct || 0} plannedPercent={f.plannedPct} behind={f.behind} /></td>
                        <td className="small nowrap">{t.measure === 'quantity' ? `${num(f.done)} / ${num(f.total)} ${t.unit || ''}` : pct(f.actualPct)}</td>
                        <td className="right small">{f.plannedPct == null ? '—' : pts(Math.round((f.actualPct - f.plannedPct) * 10) / 10)}</td>
                        <td className="right small">{f.completed ? 'done' : f.behind ? <span className="danger-text">behind</span> : 'ok'}</td><td />
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {types.length > LIMIT && (
            <button type="button" className="link rollup-more" onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `Show all ${types.length} activities`}
            </button>
          )}
        </>
      )}
    </ChartCard>
  );
}
