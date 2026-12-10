/* Monthly plan (admin): the plan the admin enters at the start of each month against the work the site engineers'
   chats report — the day shift and the night shift added up (a night on the day it began), and added to all the work
   before it (cumulative). One building at a time; each work (piles, concrete, raft, brickwork …) in its own unit.
   Any month can be shown day by day; the month-by-month graph runs until the building's handover. */
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FiEdit2, FiCalendar, FiPlus } from 'react-icons/fi';
import DashboardShell, { Kpi } from '../../components/DashboardShell.jsx';
import { ChartCard, GroupedBars, LineChart } from '../../components/dashCharts.jsx';
import { Badge, Segmented, Modal, Spinner, Field, useToast } from '../../components/ui.jsx';
import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/useAsync.js';
import { useRealtime } from '../../lib/realtime.js';
import { COLORS, NR, num, pct, dshort, dlong, mon } from '../../lib/dash.js';

const monthLong = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
const addMonths = (m, n) => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
const qty = (v, unit) => (v == null ? NR : `${num(v)} ${unit || ''}`.trim());
// against the plan till today: on plan, within 10 %, or behind
const toneOf = (p) => (p == null ? 'neutral' : p >= 100 ? 'success' : p >= 90 ? 'warning' : 'danger');
const shiftText = (x) => [x.day ? `day ${num(x.day)}` : null, x.night ? `night ${num(x.night)}` : null, x.other ? `office ${num(x.other)}` : null].filter(Boolean).join(' + ');
const UNITS = ['m²', 'm³', 'nos', 'rmt', 'MT', 'kg'];
const capital = (x) => String(x || '').replace(/^./, (c) => c.toUpperCase());

export default function MonthlyPlan() {
  const [params, setParams] = useSearchParams();
  const building = params.get('building') || '';
  const to = params.get('to') || '';
  const month = params.get('month') || '';
  const query = new URLSearchParams({ ...(building ? { building } : {}), ...(to ? { to } : {}), ...(month ? { month } : {}) }).toString();
  const d = useAsync(() => api.get(`/monthly-plan${query ? `?${query}` : ''}`), [query]);
  useRealtime('dashboard:update', () => d.reload({ silent: true }));
  const set = (k, val) => { const p = new URLSearchParams(params); if (val) p.set(k, val); else p.delete(k); setParams(p, { replace: true }); };
  // a month to show day by day (this month = no parameter)
  const showMonth = (m) => set('month', m && m !== d.data?.currentMonth ? m : '');
  const v = d.data;
  return (
    <DashboardShell kind="monthly-plan" noPpt title={v ? `Monthly plan — ${v.building.name}` : 'Monthly plan'}
      subtitle={v ? `${v.building.project || ''} · plan entered by the admin each month · work from the day and night shift chats${v.handover ? ` · handover ${dlong(v.handover)}` : ''}` : ''}
      data={v} loading={d.loading} error={d.error} reload={d.reload} query={query}
      filters={(
        <div className="dash-filters no-print">
          {v?.buildings?.length > 1 && (
            <label className="dash-filter"><span>Building</span>
              <select value={building || v.building.id} onChange={(e) => { const p = new URLSearchParams(params); p.set('building', e.target.value); p.delete('month'); setParams(p, { replace: true }); }}>
                {v.buildings.map((b) => <option key={b.id} value={b.id}>{b.name}{b.project ? ` · ${b.project}` : ''}{b.auto ? ' (activities only)' : ''}</option>)}
              </select>
            </label>
          )}
          {v?.monthOptions?.length > 0 && (
            <label className="dash-filter"><span>Month shown day by day</span>
              <select value={v.month} onChange={(e) => showMonth(e.target.value)}>
                {[...v.monthOptions].reverse().map((m) => <option key={m} value={m}>{monthLong(m)}{m === v.currentMonth ? ' (this month)' : ''}</option>)}
              </select>
            </label>
          )}
          <label className="dash-filter"><span>As of</span><input type="date" value={to} onChange={(e) => set('to', e.target.value)} /></label>
          {(to || month) && <button type="button" className="link" onClick={() => { const p = new URLSearchParams(params); p.delete('to'); p.delete('month'); setParams(p, { replace: true }); }}>Back to this month</button>}
        </div>
      )}>
      {v && <Body v={v} reload={d.reload} showMonth={showMonth} />}
    </DashboardShell>
  );
}

function Body({ v, reload, showMonth }) {
  const [pick, setPick] = useState(null);
  const [editing, setEditing] = useState(null); // null | { add: true } to open the form on "add work"
  const key = v.items.some((i) => i.key === pick) ? pick : v.items[0]?.key;
  const it = v.items.find((i) => i.key === key);
  return (
    <>
      {v.building.auto ? (
        <div className="auto-banner no-print">
          <span><strong>{v.building.name}</strong> is known only from its project activities. Add it on the Buildings page to enter its monthly plan and its quantities (piles, raft, brickwork …).</span>
          <Link className="btn btn-secondary btn-sm" to={`/buildings/new?name=${encodeURIComponent(v.building.name)}&project=${v.building.projectId}`}>Add on Buildings page</Link>
        </div>
      ) : <PlanStatus v={v} onEdit={() => setEditing({})} onAdd={() => setEditing({ add: true })} />}

      {!v.items.length ? (
        <div className="card card-body mp-empty">
          <strong>No quantities for {v.building.name} yet.</strong>
          <p className="muted">Add the work to plan — raft area, raft concrete, brickwork, plaster … — with its total, and enter each month's plan. The work done comes from the site engineers' chats, day and night shift. Piles, concrete and slabs come from the totals on the Buildings page.</p>
          {!v.building.auto && <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing({ add: true })}><FiPlus /> Add work to the plan</button>}
        </div>
      ) : (
        <>
          <AllWork v={v} selected={key} onPick={setPick} />
          {v.items.length > 1 && (
            <div className="mp-pick no-print">
              <span className="muted small">Graphs for</span>
              {v.items.length <= 6
                ? <Segmented value={key} onChange={setPick} options={v.items.map((i) => ({ value: i.key, label: i.name }))} />
                : <select value={key} onChange={(e) => setPick(e.target.value)}>{v.items.map((i) => <option key={i.key} value={i.key}>{i.name}</option>)}</select>}
            </div>
          )}
          {it && <ItemBlock it={it} v={v} showMonth={showMonth} />}
        </>
      )}
      {editing && <PlanModal v={v} startAdding={Boolean(editing.add)} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} onAdded={() => reload({ silent: true })} />}
    </>
  );
}

/** Is this month's plan in? The admin enters (or changes) it from here, and adds work to it. */
function PlanStatus({ v, onEdit, onAdd }) {
  const p = v.plan;
  return (
    <div className={`plan-status no-print ${p.entered ? '' : 'plan-missing'}`}>
      <FiCalendar />
      <div>
        {p.entered ? (
          <><strong>Plan for {monthLong(p.month)}</strong> entered{p.setBy ? ` by ${p.setBy}` : ''}{p.setAt ? ` on ${dlong(String(p.setAt).slice(0, 10))}` : ''}.{p.note && <span className="muted"> “{p.note}”</span>}</>
        ) : (
          <><strong>The plan for {monthLong(p.month)} is not entered yet.</strong> Enter this month's quantities so the work done can be compared with the plan.</>
        )}
      </div>
      <button type="button" className="btn btn-sm btn-ghost" onClick={onAdd}><FiPlus /> Add work</button>
      <button type="button" className={`btn btn-sm ${p.entered ? 'btn-secondary' : 'btn-primary'}`} onClick={onEdit}><FiEdit2 /> {p.entered ? 'Change plan' : `Enter ${monthName(p.month)} plan`}</button>
    </div>
  );
}

/** Every work of the building in the month shown: plan, done (day + night), and the whole work till date. */
function AllWork({ v, selected, onPick }) {
  const whole = v.month < v.currentMonth;
  return (
    <ChartCard title={`${monthLong(v.month)}: all work`} asOf={v.asOf} note={`done = day shift + night shift${whole ? ' · the whole month' : ''} · click a row for its graphs`}>
      <div className="table-wrap">
        <table className="table compact mp-table">
          <thead>
            <tr>
              <th>Work</th><th className="right">Plan for the month</th>{!whole && <th className="right">Plan till today</th>}<th className="right">Done in the month</th>
              <th className="right" title="Done in the month against the whole month's plan; the colour compares it with the plan till today">% of plan</th>
              {!whole && <th className="right" title="To finish this month's plan in the working days left">Needed per day</th>}
              <th className="right">Total</th><th className="right">Done till date</th><th className="right">% complete</th>
            </tr>
          </thead>
          <tbody>{v.items.map((i) => (
            <tr key={i.key} className={`clickable ${i.key === selected ? 'is-selected' : ''}`} onClick={() => onPick(i.key)}>
              <td><strong>{i.name}</strong> <span className="muted small">{i.unit}</span><div className="cell-sub">{i.source}</div></td>
              <td className="right">{i.month.plan == null ? <span className="muted">not entered</span> : num(i.month.plan)}</td>
              {!whole && <td className="right">{num(i.month.planToDate)}</td>}
              <td className="right">{num(i.month.achieved)}{shiftText(i.month) && <div className="cell-sub">{shiftText(i.month)}</div>}</td>
              <td className="right">{i.month.pct == null ? '—' : <Badge label={pct(i.month.pct)} tone={toneOf(i.month.pctToDate)} />}</td>
              {!whole && <td className="right">{num(i.month.perDayNeeded)}</td>}
              <td className="right">{num(i.total)}</td>
              <td className="right">{num(i.tillDate.achieved)}</td>
              <td className="right">{pct(i.tillDate.pct)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </ChartCard>
  );
}

/** One work: the month day by day, till date, each day's shifts, and every month's plan against the work until handover. */
function ItemBlock({ it, v, showMonth }) {
  const [view, setView] = useState('month');
  const m = it.month;
  const u = it.unit;
  const days = m.days;
  const whole = m.whole;
  const today = whole ? -1 : days.findIndex((d) => d.date === v.asOf);
  const office = days.some((d) => d.other);
  const done = it.months.filter((x) => !x.future);
  const ahead = it.months.filter((x) => x.future).length;
  return (
    <section className="metric-block">
      <h3 className="dash-section">{it.name} <span className="muted small">{u} · {it.source}</span></h3>
      {it.warning && <div className="alert alert-warning small">{it.warning}</div>}
      <div className="dkpi-row dkpi-row-6">
        <Kpi label={`Plan · ${monthName(v.month)}`} value={qty(m.plan, u)} sub={m.plan == null ? 'not entered' : whole ? `${m.wdMonth} working days` : `till today ${num(m.planToDate)}`} />
        <Kpi label={whole ? `Done in ${monthName(v.month)}` : 'Done this month'} value={qty(m.achieved, u)} sub={shiftText(m) || 'nothing reported'} tone={toneOf(m.pctToDate)} />
        <Kpi label="% of the month plan" value={pct(m.pct)} sub={whole || m.pctToDate == null ? null : `${pct(m.pctToDate)} of the plan till today`} tone={toneOf(m.pctToDate)} />
        {whole
          ? <Kpi label="Average per working day" value={num(m.perDayDone)} sub={m.plan != null && m.wdMonth ? `plan was ${num(m.plan / m.wdMonth)} a day` : `${m.wdMonth} working days`} />
          : <Kpi label="Needed per working day" value={num(m.perDayNeeded)} sub={`${m.wdLeft} working day${m.wdLeft === 1 ? '' : 's'} left · so far ${num(m.perDayDone)} a day`} />}
        <Kpi label="Done till date" value={qty(it.tillDate.achieved, u)} sub={it.total ? `${pct(it.tillDate.pct)} of ${num(it.total)} ${u}` : 'total not entered'} />
        <Kpi label="Balance" value={it.tillDate.balance == null ? NR : qty(it.tillDate.balance, u)} sub={it.tillDate.planned != null ? `planned till date ${num(it.tillDate.planned)}` : null} />
      </div>

      {/* Graph 1: the month's plan against the work done till date in it, and the whole work till date */}
      <div className="dash-grid">
        <ChartCard title={`${monthLong(v.month)}: plan vs done`} unit={`${u}, added up from the 1st`} asOf={v.asOf} note={`done = day + night shift, added day by day${whole ? ' · whole month' : ''}`}>
          {m.plan == null && !m.achieved ? <div className="chart-empty">No plan and no work in {monthName(v.month)}.</div> : (
            <LineChart height={260} labels={days.map((d) => dshort(d.date))} markToday={today >= 0 ? today : undefined} format={(x) => num(x, 0)}
              series={[
                ...(m.plan == null ? [] : [{ name: `Plan (${qty(m.plan, u)} for the month)`, color: COLORS.planned, dashed: true, values: days.map((d) => d.plan) }]),
                { name: 'Done (day + night)', color: COLORS.achieved, values: days.map((d) => d.cum) },
              ]} />
          )}
        </ChartCard>
        <ChartCard title="Till date" unit={u} asOf={v.asOf} note={`${monthName(v.month)}, and all the work since the start`}>
          <div className="mp-meters">
            <Meter label={monthLong(v.month)} done={m.achieved} target={m.plan} mark={whole ? null : m.planToDate} unit={u} markLabel="plan till today" targetLabel="month plan" />
            <Meter label="All the work till date" done={it.tillDate.achieved} target={it.total} mark={it.tillDate.planned} unit={u} markLabel="planned till date" targetLabel="total" />
          </div>
          {it.opening > 0 && <p className="muted small">Includes {qty(it.opening, u)} done before the chats started.</p>}
        </ChartCard>
      </div>

      <ChartCard title={`${monthLong(v.month)}: each day's work`} unit={u} asOf={v.asOf} note="each night shift is counted on the day it began">
        <GroupedBars stacked height={220} categories={days.map((d) => dshort(d.date))} format={(x) => num(x, 0)} empty={`No work reported in ${monthName(v.month)}.`}
          series={[
            { name: 'Day shift', color: COLORS.dayShift, values: days.map((d) => d.day || null) },
            { name: 'Night shift', color: COLORS.nightShift, values: days.map((d) => d.night || null) },
            ...(office ? [{ name: 'Entered by the office', color: COLORS.office, values: days.map((d) => d.other || null) }] : []),
          ]} />
      </ChartCard>

      {/* Graph 2: every month until the handover, the plan against the work done */}
      <ChartCard title={`${it.name}: planned vs achieved, every month`} unit={view === 'month' ? u : `${u}, added up`} asOf={v.asOf}
        note={`achieved = day + night shift${v.handover ? ` · until the handover, ${monthLong(v.handover.slice(0, 7))}` : ''}${ahead ? ` · ${ahead} month${ahead === 1 ? '' : 's'} to go` : ''} · click a month to see it day by day`}
        actions={<Segmented value={view} onChange={setView} options={[{ value: 'month', label: 'Each month' }, { value: 'cum', label: 'Added up (till date)' }]} />}>
        {view === 'month' ? (
          <GroupedBars height={260} categories={it.months.map((x) => mon(x.month))} format={(x) => num(x, 0)} empty="No plan or work yet."
            series={[
              { name: 'Planned', color: COLORS.planned, values: it.months.map((x) => x.plan) },
              { name: 'Achieved', color: COLORS.achieved, values: it.months.map((x) => x.achieved) },
            ]} />
        ) : (
          <LineChart height={260} labels={it.months.map((x) => mon(x.month))} format={(x) => num(x, 0)} markToday={it.months.findIndex((x) => x.month === v.currentMonth)}
            refLines={it.total ? [{ name: `Total ${qty(it.total, u)}`, value: it.total, color: COLORS.ink }] : []}
            series={[
              { name: 'Planned, added up', color: COLORS.planned, dashed: true, values: it.months.map((x) => x.cumPlan) },
              { name: 'Achieved, added up', color: COLORS.achieved, values: it.months.map((x) => x.cumAchieved) },
            ]} />
        )}
        <div className="table-wrap">
          <table className="table compact">
            <thead><tr><th>Month</th><th className="right">Planned</th><th className="right">Achieved</th><th className="right">Day shift</th><th className="right">Night shift</th><th className="right">%</th><th className="right">Planned, added up</th><th className="right">Achieved, added up</th></tr></thead>
            <tbody>{[...it.months].reverse().filter((x) => !x.future || x.plan != null).map((x) => (
              <tr key={x.month} className={`${x.future ? '' : 'clickable'} ${x.month === v.month ? 'is-selected' : ''}`} onClick={x.future ? undefined : () => showMonth(x.month)}
                title={x.future ? undefined : `Show ${monthLong(x.month)} day by day`}>
                <td className="nowrap">{monthLong(x.month)}{x.month === v.currentMonth ? <span className="muted small"> · this month</span> : x.future ? <span className="muted small"> · ahead</span> : null}</td>
                <td className="right">{x.plan == null ? <span className="muted">—</span> : num(x.plan)}</td>
                <td className="right">{num(x.achieved)}</td><td className="right">{num(x.day)}</td><td className="right">{num(x.night)}</td>
                <td className="right">{x.pct == null ? '—' : <Badge label={pct(x.pct)} tone={x.month === v.currentMonth ? toneOf(x.month === v.month ? m.pctToDate : null) : toneOf(x.pct)} />}</td>
                <td className="right">{num(x.cumPlan)}</td><td className="right">{num(x.cumAchieved)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {done.length === 0 && <p className="muted small">The months fill in as the work is reported.</p>}
      </ChartCard>
    </section>
  );
}

/** Done against a target, with a mark for where the plan says it should be by now. */
function Meter({ label, done, target, mark, unit, markLabel, targetLabel }) {
  const max = Math.max(target || 0, done || 0, mark || 0) || 1;
  const at = (x) => `${Math.min(100, ((x || 0) / max) * 100)}%`;
  const share = target ? Math.round(((done || 0) / target) * 1000) / 10 : null;
  const gap = mark != null && done != null ? Math.round((done - mark) * 100) / 100 : null;
  return (
    <div className="mp-meter">
      <div className="mp-meter-head"><strong>{label}</strong><span>{qty(done, unit)}{target ? ` of ${num(target)}` : ''}{share != null ? ` · ${num(share)}%` : ''}</span></div>
      <div className="mp-track" role="img" aria-label={`${label}: ${qty(done, unit)} done${target ? ` of ${num(target)}` : ''}${mark != null ? `; ${markLabel} ${num(mark)}` : ''}`}>
        <div className="mp-fill" style={{ width: at(done) }} />
        {mark != null && <div className="mp-mark" style={{ left: at(mark) }} title={`${markLabel}: ${qty(mark, unit)}`} />}
      </div>
      <div className="mp-meter-foot small">
        {mark != null && <span><i className="mp-mark-key" /> {markLabel} {num(mark)}</span>}
        {gap != null && gap !== 0 && <span className={gap < 0 ? 'danger-text' : 'success-text'}>{gap < 0 ? `▼ ${num(-gap)} behind` : `▲ ${num(gap)} ahead`}</span>}
        <span className="muted">{target == null ? `${targetLabel} not entered` : `${targetLabel} ${num(target)}`}</span>
      </div>
    </div>
  );
}

/** The admin enters a month's plan: one quantity for each work of the building; new work can be added here. */
function PlanModal({ v, startAdding, onClose, onSaved, onAdded }) {
  const toast = useToast();
  const [month, setMonth] = useState(v.plan.month);
  const b = useAsync(() => api.get(`/buildings/${v.building.id}`), [v.building.id]);
  const [added, setAdded] = useState([]); // work added in this form
  const [vals, setVals] = useState(null);
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(startAdding);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const rows = [...v.allItems, ...added.filter((a) => !v.allItems.some((i) => i.key === a.key))];
  const targets = b.data?.monthlyTargets || [];
  const FIELD = { piles: 'piles', concrete: 'concreteM3', slab: 'slabAreaM2' };
  const planIn = (mm, i) => {
    const t = targets.find((x) => x.month === mm);
    if (!t) return null;
    return i.builtIn ? t[FIELD[i.key]] ?? null : (t.items || []).find((x) => x.key === i.key)?.qty ?? null;
  };
  useEffect(() => {
    if (!b.data) return;
    setVals(Object.fromEntries(rows.map((i) => [i.key, planIn(month, i) ?? ''])));
    setNote(targets.find((x) => x.month === month)?.note || '');
  }, [b.data, month]); // eslint-disable-line react-hooks/exhaustive-deps
  const prev = addMonths(month, -1);
  const prevAny = rows.some((i) => planIn(prev, i) != null);
  const copyLast = () => setVals((x) => Object.fromEntries(rows.map((i) => [i.key, x[i.key] !== '' && x[i.key] != null ? x[i.key] : planIn(prev, i) ?? ''])));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.put(`/monthly-plan/${v.building.id}/${month}`, { values: Object.fromEntries(Object.entries(vals).map(([k, x]) => [k, x === '' || x == null ? null : Number(x)])), note });
      toast(`${monthLong(month)} plan saved for ${v.building.name}`, { type: 'success' });
      onSaved();
    } catch (err) { setError(err); setBusy(false); }
  };
  const onNewWork = (item, plan) => {
    setAdded((x) => [...x, { key: item.key, name: item.name, unit: item.unit, builtIn: false, total: item.total ?? null, source: item.activity ? `Activity "${item.activity}"` : item.element ? `${capital(item.element)} concrete` : 'Not linked to an activity', isNew: true }]);
    setVals((x) => ({ ...x, [item.key]: plan }));
    setAdding(false);
    onAdded?.();
    toast(`${item.name} added to the plan${plan !== '' ? ' — save the plan to keep its quantity' : ''}`, { type: 'success' });
  };
  return (
    <Modal open title={`Monthly plan · ${v.building.name}`} onClose={onClose} width={900}>
      {b.error ? <div className="alert alert-danger">{b.error.message}</div> : !vals ? <Spinner /> : (
        <form onSubmit={save} className="plan-form">
          <div className="plan-form-top">
            <label className="dash-filter"><span>Month</span><input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} required /></label>
            {prevAny && <button type="button" className="btn btn-ghost btn-sm" onClick={copyLast}>Copy the {monthName(prev)} plan into the empty boxes</button>}
          </div>
          <div className="table-wrap">
            <table className="table compact edit-table plan-table">
              <thead><tr><th>Work</th><th className="right">Total</th><th className="right">Done till date</th><th className="right">Balance</th><th className="right">{mon(prev)}: plan / done</th><th>Plan for {monthLong(month)}</th></tr></thead>
              <tbody>{rows.map((i) => {
                const x = v.items.find((y) => y.key === i.key);
                const pm = x?.months.find((r) => r.month === prev);
                return (
                  <tr key={i.key} className={i.isNew ? 'is-selected' : ''}>
                    <td><strong>{i.name}</strong> <span className="muted small">{i.unit}</span>{i.isNew && <Badge label="new" tone="success" />}<div className="cell-sub">{i.source}</div></td>
                    <td className="right">{num(i.total)}</td>
                    <td className="right">{num(x?.tillDate.achieved)}</td>
                    <td className="right">{num(x?.tillDate.balance)}</td>
                    <td className="right nowrap">{num(planIn(prev, i))} / {num(pm?.achieved)}</td>
                    <td className="nowrap"><input type="number" min="0" step="any" inputMode="decimal" value={vals[i.key] ?? ''} placeholder="—" aria-label={`${i.name} plan for ${monthLong(month)}`}
                      onChange={(e) => setVals((y) => ({ ...y, [i.key]: e.target.value }))} /> <span className="muted small">{i.unit}</span></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          {adding
            ? <AddWork v={v} month={month} onCancel={() => setAdding(false)} onDone={onNewWork} />
            : <div><button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(true)}><FiPlus /> Add work to the plan</button> <span className="muted small">raft area, raft concrete, brickwork, plaster …</span></div>}
          <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. raft poured in two parts this month" maxLength={500} /></Field>
          <p className="muted small">Leave a box empty for work not planned in the month. Plans can be entered ahead for the coming months too. Work added here is kept with the building's quantities on the <Link to={`/buildings/${v.building.id}`}>Buildings page</Link>.</p>
          {error && <div className="alert alert-danger">{error.message || String(error)}</div>}
          <div className="fill-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary" disabled={busy || adding}>{busy ? 'Saving…' : 'Save plan'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** A new work for the plan: its name, unit, total and where its work done comes from, and this month's quantity. */
function AddWork({ v, month, onCancel, onDone }) {
  const [w, setW] = useState({ name: '', unit: 'm²', total: '', from: '', plan: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k, val) => setW((x) => ({ ...x, [k]: val }));
  const pickFrom = (val) => {
    const a = val.startsWith('a:') ? v.activities.find((x) => x.name === val.slice(2)) : null;
    setW((x) => ({
      ...x, from: val,
      name: x.name || (a ? a.name : val.startsWith('e:') ? `${capital(val.slice(2))} concrete` : ''),
      unit: val.startsWith('e:') ? 'm³' : a?.measure === 'quantity' && a.unit ? a.unit : x.unit,
      total: x.total === '' && a?.quantity ? a.quantity : x.total,
    }));
  };
  const add = async () => {
    setError(null);
    if (!w.name.trim()) { setError(new Error('Enter the name of the work')); return; }
    setBusy(true);
    try {
      const item = await api.post(`/monthly-plan/${v.building.id}/items`, {
        name: w.name, unit: w.unit, total: w.total === '' ? null : Number(w.total),
        activity: w.from.startsWith('a:') ? w.from.slice(2) : undefined, element: w.from.startsWith('e:') ? w.from.slice(2) : undefined,
      });
      onDone(item, w.plan);
    } catch (e) { setError(e); setBusy(false); }
  };
  const pctOnly = w.from.startsWith('a:') && v.activities.find((x) => x.name === w.from.slice(2))?.measure !== 'quantity';
  return (
    <div className="add-work">
      <div className="add-work-head"><strong>Add work to the plan</strong><span className="muted small">kept with the building's quantities</span></div>
      <div className="add-work-grid">
        <label><span>Work done comes from</span>
          <select value={w.from} onChange={(e) => pickFrom(e.target.value)}>
            <option value="">Choose…</option>
            {v.activities.length > 0 && <optgroup label="Activity (all floors)">{v.activities.map((a) => <option key={a.name} value={`a:${a.name}`}>{a.name} · {a.floors} floor{a.floors === 1 ? '' : 's'}{a.measure === 'quantity' ? (a.unit ? ` · ${a.unit}` : '') : ' · in %'}</option>)}</optgroup>}
            <optgroup label="Concrete element">{v.elements.map((x) => <option key={x} value={`e:${x}`}>{capital(x)} concrete (m³)</option>)}</optgroup>
          </select>
        </label>
        <label><span>Work</span><input value={w.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Raft area" /></label>
        <label><span>Unit</span><input list="plan-units" value={w.unit} onChange={(e) => set('unit', e.target.value)} className="input-unit" /></label>
        <label><span>Total{pctOnly ? ' (needed: updated in %)' : ''}</span><input type="number" min="0" step="any" value={w.total} onChange={(e) => set('total', e.target.value)} placeholder="—" /></label>
        <label><span>Plan for {monthName(month)}</span><input type="number" min="0" step="any" value={w.plan} onChange={(e) => set('plan', e.target.value)} placeholder="—" /></label>
      </div>
      <datalist id="plan-units">{UNITS.map((x) => <option key={x} value={x} />)}</datalist>
      {error && <div className="alert alert-danger small">{error.message || String(error)}</div>}
      <div className="add-work-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-primary btn-sm" onClick={add} disabled={busy}>{busy ? 'Adding…' : 'Add'}</button>
      </div>
    </div>
  );
}
