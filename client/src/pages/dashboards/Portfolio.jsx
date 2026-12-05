/* Dashboard 1: Portfolio — concrete, slab, slab cycle, program and CSR manpower across buildings. */
import { Link } from 'react-router-dom';
import DashboardShell, { DashFilters, Kpi } from '../../components/DashboardShell.jsx';
import { ChartCard, GroupedBars, LineChart, Gantt } from '../../components/dashCharts.jsx';
import { Badge } from '../../components/ui.jsx';
import { COLORS, STATUS, RAG_TONE, num, pct, dlong, dshort, mon, NR } from '../../lib/dash.js';
import { useDash } from './useDash.js';
import DataSources from '../../components/DataSources.jsx';

export default function Portfolio() {
  const d = useDash(() => '/dashboards/portfolio');
  const p = d.data;
  return (
    <DashboardShell kind="portfolio" title="Portfolio" subtitle="Concrete · Slab · Slab cycle · Program · CSR manpower" data={p} loading={d.loading} error={d.error} reload={d.reload} query={d.query}
      filters={<DashFilters meta={d.meta} value={d.filters} onChange={d.setFilters} />}>
      {p && <PortfolioBody p={p} />}
    </DashboardShell>
  );
}

function PortfolioBody({ p }) {
  const k = p.kpis;
  const names = p.concreteByBuilding.map((b) => b.building);
  const tone = (pc) => (pc == null ? 'neutral' : pc >= 100 ? 'success' : pc >= 90 ? 'warning' : 'danger');
  const ap = p.activityProgress || [];
  const progressCard = ap.length > 0 && (
    <ChartCard title="Progress by building · all floors together" unit="% complete" asOf={p.asOf} note="each building = average of all its activities on all floors">
      <GroupedBars categories={ap.map((b) => b.building)} format={(v) => num(v, 0)}
        series={[{ name: 'Planned till date', color: COLORS.planned, values: ap.map((b) => b.plannedPct) }, { name: 'Actual', color: COLORS.achieved, values: ap.map((b) => b.actualPct) }]} />
      <div className="status-row">{ap.map((b) => <span key={b.building}>{b.building}: <strong>{pct(b.actualPct)}</strong> <span className="muted small">({b.activities} activities · {b.floorCount} floor{b.floorCount === 1 ? '' : 's'}{b.behind ? ` · ${b.behind} behind` : ''})</span></span>)}</div>
    </ChartCard>
  );
  if (!names.length) return <>{progressCard}{!ap.length && <div className="card card-body muted">No buildings yet. Add activities to a project building, or add a building under <Link to="/buildings">Buildings</Link>.</div>}<DataSources kind="portfolio" sources={p.sources} defaultOpen={!ap.length} /></>;
  return (
    <>
      <DataSources kind="portfolio" sources={p.sources} />
      {progressCard}
      <div className="dkpi-row">
        <Kpi label="Concrete till date (m³)" value={`${num(k.concrete.achieved, 0)} / ${num(k.concrete.planned, 0)}`} sub={`Achieved / planned · ${pct(k.concrete.pct)}`} tone={tone(k.concrete.pct)} />
        <Kpi label="Slab area till date (m²)" value={`${num(k.slab.achieved, 0)} / ${num(k.slab.planned, 0)}`} sub={`Achieved / planned · ${pct(k.slab.pct)}`} tone={tone(k.slab.pct)} />
        <Kpi label="Average slab cycle" value={k.slabCycle.average == null ? NR : `${num(k.slabCycle.average)} days`} sub={`Planned ${k.slabCycle.planned} days${k.slabCycle.variance != null ? ` · variance ${k.slabCycle.variance > 0 ? '+' : ''}${num(k.slabCycle.variance)}` : ''}`} tone={k.slabCycle.variance == null ? 'neutral' : k.slabCycle.variance <= 0 ? 'success' : k.slabCycle.variance <= 1.5 ? 'warning' : 'danger'} />
        <Kpi label="Manpower (CSR)" value={`${num(k.manpower.available, 0)} / ${num(k.manpower.required, 0)}`} sub={`Available / required per day · ${pct(k.manpower.pct)}`} tone={k.manpower.pct == null ? 'neutral' : k.manpower.pct >= 95 ? 'success' : k.manpower.pct >= 80 ? 'warning' : 'danger'} />
      </div>

      <div className="dash-grid">
        <ChartCard title="Concrete by building" unit="m³" asOf={p.asOf} note="all floors of each building added together · marker = total scope">
          <GroupedBars categories={names}
            series={[{ name: 'Planned till date', color: COLORS.planned, values: p.concreteByBuilding.map((b) => b.planned) }, { name: 'Achieved', color: COLORS.achieved, values: p.concreteByBuilding.map((b) => b.achieved) }, { name: 'Expected at planned finish', color: COLORS.expected, values: p.concreteByBuilding.map((b) => b.expected) }]}
            markers={[{ name: 'Total scope', color: COLORS.ink, values: p.concreteByBuilding.map((b) => b.total) }]} />
          <div className="status-row">{p.concreteByBuilding.map((b) => <span key={b.building}>{b.building}: <Badge label={STATUS[b.status]?.[0] || NR} tone={STATUS[b.status]?.[1] || 'neutral'} /> <span className="source-tag">{b.source === 'activities' ? `activities · ${b.floors || 1} floor${b.floors === 1 ? '' : 's'}` : 'daily reports'}</span></span>)}</div>
        </ChartCard>
        <ChartCard title="Slab area by building" unit="m²" asOf={p.asOf} note="marker = total scope">
          <GroupedBars categories={names}
            series={[{ name: 'Planned till date', color: COLORS.planned, values: p.slabByBuilding.map((b) => b.planned) }, { name: 'Achieved', color: COLORS.achieved, values: p.slabByBuilding.map((b) => b.achieved) }, { name: 'Expected at planned finish', color: COLORS.expected, values: p.slabByBuilding.map((b) => b.expected) }]}
            markers={[{ name: 'Total scope', color: COLORS.ink, values: p.slabByBuilding.map((b) => b.total) }]} />
          <div className="status-row">{p.slabByBuilding.map((b) => <span key={b.building}>{b.building}: <Badge label={STATUS[b.status]?.[0] || NR} tone={STATUS[b.status]?.[1] || 'neutral'} /></span>)}</div>
        </ChartCard>
      </div>

      <h3 className="dash-section">Concrete S-curves</h3>
      <div className="dash-grid dash-grid-3">
        {p.concreteSCurves.map((c) => (
          <ChartCard key={c.building} title={c.building} unit="m³ cumulative, all floors" asOf={p.asOf} note={c.summary.expectedFinish ? `expected finish ${dshort(c.summary.expectedFinish)}` : null}>
            <LineChart height={230} labels={c.points.map((pt) => (pt.date === p.asOf ? 'As of' : mon(pt.date)))} markToday={c.points.findIndex((pt) => pt.date === p.asOf)}
              series={[{ name: 'Planned', color: COLORS.planned, values: c.points.map((pt) => pt.planned) }, { name: 'Achieved', color: COLORS.achieved, values: c.points.map((pt) => pt.achieved) }, { name: 'Expected', color: COLORS.expected, dashed: true, values: c.points.map((pt) => pt.expected) }]} />
          </ChartCard>
        ))}
      </div>

      <h3 className="dash-section">Slab cycle</h3>
      <div className="dash-grid">
        <ChartCard title="Planned vs actual average slab cycle" unit="days per slab" asOf={p.asOf}>
          <GroupedBars categories={p.slabCycle.byBuilding.map((b) => b.building)} format={(v) => num(v)}
            series={[{ name: `Planned (${p.slabCycle.planned} days)`, color: COLORS.planned, values: p.slabCycle.byBuilding.map(() => p.slabCycle.planned) }, { name: 'Actual average', color: COLORS.achieved, values: p.slabCycle.byBuilding.map((b) => b.average), colors: p.slabCycle.byBuilding.map((b) => (b.variance > 0 ? COLORS.behind : COLORS.achieved)) }]} />
          <div className="table-wrap"><table className="table compact">
            <thead><tr><th>Building</th><th className="right">Slabs done</th><th className="right">Avg cycle</th><th className="right">Variance</th><th>Planned structure finish</th><th>Expected</th></tr></thead>
            <tbody>{p.slabCycle.byBuilding.map((b) => (
              <tr key={b.building}><td>{b.building}</td><td className="right">{b.slabsDone} / {num(b.slabsTotal, 0)}</td><td className="right">{b.average == null ? '—' : `${num(b.average)} d`}</td><td className={`right ${b.variance > 0 ? 'danger-text' : 'success-text'}`}>{b.variance == null ? '—' : `${b.variance > 0 ? '+' : ''}${num(b.variance)}`}</td><td>{dshort(b.plannedStructureCompletion)}</td><td className={b.expectedStructureCompletion > b.plannedStructureCompletion ? 'danger-text' : ''}>{b.expectedStructureCompletion ? dshort(b.expectedStructureCompletion) : '—'}</td></tr>
            ))}</tbody>
          </table></div>
        </ChartCard>
        <ChartCard title="Slab cycle per slab" unit="days" asOf={p.asOf} note="dashed line = 15-day plan">
          {p.slabCycle.byBuilding.filter((b) => b.slabsDone).map((b) => {
            const per = p.slabCycle.perSlab.filter((s) => s.building === b.building);
            return (
              <div key={b.building} className="sub-chart">
                <div className="sub-chart-title">{b.building}</div>
                <GroupedBars height={190} categories={per.map((s) => `S${s.slab ?? '?'}`)} format={(v) => num(v, 0)}
                  series={[{ name: 'Actual cycle', color: COLORS.achieved, values: per.map((s) => s.days), colors: per.map((s) => (s.days > p.slabCycle.planned ? COLORS.behind : COLORS.achieved)) }]}
                  refLine={{ value: p.slabCycle.planned, label: `${p.slabCycle.planned}-day plan`, color: COLORS.ink }} />
              </div>
            );
          })}
          {!p.slabCycle.perSlab.length && <div className="chart-empty">No slabs completed yet.</div>}
        </ChartCard>
      </div>

      {p.gantt.length > 0 && <ChartCard title="Program: baseline vs expected" asOf={p.asOf} note="4 phases · red line = today">
        <Gantt rows={p.gantt.map((g) => ({ label: g.building, phases: g.phases }))} today={p.today} />
        <div className="table-wrap">
          <table className="table compact">
            <thead><tr><th>Building</th>{[1, 2, 3, 4].map((n) => <th key={n}>Phase {n}</th>)}</tr></thead>
            <tbody>{p.gantt.map((g) => (
              <tr key={g.building}><td>{g.building}</td>{g.phases.map((ph) => (
                <td key={ph.phase} className="small">{dshort(ph.start)} – {dshort(ph.finish)}{ph.delayDays > 0 && <div className="danger-text">expected {dshort(ph.expectedFinish)} (+{ph.delayDays} d)</div>}</td>
              ))}</tr>
            ))}</tbody>
          </table>
        </div>
      </ChartCard>}

      <h3 className="dash-section">CSR manpower</h3>
      <div className="dash-stack">
        <ChartCard title="CSR manpower by trade" unit="workers per day" asOf={p.asOf} note={`period ${dshort(p.manpower.period.from)} – ${dshort(p.manpower.period.to)}`}>
          <div className="table-wrap">
            <table className="table compact">
              <thead><tr><th>Building</th><th>Trade</th><th>Planned work qty</th><th>CSR norm</th><th className="right">Required</th><th className="right">Available</th><th className="right">Gap</th><th className="right">Available %</th></tr></thead>
              <tbody>{p.manpower.rows.map((r) => (
                <tr key={`${r.building}-${r.trade}`}>
                  <td>{r.building}</td><td>{r.tradeLabel}</td><td className="small">{r.plannedQtyText}</td><td className="small">{r.normText}</td>
                  <td className="right">{r.required == null ? '—' : num(r.required)}</td><td className="right">{r.available == null ? <span className="nr">{NR}</span> : num(r.available)}</td>
                  <td className={`right ${r.gap > 0 ? 'danger-text' : ''}`}>{r.gap == null ? '—' : num(r.gap)}</td>
                  <td className="right">{r.availablePct == null ? '—' : <Badge label={pct(r.availablePct)} tone={RAG_TONE[r.rag] || 'neutral'} />}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </ChartCard>
        <ChartCard title="Required vs available by building" unit="workers per day" asOf={p.asOf} note="trades with a CSR norm">
          <GroupedBars categories={p.manpower.byBuilding.map((b) => b.building)} series={[{ name: 'Required (CSR)', color: COLORS.planned, values: p.manpower.byBuilding.map((b) => b.required) }, { name: 'Available', color: COLORS.achieved, values: p.manpower.byBuilding.map((b) => b.available) }]} />
        </ChartCard>
      </div>
      <p className="muted small formula-note">Formulas and defaults: server/src/config/formulas.js (worked examples in docs/FORMULAS.md). Period filters apply to manpower; quantities are till the as-of date ({dlong(p.asOf)}).</p>
    </>
  );
}
