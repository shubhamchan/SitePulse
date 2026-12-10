/* Dashboard 2: Building progress for ONE building (engineers see their own building). */
import { Fragment, useEffect, useState } from 'react';
import { FiChevronDown, FiChevronRight } from 'react-icons/fi';
import DashboardShell, { DashFilters, Kpi } from '../../components/DashboardShell.jsx';
import { ChartCard, GroupedBars, LineChart, ComboChart, Gantt, DelaySummary, DelayTrend } from '../../components/dashCharts.jsx';
import { Badge, Segmented, Modal, Spinner } from '../../components/ui.jsx';
import { api } from '../../lib/api.js';
import { COLORS, STATUS, RAG_TONE, NR, NR_TITLE, num, pct, crore, dlong, dshort, mon } from '../../lib/dash.js';
import { useDash } from './useDash.js';
import { Link } from 'react-router-dom';
import { useAuth } from '../../lib/auth.jsx';
import BuildingRollup from '../../components/BuildingRollup.jsx';

const LABEL = { piles: 'Piling', concrete: 'Concrete', slab: 'Slab area' };

export default function BuildingProgress() {
  const d = useDash((f, meta) => {
    const id = f.building || meta?.myBuilding || meta?.buildings?.[0]?.id;
    return id ? `/dashboards/building/${id}` : '/dashboards/building';
  });
  const b = d.data;
  return (
    <DashboardShell kind="building" title={b ? `Building progress — ${b.building.name}` : 'Building progress'} subtitle={b ? `${b.building.project || ''} · ${b.building.auto ? 'from project activities (all floors)' : `Engineer: ${b.building.engineer || 'not assigned'}`}` : ''}
      data={b} loading={d.loading} error={d.error} reload={d.reload} query={b ? new URLSearchParams({ ...(d.filters.to ? { to: d.filters.to } : {}), building: b.building.id }).toString() : d.query}
      filters={<DashFilters meta={d.meta} value={{ ...d.filters, building: d.filters.building || b?.building.id }} onChange={d.setFilters} single range={false} />}>
      {b && <Body b={b} reload={d.reload} />}
    </DashboardShell>
  );
}

function Body({ b, reload }) {
  const { isAdmin } = useAuth();
  // the project office fills in a figure the engineer did not report (only gaps: reported figures are not changed)
  const [fill, setFill] = useState(null);
  const canFill = isAdmin && !b.building.auto;
  const labourMissing = canFill && !b.labour.latestDate;
  const mep = b.labourMep?.shown ? b.labourMep : null; // MEP labour, shown apart from the civil labour
  const pmMissing = canFill && b.pm.rows.some((r) => r.onSite == null);
  const h = b.header;
  const st = h.status; // where the building stands today, from its progress
  const [trendView, setTrendView] = useState('late');
  const auto = b.building.auto;
  const metrics = Object.entries(b.metrics).filter(([, m]) => m.applicable);
  const [rateChoice, setRateChoice] = useState(null);
  const rateOptions = metrics.filter(([, m]) => m.rateTrend?.length).map(([key]) => key);
  // the chosen quantity, or the first one with data for this building (the choice may belong to another building)
  const rateMetric = rateOptions.includes(rateChoice) ? rateChoice : rateOptions[0] || 'concrete';
  const setRateMetric = setRateChoice;
  const [drill, setDrill] = useState(null);
  return (
    <>
      {auto && (
        <div className="auto-banner no-print">
          <span><strong>{b.building.name}</strong> comes from its project activities, <strong>all floors counted together</strong>. To also get the program, slabs, manpower, P&amp;M, invoice and the daily site report, add it on the Buildings page.</span>
          {isAdmin && <Link className="btn btn-secondary btn-sm" to={`/buildings/new?name=${encodeURIComponent(b.building.name)}&project=${b.building.projectId}`}>Add on Buildings page</Link>}
        </div>
      )}
      {/* 1. Header */}
      <div className="dkpi-row">
        {!auto && <Kpi label="Current phase" value={st?.completed ? 'All finished' : h.phase ? `Phase ${h.phase.phase}` : 'Not started'}
          sub={st && !st.completed ? `${st.now.name}${st.now.progress ? ` · ${num(st.now.progress.pct)}% of ${st.now.progress.unit}` : ''} · plan: ${!st.planned ? 'not started' : st.planned.handover ? 'handed over' : `Phase ${st.planned.phase}`}` : h.phase?.name}
          tone={st?.behindBy > 0 ? 'danger' : st ? 'success' : 'neutral'} />}
        <Kpi label="Overall % complete" value={pct(h.overallPct)} sub={h.overallBasis === 'activities' ? `all floors · planned ${pct(h.overallPlannedPct)}` : 'piles 20 · concrete 40 · slab 40 %'} />
        <Kpi label="Day of project" value={h.daysElapsed == null ? '—' : `Day ${num(h.daysElapsed, 0)}`} sub={b.building.startDate ? `${st ? `of ${num(st.plannedDays, 0)} planned` : `since ${dshort(b.building.startDate)}`}` : ''} tone={h.overdueDays > 0 ? 'danger' : 'neutral'} />
        <Kpi label="Days left (plan)" value={h.daysRemaining == null ? '—' : h.overdueDays > 0 ? `−${num(h.overdueDays, 0)}` : num(h.daysRemaining, 0)}
          sub={!b.building.plannedFinish ? 'no planned finish' : h.overdueDays > 0 ? `handover due ${dshort(b.building.plannedFinish)}` : `${num(h.workingDaysRemaining, 0)} working days to ${dshort(b.building.plannedFinish)}`} tone={h.overdueDays > 0 ? 'danger' : 'neutral'} />
        {h.daysToExpected != null && <Kpi label="Days left (expected)" value={num(h.daysToExpected, 0)} sub={`to ${dshort(h.expectedFinish)} ${String(h.expectedFinish).slice(0, 4)}${st?.delayDays > 0 ? ` · ${num(st.delayDays, 0)} d late` : ' · on plan'}`} tone={st?.delayDays > 0 ? 'danger' : 'success'} />}
        {!auto && <Kpi label="Last daily report" value={h.lastReport ? dshort(h.lastReport) : NR} sub={b.building.engineer || ''} tone={h.lastReport === b.today ? 'success' : 'warning'} />}
      </div>

      {/* All activities of the building, every floor counted together */}
      {b.activities && <BuildingRollup rollup={b.activities} name={b.building.name} asOf={b.asOf} />}

      {/* 2 + 9. Quantities: KPIs, planned vs achieved, S-curve, monthly */}
      {metrics.map(([key, m]) => <MetricBlock key={key} k={key} m={m} asOf={b.asOf} onDrill={(row) => setDrill({ key, row })} />)}

      {/* 3. Asking rate vs strike rate */}
      {rateOptions.length > 0 && <ChartCard title="Asking rate vs strike rate" unit={`${b.metrics[rateMetric]?.summary.unit || ''} per working day`} asOf={b.asOf}
        note={b.metrics[rateMetric] ? `now: ${STATUS[b.metrics[rateMetric].summary.status]?.[0] || NR}` : null}
        actions={<Segmented value={rateMetric} onChange={setRateMetric} options={metrics.filter(([, m]) => m.rateTrend?.length).map(([key]) => ({ value: key, label: LABEL[key] }))} />}>
        {b.metrics[rateMetric]?.rateTrend?.length ? (
          <>
            <LineChart labels={b.metrics[rateMetric].rateTrend.map((p) => dshort(p.date))} format={(v) => num(v, 1)}
              series={[{ name: 'Strike rate (actual)', color: COLORS.achieved, values: b.metrics[rateMetric].rateTrend.map((p) => p.strike) }, { name: 'Asking rate (required)', color: COLORS.behind, values: b.metrics[rateMetric].rateTrend.map((p) => p.asking) }]} />
            <div className="status-strip">{b.metrics[rateMetric].rateTrend.map((p) => <span key={p.date} title={`${dshort(p.date)}: ${STATUS[p.status]?.[0] || ''}`} className={`ss ss-${p.status}`} />)}</div>
            <div className="muted small">Weekly. Green = asking ≤ strike (on track) · amber = up to 10 % higher (watch) · red = more than 10 % higher (behind).</div>
          </>
        ) : <div className="chart-empty">No daily values reported yet.</div>}
      </ChartCard>}

      {/* where the concrete was poured: details only, the building total above already adds up all floors */}
      {b.concreteByFloor?.length > 0 && <ConcreteFloors rows={b.concreteByFloor} />}

      {/* 6. Invoice */}
      {!auto && <div className="dash-grid">
        <ChartCard title="Invoice: planned vs actual" unit="₹ crore" asOf={b.asOf}>
          <div className="dkpi-row dkpi-row-sm">
            <Kpi label="This month" value={crore(b.invoice.thisMonth)} sub={`planned ${crore(b.invoice.plannedThisMonth)}`} />
            <Kpi label="Cumulative" value={crore(b.invoice.cumulative)} sub={`planned ${crore(b.invoice.plannedCumulative)}`} tone={b.invoice.cumulative != null && b.invoice.plannedCumulative ? (b.invoice.cumulative >= b.invoice.plannedCumulative * 0.95 ? 'success' : 'danger') : 'neutral'} />
          </div>
          <ComboChart labels={b.invoice.monthly.map((r) => mon(r.month))} format={(v) => num(v, 1)}
            bars={[{ name: 'Planned', color: COLORS.planned, values: b.invoice.monthly.map((r) => (r.planned == null ? null : r.planned / 1e7)) }, { name: 'Actual', color: COLORS.achieved, values: b.invoice.monthly.map((r) => (r.actual == null ? null : r.actual / 1e7)) }]}
            lines={[{ name: 'Cumulative planned', color: COLORS.plannedLight, values: b.invoice.monthly.map((r) => (r.cumPlanned == null ? null : r.cumPlanned / 1e7)) }, { name: 'Cumulative actual', color: COLORS.achieved, values: b.invoice.monthly.map((r) => (r.cumActual == null ? null : r.cumActual / 1e7)) }]} />
        </ChartCard>

        {/* 7. Labour (civil; MEP labour has its own card below when MEP engineers give labour) */}
        <ChartCard title={mep ? 'Civil labour by trade' : 'Labour by trade'} unit="workers" asOf={b.asOf}
          note={b.labour.latestDate ? `today = ${dshort(b.labour.latestDate)} · ${num(b.labour.today, 0)} workers${b.labour.todayBy?.length ? ` · ${mep ? 'civil' : 'all'} engineers added up: ${b.labour.todayBy.join(', ')}` : ''}` : 'no labour given today yet'}
          actions={labourMissing ? <button type="button" className="btn btn-secondary btn-sm no-print" onClick={() => setFill({ kind: 'labour', date: b.asOf })}>Add {b.asOf === b.today ? "today's" : dshort(b.asOf)} labour</button> : null}>
          <div className="table-wrap">
            <table className="table compact">
              <thead><tr><th>Trade</th><th className="right">Today</th><th className="right">Avg this month</th><th className="right">Required (CSR)</th><th className="right">Gap</th><th className="right">Available %</th></tr></thead>
              <tbody>{b.labour.rows.map((r) => (
                <tr key={r.trade}><td>{r.tradeLabel}</td><td className="right">{r.today == null ? <span className="nr" title={NR_TITLE}>{NR}</span> : num(r.today, 0)}</td><td className="right">{r.avgMonth == null ? <span className="nr" title={NR_TITLE}>{NR}</span> : num(r.avgMonth)}</td>
                  <td className="right">{r.required == null ? <span className="muted">no norm</span> : num(r.required)}</td><td className={`right ${r.gap > 0 ? 'danger-text' : ''}`}>{r.gap == null ? '—' : num(r.gap)}</td>
                  <td className="right">{r.availablePct == null ? '—' : <Badge label={pct(r.availablePct)} tone={RAG_TONE[r.rag] || 'neutral'} />}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <LineChart height={190} labels={b.labour.trend.map((t) => dshort(t.date))} format={(v) => num(v, 0)} series={[{ name: `Total ${mep ? 'civil ' : ''}workers per day (last 60 days)`, color: COLORS.achieved, values: b.labour.trend.map((t) => t.total) }]} />
        </ChartCard>

        {/* 7b. MEP labour: the MEP engineers' crews (HVAC, fire fighting, PHE, electrical), counted apart */}
        {mep && <ChartCard className="dash-span" title="MEP labour by trade" unit="workers" asOf={b.asOf}
            note={mep.latestDate ? `today = ${dshort(mep.latestDate)} · ${num(mep.today, 0)} MEP workers · HVAC, fire fighting, PHE, electrical` : 'no MEP labour given today yet'}>
            <div className="labour-mep-body">
              <div className="table-wrap">
                <table className="table compact">
                  <thead><tr><th>Trade</th><th className="right">Today</th><th className="right">Avg this month</th></tr></thead>
                  <tbody>{mep.rows.map((r) => (
                    <tr key={r.trade}><td>{r.tradeLabel}</td><td className="right">{r.today == null ? <span className="nr" title={NR_TITLE}>{NR}</span> : num(r.today, 0)}</td><td className="right">{r.avgMonth == null ? <span className="nr" title={NR_TITLE}>{NR}</span> : num(r.avgMonth)}</td></tr>
                  ))}</tbody>
                  <tfoot><tr><th>Total</th><th className="right">{mep.today == null ? <span className="nr" title={NR_TITLE}>{NR}</span> : num(mep.today, 0)}</th><th /></tr></tfoot>
                </table>
              </div>
              <div>
                {mep.todayBy.length > 0 && <p className="labour-who small">{mep.todayBy.map((x) => <span key={x.name}><strong>{x.name}</strong> · {x.work} · {num(x.total, 0)}</span>)}</p>}
                <LineChart height={170} labels={mep.trend.map((t) => dshort(t.date))} format={(v) => num(v, 0)} series={[{ name: 'MEP workers per day (last 60 days)', color: COLORS.achieved, values: mep.trend.map((t) => t.total) }]} />
              </div>
            </div>
          </ChartCard>}
      </div>}

      {/* 8. P&M */}
      <div className="dash-grid">
        {!auto && <ChartCard title="Plant & machinery" asOf={b.asOf} note={b.pm.date ? `latest report ${dshort(b.pm.date)}` : 'no report yet'}
          actions={pmMissing ? <button type="button" className="btn btn-secondary btn-sm no-print" onClick={() => setFill({ kind: 'pm', date: b.asOf })}>Add {b.asOf === b.today ? "today's" : dshort(b.asOf)} P&amp;M</button> : null}>
          <div className="table-wrap">
            <table className="table compact">
              <thead><tr><th>Equipment</th><th className="right">Planned</th><th className="right">On site</th><th className="right">Working</th><th className="right">Down</th><th className="right" title="Utilisation %">Util. %</th></tr></thead>
              <tbody>{b.pm.rows.map((r) => (
                <tr key={r.type} className={!r.planned && !r.onSite ? 'is-muted' : ''}><td>{r.type}</td><td className="right">{r.planned == null ? '—' : num(r.planned, 0)}</td>
                  {['onSite', 'working', 'breakdown'].map((k) => <td key={k} className={`right ${k === 'breakdown' && r[k] > 0 ? 'danger-text' : ''}`}>{r[k] == null ? <span className="nr" title={NR_TITLE}>{NR}</span> : num(r[k], 0)}</td>)}
                  <td className="right">{r.utilisation == null ? '—' : <Badge label={pct(r.utilisation)} tone={RAG_TONE[r.rag] || 'neutral'} />}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </ChartCard>}

        {/* 10. Hindrances */}
        <ChartCard title="Open hindrances" asOf={b.asOf} note={`${b.hindrances.length} open`}>
          {b.hindrances.length ? (
            <ul className="hind-list">{b.hindrances.map((x) => <li key={x.id}><strong>{x.description}</strong><span className="muted small">Raised {dlong(x.raisedOn)} · {x.daysOpen} day{x.daysOpen === 1 ? '' : 's'} open{x.responsible ? ` · ${x.responsible}` : ''}{x.from ? ` · ${x.from}` : ''}</span></li>)}</ul>
          ) : <div className="chart-empty">No open hindrances.</div>}
        </ChartCard>
      </div>

      {/* 9. Concrete and slab for this building */}
      <div className="dash-grid">
        <ChartCard title="Concrete by element" unit="m³" asOf={b.asOf} note="from the daily records">
          <GroupedBars categories={b.concreteByElement.map((e) => e.element)} series={[{ name: 'Concrete poured (all floors)', color: COLORS.achieved, values: b.concreteByElement.map((e) => e.qty) }]} empty="No concrete reported yet." />
        </ChartCard>
        {!auto && <ChartCard title="Slab cycle per slab" unit="days" asOf={b.asOf} note={b.slabCycle.average != null ? `average ${num(b.slabCycle.average)} days · expected structure completion ${dshort(b.slabCycle.expectedStructureCompletion)}` : null}>
          <GroupedBars categories={b.slabCycle.cycles.map((c) => `Slab ${c.slab ?? '?'}`)} format={(v) => num(v, 0)} empty="No slab completed yet."
            series={[{ name: 'Actual cycle', color: COLORS.achieved, values: b.slabCycle.cycles.map((c) => c.days), colors: b.slabCycle.cycles.map((c) => (c.days > b.slabCycle.planned ? COLORS.behind : COLORS.achieved)) }]}
            refLine={{ value: b.slabCycle.planned, label: `${b.slabCycle.planned}-day plan`, color: COLORS.ink }} />
        </ChartCard>}
      </div>
      {b.gantt.length > 0 && (
        <ChartCard title="Program: baseline vs expected" asOf={b.programDate || b.asOf} note="red = days late beyond the baseline · red line = today">
          <DelaySummary delay={b.programDelay} />
          <Gantt rows={[{ label: b.building.name, phases: b.gantt }]} today={b.programDate || b.today} />
        </ChartCard>
      )}
      {b.delayTrend?.dates?.length > 0 && (() => {
        const cause = b.programDelay?.cause;
        const causeVals = cause ? b.delayTrend.phases[cause.phase - 1] : null;
        const lines = [{ name: 'Handover delay', color: COLORS.behind, dates: b.delayTrend.dates, values: b.delayTrend.handover }];
        if (causeVals && cause.phase !== b.gantt.length && causeVals.some((v, i) => v !== b.delayTrend.handover[i])) lines.push({ name: `Phase ${cause.phase} · ${cause.name}`, color: COLORS.expected, dashed: true, dates: b.delayTrend.dates, values: causeVals });
        return (
          <ChartCard title={trendView === 'late' ? 'Delay day by day' : 'Days left to handover, day by day'} unit={trendView === 'late' ? 'days behind the baseline handover' : 'days left'} asOf={b.programDate || b.asOf}
            note={trendView === 'late' ? '0 = on plan · the line climbs one day for every day the work stays late' : 'planned goes down one day every day · expected goes down only when the work keeps pace (flat = losing a day every day)'}
            actions={b.delayTrend.leftExpected ? <Segmented value={trendView} onChange={setTrendView} options={[{ value: 'late', label: 'Days late' }, { value: 'left', label: 'Days left' }]} /> : null}>
            {trendView === 'late' ? <DelayTrend lines={lines} /> : (
              <DelayTrend lines={[
                { name: 'Days left · planned handover', color: COLORS.planned, dates: b.delayTrend.dates, values: b.delayTrend.leftPlanned },
                { name: 'Days left · expected handover', color: COLORS.behind, dates: b.delayTrend.dates, values: b.delayTrend.leftExpected },
              ]} />
            )}
          </ChartCard>
        );
      })()}
      {drill && <DayDrill building={b.building} k={drill.key} row={drill.row} onClose={() => setDrill(null)} canFill={canFill} onFill={(date) => { setDrill(null); setFill({ kind: 'day', date }); }} />}
      {fill && <FillModal b={b} fill={fill} onClose={() => setFill(null)} onSaved={() => { setFill(null); reload?.(); }} />}
    </>
  );
}

function MetricBlock({ k, m, asOf, onDrill }) {
  const s = m.summary;
  const [open, setOpen] = useState(null);
  const st = STATUS[s.status] || ['—', 'neutral'];
  if (s.notStarted) {
    return (
      <div className="card card-body metric-ns"><strong>{LABEL[k]}</strong> — not started. Planned from {dlong(s.start)} to {dlong(s.plannedFinish)} ({num(s.total, 0)} {s.unit}).</div>
    );
  }
  return (
    <section className="metric-block">
      <h3 className="dash-section">{LABEL[k]}{k === 'concrete' ? ' (all floors)' : ''} <Badge label={st[0]} tone={st[1]} /></h3>
      <div className="dkpi-row dkpi-row-6">
        <Kpi label={`Total (${s.unit})`} value={num(s.total, 0)} />
        <Kpi label="Achieved" value={num(s.achieved, 0)} sub={s.pctComplete != null ? `${num(s.pctComplete)}% complete` : null} tone={st[1]} />
        <Kpi label="Balance" value={num(s.balance, 0)} />
        <Kpi label="Planned till date" value={num(s.planned, 0)} />
        <Kpi label="Planned this month" value={num(m.plannedThisMonth, 0)} sub={`to date ${num(m.plannedThisMonthToDate, 0)}`} />
        <Kpi label="Achieved this month" value={num(m.achievedThisMonth, 0)} />
      </div>
      <div className="rate-line">
        Strike rate <strong>{num(s.strike, 2)}</strong> · Asking rate <strong>{s.asking === null ? NR : Number.isFinite(s.asking) ? num(s.asking, 2) : 'no working days left'}</strong> {s.unit}/day
        {s.expectedFinish && <> · Expected finish <strong className={s.expectedFinish > s.plannedFinish ? 'danger-text' : 'success-text'}>{dlong(s.expectedFinish)}</strong> (planned {dlong(s.plannedFinish)})</>}
      </div>
      {s.status === 'completed' && !m.monthly.some((r) => r.achieved) ? null : (
        <>
          <div className="dash-grid dash-grid-3">
            <ChartCard title={`${LABEL[k]}: planned vs achieved`} unit={s.unit} asOf={asOf}>
              <GroupedBars categories={['Till date', 'This month']} series={[{ name: 'Planned', color: COLORS.planned, values: [s.planned, m.plannedThisMonthToDate] }, { name: 'Achieved', color: COLORS.achieved, values: [s.achieved, m.achievedThisMonth] }]} markers={[{ name: 'Total scope', color: COLORS.ink, values: [s.total, null] }]} height={240} />
            </ChartCard>
            <ChartCard title={`${LABEL[k]}: S-curve`} unit={`${s.unit} cumulative`} asOf={asOf}>
              <LineChart height={240} labels={m.sCurve.map((p) => (p.date === asOf ? 'As of' : mon(p.date)))} markToday={m.sCurve.findIndex((p) => p.date === asOf)}
                series={[{ name: 'Planned', color: COLORS.planned, values: m.sCurve.map((p) => p.planned) }, { name: 'Achieved', color: COLORS.achieved, values: m.sCurve.map((p) => p.achieved) }, { name: 'Expected', color: COLORS.expected, dashed: true, values: m.sCurve.map((p) => p.expected) }]} />
            </ChartCard>
            <ChartCard title={`${LABEL[k]}: monthly`} unit={s.unit} asOf={asOf}>
              <GroupedBars height={240} categories={m.monthly.map((r) => mon(r.month))} series={[{ name: 'Planned', color: COLORS.planned, values: m.monthly.map((r) => r.planned) }, { name: 'Achieved', color: COLORS.achieved, values: m.monthly.map((r) => r.achieved) }]} />
            </ChartCard>
          </div>
          <div className="dash-grid dash-grid-wide">
            <ChartCard title={`${LABEL[k]}: monthly log`} unit={s.unit} asOf={asOf} note="click a month for the daily entries">
              <div className="table-wrap">
                <table className="table compact">
                  <thead><tr><th>Month</th><th className="right">Planned</th><th className="right">Achieved</th><th className="right">%</th><th className="right">Strike</th><th className="right">Asking</th><th>Key remarks from chats</th></tr></thead>
                  <tbody>{m.monthly.map((r) => (
                    <Fragment key={r.month}>
                      <tr className="clickable" onClick={() => setOpen(open === r.month ? null : r.month)}>
                        <td className="nowrap">{open === r.month ? <FiChevronDown /> : <FiChevronRight />} {mon(r.month)}</td>
                        <td className="right">{num(r.planned)}</td><td className="right">{r.achieved == null ? <span className="nr" title={NR_TITLE}>{NR}</span> : num(r.achieved)}</td>
                        <td className="right">{r.pct == null ? '—' : <Badge label={pct(r.pct)} tone={r.pct >= 100 ? 'success' : r.pct >= 90 ? 'warning' : 'danger'} />}</td>
                        <td className="right">{num(r.strike, 2)}</td><td className="right">{r.asking == null ? '—' : num(r.asking, 2)}</td>
                        <td className="small">{[r.floors?.length ? r.floors.map((f) => `${f.floor} ${num(f.qty)}`).join(', ') : null, r.remarks.join('; ')].filter(Boolean).join(' · ') || '—'}</td>
                      </tr>
                      {open === r.month && (
                        <tr className="drill-row"><td colSpan={7}>
                          <div className="drill-days">{r.days.map((dd) => (
                            <button key={dd.date} type="button" className="drill-day" onClick={(e) => { e.stopPropagation(); onDrill(dd); }}>
                              <span>{dshort(dd.date)}</span><strong title={dd.value == null ? NR_TITLE : undefined}>{dd.value == null ? NR : num(dd.value)}</strong>{dd.issues && <em title={dd.issues}>!</em>}
                            </button>
                          ))}</div>
                        </td></tr>
                      )}
                    </Fragment>
                  ))}</tbody>
                </table>
              </div>
            </ChartCard>
            <ChartCard title={`${LABEL[k]}: 3-month rolling forecast`} unit={s.unit} asOf={asOf}>
              {m.forecast.length ? (
                <>
                  <table className="table compact">
                    <thead><tr><th>Month</th><th className="right">Planned</th><th className="right" title="Forecast at the current strike rate">Forecast</th><th className="right" title="Required to finish on time (asking rate × working days)">Required</th></tr></thead>
                    <tbody>{m.forecast.map((f) => <tr key={f.month}><td className="nowrap">{mon(f.month)} <span className="muted small">{f.workingDays} wd</span></td><td className="right">{num(f.planned)}</td><td className="right">{num(f.forecast)}</td><td className="right">{num(f.required)}</td></tr>)}</tbody>
                  </table>
                  <div className="muted small">Planned = program · Forecast = strike rate × working days · Required = asking rate × working days</div>
                  <GroupedBars height={200} categories={m.forecast.map((f) => mon(f.month))} series={[{ name: 'Planned', color: COLORS.planned, values: m.forecast.map((f) => f.planned) }, { name: 'Forecast', color: COLORS.expected, values: m.forecast.map((f) => f.forecast) }, { name: 'Required', color: COLORS.behind, values: m.forecast.map((f) => f.required) }]} />
                </>
              ) : <div className="chart-empty">Nothing left to forecast.</div>}
            </ChartCard>
          </div>
        </>
      )}
    </section>
  );
}

/** One day's record with the important points of the chat. */
function DayDrill({ building, row, onClose, canFill, onFill }) {
  const [rec, setRec] = useState(undefined);
  useEffect(() => { api.get(`/buildings/${building.id}/records?date=${row.date}`).then((r) => setRec(r[0] || null)).catch(() => setRec(null)); }, [building.id, row.date]);
  const v = (x) => (x == null ? <span className="nr" title={NR_TITLE}>{NR}</span> : x);
  const gaps = rec === undefined ? 0 : missingOf(rec).length;
  const fillBtn = canFill && gaps > 0 ? <button type="button" className="btn btn-primary btn-sm" onClick={() => onFill(row.date)}>Fill in what was not reported ({gaps})</button> : null;
  return (
    <Modal open title={`${building.name} · ${dlong(row.date)}`} onClose={onClose} width={720}>
      {fillBtn && <div className="fill-bar">{fillBtn}<span className="muted small">Only the missing figures are filled; what the engineer reported is not changed.</span></div>}
      {rec === undefined ? <Spinner /> : !rec ? <p className="muted">No report saved for this day.</p> : (
        <div className="day-record">
          <dl className="kv">
            <dt>Engineer</dt><dd>{v(rec.engineerName)}</dd>
            <dt>Piles today / cumulative</dt><dd>{v(rec.piles_today)} / {v(rec.piles_cumulative)} · rigs working {v(rec.rigs_working)}</dd>
            <dt>Concrete</dt><dd>{Array.isArray(rec.concrete) ? (rec.concrete.length ? rec.concrete.map((c) => `${num(c.qty_m3)} m³ ${c.element}`).join(', ') : 'None') : v(null)}</dd>
            <dt>Slab</dt><dd>{rec.slab?.cast ? `Slab ${rec.slab.slab_no} cast · ${num(rec.slab.area_m2)} m²` : rec.slab?.cast === false ? 'No slab cast' : v(null)}</dd>
            <dt>{rec.labourMep ? 'Civil labour' : 'Labour'}</dt><dd>{rec.labour ? Object.entries(rec.labour).map(([k, n]) => `${k.replaceAll('_', ' ')} ${n}`).join(', ') : v(null)}</dd>
            {rec.labourMep && <><dt>MEP labour</dt><dd>{Object.entries(rec.labourMep).map(([k, n]) => `${k.replaceAll('_', ' ')} ${n}`).join(', ') || 'None'}{rec.labourMepBy?.length ? ` — ${rec.labourMepBy.map((x) => `${x.name} (${x.work})`).join(', ')}` : ''}</dd></>}
            {Array.isArray(rec.explanations) && rec.explanations.length > 0 && <><dt>Reasons given</dt><dd>{rec.explanations.map((e) => `${e.section}: "${e.answer}"${e.engineer ? ` — ${e.engineer}` : ''}`).join(' · ')}</dd></>}
            <dt>P&amp;M</dt><dd>{Array.isArray(rec.pm) ? rec.pm.map((p) => `${p.type} ${p.on_site}/${p.working}/${p.breakdown}`).join('; ') : v(null)}</dd>
            <dt>Safety</dt><dd>{rec.safety ? `STS ${v(rec.safety.sts_raised)} raised, ${v(rec.safety.sts_approved)} approved · observations ${v(rec.safety.obs_raised)} raised, ${v(rec.safety.obs_closed)} closed` : v(null)}</dd>
            <dt>Procurement</dt><dd>{rec.procurement ? `${v(rec.procurement.requests)} requests, ${v(rec.procurement.pos_issued)} POs, ${v(rec.procurement.deliveries)} deliveries${rec.procurement.shortages?.length ? ` · short: ${rec.procurement.shortages.join(', ')}` : ''}` : v(null)}</dd>
            <dt>Invoice</dt><dd>{rec.invoice_inr == null ? v(null) : `₹${Number(rec.invoice_inr).toLocaleString('en-IN')}`}</dd>
            <dt>Issues</dt><dd>{rec.issues === '' ? 'None' : v(rec.issues)}</dd>
            <dt>Plan for tomorrow</dt><dd>{v(rec.plan_tomorrow)}</dd>
          </dl>
          <h4>Important points from the chat</h4>
          <pre className="raw-chat">{rec.raw_text || 'No important points were raised in the chat.'}</pre>
        </div>
      )}
    </Modal>
  );
}

/* ---------- Filling in figures that were not reported (project office) ---------- */

const DAY_FIELDS = [
  { key: 'piles_today', label: 'Piles completed', unit: 'piles' },
  { key: 'rigs_working', label: 'Piling rigs working', unit: 'rigs' },
  { key: 'invoice_inr', label: 'Invoice raised', unit: '₹' },
];
/** What a day's record (null = no record) does not have. */
function missingOf(rec) {
  const out = DAY_FIELDS.filter((f) => rec?.[f.key] == null).map((f) => f.key);
  if (rec?.concrete == null) out.push('concrete');
  if (!rec?.labour || typeof rec.labour !== 'object' || !Object.keys(rec.labour).length) out.push('labour');
  if (!Array.isArray(rec?.pm) || !rec.pm.length) out.push('pm');
  return out;
}

function FillModal({ b, fill, onClose, onSaved }) {
  const [rec, setRec] = useState(fill.kind === 'day' ? undefined : null);
  const [vals, setVals] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (fill.kind !== 'day') return;
    api.get(`/buildings/${b.building.id}/records?date=${fill.date}`).then((r) => setRec(r[0] || null)).catch(() => setRec(null));
  }, [fill.kind, fill.date, b.building.id]);
  const missing = fill.kind === 'labour' ? ['labour'] : fill.kind === 'pm' ? ['pm'] : rec === undefined ? [] : missingOf(rec);
  const trades = b.labour.rows.length ? b.labour.rows.map((r) => [r.trade, r.tradeLabel]) : [['mason', 'Mason'], ['carpenter', 'Carpenter'], ['bar_bender', 'Bar bender'], ['helper', 'Helper']];
  const pmTypes = b.pm.rows.map((r) => r.type);
  const set = (k, v) => setVals((x) => ({ ...x, [k]: v }));
  const val = (k) => vals[k] ?? '';

  const save = async (e) => {
    e.preventDefault();
    setError(null);
    const values = {};
    for (const f of DAY_FIELDS) if (missing.includes(f.key) && val(f.key) !== '') values[f.key] = Number(val(f.key));
    if (missing.includes('concrete') && val('c_qty') !== '') values.concrete = [{ element: val('c_el'), qty_m3: Number(val('c_qty')) }];
    if (missing.includes('labour')) {
      const l = Object.fromEntries(trades.map(([t]) => [t, val(`l_${t}`)]).filter(([, v]) => v !== '').map(([t, v]) => [t, Number(v)]));
      if (Object.keys(l).length) values.labour = l;
    }
    if (missing.includes('pm')) {
      const pm = pmTypes.map((t) => ({ type: t, on_site: val(`pm_${t}_on`), working: val(`pm_${t}_w`), breakdown: val(`pm_${t}_b`) }))
        .filter((p) => p.on_site !== '' || p.working !== '' || p.breakdown !== '')
        .map((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, k === 'type' || v === '' ? (v === '' ? undefined : v) : Number(v)])));
      if (pm.length) values.pm = pm;
    }
    if (!Object.keys(values).length) { setError(new Error('Please enter at least one figure.')); return; }
    setBusy(true);
    try {
      await api.post('/daily-records/fill', { building: b.building.id, date: fill.date, values });
      onSaved();
    } catch (err) { setError(err); setBusy(false); }
  };

  const numInput = (k, label, unit) => (
    <label className="fill-field" key={k}><span>{label}</span>
      <input type="number" min="0" step="any" inputMode="decimal" value={val(k)} onChange={(e) => set(k, e.target.value)} placeholder="—" />{unit && <em>{unit}</em>}
    </label>
  );
  return (
    <Modal open title={`Fill in what was not reported · ${dlong(fill.date)}`} onClose={onClose} width={640}>
      {rec === undefined ? <Spinner /> : (
        <form onSubmit={save} className="fill-form">
          <p className="muted small">For <strong>{b.building.name}</strong>. Leave a box empty if you don't know it — it stays "—". Saved as entered by the project office; figures the engineer already reported are not changed.</p>
          {!missing.length && <p>Everything was reported for this day.</p>}
          {DAY_FIELDS.filter((f) => missing.includes(f.key)).length > 0 && (
            <fieldset><legend>Site figures</legend>{DAY_FIELDS.filter((f) => missing.includes(f.key)).map((f) => numInput(f.key, f.label, f.unit))}</fieldset>
          )}
          {missing.includes('concrete') && (
            <fieldset><legend>Concrete poured</legend>
              <label className="fill-field"><span>Element</span><input value={val('c_el')} onChange={(e) => set('c_el', e.target.value)} placeholder="e.g. Raft, Column, Slab" /></label>
              {numInput('c_qty', 'Quantity', 'm³')}
            </fieldset>
          )}
          {missing.includes('labour') && (
            <fieldset><legend>Labour on site (workers)</legend>{trades.map(([t, label]) => numInput(`l_${t}`, label))}</fieldset>
          )}
          {missing.includes('pm') && pmTypes.length > 0 && (
            <fieldset><legend>Plant &amp; machinery</legend>
              <table className="table compact fill-pm">
                <thead><tr><th>Equipment</th><th>On site</th><th>Working</th><th>Breakdown</th></tr></thead>
                <tbody>{pmTypes.map((t) => (
                  <tr key={t}><td>{t}</td>
                    {[['on', 'On site'], ['w', 'Working'], ['b', 'Breakdown']].map(([f, l]) => <td key={f}><input type="number" min="0" step="1" aria-label={`${t} ${l}`} value={val(`pm_${t}_${f}`)} onChange={(e) => set(`pm_${t}_${f}`, e.target.value)} placeholder="—" /></td>)}
                  </tr>
                ))}</tbody>
              </table>
            </fieldset>
          )}
          {error && <div className="alert alert-danger">{error.message || String(error)}</div>}
          <div className="fill-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary" disabled={busy || !missing.length}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ConcreteFloors({ rows }) {
  const [open, setOpen] = useState(false);
  const sum = (k) => rows.reduce((s, f) => s + (Number(f[k]) || 0), 0);
  return (
    <section className="card">
      <button type="button" className="ds-head" onClick={() => setOpen(!open)}>
        {open ? <FiChevronDown className="inline-icon" /> : <FiChevronRight className="inline-icon" />} <strong>Concrete: where it was poured</strong>
        <span className="muted small"> · {rows.length} floor{rows.length === 1 ? '' : 's'} · details of the building total above</span>
      </button>
      {open && (
        <div className="table-wrap">
          <table className="table compact">
            <thead><tr><th>Floor</th><th>Concrete activities</th><th className="right">Total m³</th><th className="right">Planned till date</th><th className="right">Achieved</th><th className="right">%</th></tr></thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.floor}><td>{f.floor}</td><td className="small">{f.activities.map((a) => `${a.activity} (${num(a.done)}/${num(a.quantity)})`).join(', ')}</td>
                  <td className="right">{num(f.total)}</td><td className="right">{f.planned == null ? <span className="muted">no dates</span> : num(f.planned)}</td><td className="right">{num(f.achieved)}</td><td className="right">{f.total ? pct(Math.round((f.achieved / f.total) * 1000) / 10) : '—'}</td></tr>
              ))}
              <tr className="total-row"><td><strong>Building total</strong></td><td /><td className="right"><strong>{num(sum('total'))}</strong></td><td className="right"><strong>{num(sum('planned'))}</strong></td><td className="right"><strong>{num(sum('achieved'))}</strong></td><td /></tr>
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
