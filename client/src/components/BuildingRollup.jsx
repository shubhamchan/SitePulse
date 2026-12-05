/* One building = all its floors: building % complete, each activity with all floors together, and progress over time. */
import { Fragment, useState } from 'react';
import { FiChevronDown, FiChevronRight } from 'react-icons/fi';
import { ChartCard, GroupedBars, LineChart } from './dashCharts.jsx';
import { Kpi } from './DashboardShell.jsx';
import { PlanBar } from './charts.jsx';
import { COLORS, num, pct, dshort } from '../lib/dash.js';

const doneText = (t) => (t.measure === 'quantity' ? `${num(t.done)} / ${num(t.total)} ${t.unit || ''}` : `avg of ${t.floors} floor${t.floors === 1 ? '' : 's'}`);
const pts = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${num(v)} pts`);

export default function BuildingRollup({ rollup, name, asOf, compact = false }) {
  const [open, setOpen] = useState({});
  if (!rollup) return null;
  const o = rollup.overall;
  const types = rollup.byType;
  const tl = (rollup.timeline || []).filter((p) => p.actualPct != null || p.plannedPct != null);
  const behindPlan = o.plannedPct != null && o.actualPct != null && o.actualPct < o.plannedPct - 5;
  return (
    <>
      <div className="dkpi-row">
        <Kpi label={`${name ? `${name} · ` : ''}% complete`} value={pct(o.actualPct)} sub={`all activities, all ${o.floorCount || ''} floors together`} tone={behindPlan ? 'danger' : 'neutral'} />
        <Kpi label="Planned till date" value={pct(o.plannedPct)} sub={o.planCoverage ? `${o.planCoverage} activities have plan dates` : ''} />
        <Kpi label="Activities" value={num(o.activities, 0)} sub={`${o.types} type${o.types === 1 ? '' : 's'} · ${o.completed} completed`} />
        <Kpi label="Behind plan" value={num(o.behind, 0)} sub="activity-floors" tone={o.behind ? 'danger' : 'success'} />
      </div>
      <div className={compact ? '' : 'dash-grid'}>
        <ChartCard title={`${name || 'Building'}: each activity, all floors together`} unit="% complete" asOf={asOf} note="quantity: floors added up · %: average of the floors">
          <GroupedBars categories={types.map((t) => t.activity)} format={(v) => num(v, 0)}
            series={[{ name: 'Planned till date', color: COLORS.planned, values: types.map((t) => t.plannedPct) }, { name: 'Actual', color: COLORS.achieved, values: types.map((t) => t.actualPct) }]} />
        </ChartCard>
        {tl.length > 1 && (
          <ChartCard title={`${name || 'Building'}: % complete over time`} unit="% complete (all activities, all floors)" asOf={asOf}>
            <LineChart labels={tl.map((p) => dshort(p.date))} format={(v) => num(v, 0)} yMax={100}
              series={[{ name: 'Planned', color: COLORS.planned, values: tl.map((p) => p.plannedPct) }, { name: 'Actual', color: COLORS.achieved, values: tl.map((p) => p.actualPct) }]} />
          </ChartCard>
        )}
      </div>
      <ChartCard title="Activities, all floors together" asOf={asOf} note="click a row to see its floors">
        <div className="table-wrap">
          <table className="table compact rollup-table">
            <thead><tr><th>Activity</th><th className="right">Floors</th><th style={{ width: '22%' }}>Progress <span className="muted small">(| = plan)</span></th><th>Done</th><th className="right">Vs plan</th><th className="right">Floors behind</th><th>Last reason</th></tr></thead>
            <tbody>
              {types.map((t) => (
                <Fragment key={t.key}>
                  <tr className="clickable" onClick={() => setOpen({ ...open, [t.key]: !open[t.key] })}>
                    <td><span className="inline-icon">{open[t.key] ? <FiChevronDown /> : <FiChevronRight />}</span> <strong>{t.activity}</strong></td>
                    <td className="right">{t.floors}</td>
                    <td><PlanBar percent={t.actualPct || 0} plannedPercent={t.plannedPct} behind={t.behindFloors > 0} /></td>
                    <td className="nowrap">{doneText(t)}</td>
                    <td className={`right nowrap ${t.variancePts < -5 ? 'danger-text' : ''}`}>{pts(t.variancePts)}</td>
                    <td className={`right ${t.behindFloors ? 'danger-text' : ''}`}>{t.behindFloors} of {t.floors}</td>
                    <td className="small">{t.lastReason ? <>“{t.lastReason.text}”<div className="muted">{[t.lastReason.floor, t.lastReason.date && dshort(t.lastReason.date)].filter(Boolean).join(' · ')}</div></> : <span className="muted">—</span>}</td>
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
      </ChartCard>
    </>
  );
}
