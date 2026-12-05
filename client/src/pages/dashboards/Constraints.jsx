/* Constraints dashboard: what holds up the work, grouped into constraint types, and how often each comes back. */
import { useMemo, useState } from 'react';
import { FiEdit2, FiList, FiPlus, FiTrash2, FiInfo, FiChevronDown, FiChevronRight } from 'react-icons/fi';
import DashboardShell, { Kpi, toQuery } from '../../components/DashboardShell.jsx';
import { ChartCard, GroupedBars, LineChart, DotTimeline } from '../../components/dashCharts.jsx';
import { Badge, Field, Modal, Segmented, Spinner, useToast } from '../../components/ui.jsx';
import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/useAsync.js';
import { useRealtime } from '../../lib/realtime.js';
import { COLORS, num, dlong, dshort } from '../../lib/dash.js';

const BAND_TONE = { daily: 'danger', every_2_3_days: 'danger', weekly: 'warning', monthly: 'neutral', once: 'neutral' };
const BAND_COLOR = { daily: COLORS.behind, every_2_3_days: '#E8862A', weekly: '#C99400', monthly: COLORS.planned, once: '#A9B8C9' };
const CAT_COLORS = [COLORS.behind, COLORS.expected, COLORS.planned, COLORS.achieved, '#8E6BB8'];

export default function Constraints() {
  const [filters, setFilters] = useState({ groupBy: 'type' });
  const query = toQuery(filters);
  const d = useAsync(() => api.get(`/constraints${query ? `?${query}` : ''}`), [query]);
  useRealtime('call:update', () => d.reload({ silent: true }));
  const c = d.data;
  return (
    <DashboardShell kind="constraints" exportUrl="/constraints/export.pptx" title="Constraints" subtitle={c ? `${dlong(c.from)} – ${dlong(c.to)} · from the engineers' conversations and daily reports` : ''}
      data={c} loading={d.loading} error={d.error} reload={d.reload} query={query}
      filters={<Filters c={c} value={filters} onChange={setFilters} />}>
      {c && <Body c={c} reload={() => d.reload({ silent: true })} query={query} />}
    </DashboardShell>
  );
}

function Filters({ c, value, onChange }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  const sel = value.buildings || [];
  return (
    <div className="dash-filters no-print">
      <label className="dash-filter"><span>From</span><input type="date" value={value.from || ''} onChange={(e) => set('from', e.target.value)} /></label>
      <label className="dash-filter"><span>To</span><input type="date" value={value.to || ''} onChange={(e) => set('to', e.target.value)} /></label>
      {(c?.filters.projects || []).length > 1 && (
        <label className="dash-filter"><span>Project</span>
          <select value={value.project || ''} onChange={(e) => onChange({ ...value, project: e.target.value, buildings: [] })}>
            <option value="">All projects</option>
            {c.filters.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      {(c?.filters.buildings || []).length > 1 && (
        <div className="dash-filter dash-chips"><span>Buildings</span>
          <div>{c.filters.buildings.map((b) => <button key={b} type="button" className={`chip ${!sel.length || sel.includes(b) ? 'chip-on' : ''}`} onClick={() => set('buildings', sel.includes(b) ? sel.filter((x) => x !== b) : [...sel, b])}>{b}</button>)}</div>
        </div>
      )}
      <div className="dash-filter"><span>Group</span>
        <Segmented value={value.groupBy || 'type'} onChange={(v) => set('groupBy', v)} options={[{ value: 'type', label: 'By constraint' }, { value: 'building', label: 'By constraint + building' }]} />
      </div>
    </div>
  );
}

function Body({ c, reload, query }) {
  const k = c.kpis;
  const [cat, setCat] = useState('');
  const [band, setBand] = useState('');
  const [edit, setEdit] = useState(null);
  const [drill, setDrill] = useState(null);
  const [howOpen, setHowOpen] = useState(!k.reports);
  const rows = useMemo(() => c.types.filter((t) => (!cat || t.category === cat) && (!band || t.frequency === band)), [c.types, cat, band]);
  const timelineRows = [...rows].filter((t) => t.frequency !== 'once').slice(0, 18);
  return (
    <>
      <section className="card data-sources no-print">
        <button type="button" className="ds-head" onClick={() => setHowOpen(!howOpen)}><FiInfo className="inline-icon" /> <strong>How constraints are collected</strong><span className="ds-toggle">{howOpen ? <FiChevronDown /> : <FiChevronRight />}</span></button>
        {howOpen && (
          <div className="ds-body">
            <ul className="ds-how">
              <li><strong>From the engineers' conversations:</strong> every reason given for a delay or shortfall on an activity ("cement nahi aaya", "rig 3 breakdown", "rain stopped work"), and every issue raised as an action item.</li>
              <li><strong>From the daily site report:</strong> hindrances, material shortages and P&amp;M breakdowns.</li>
              <li>Each one is put into a <strong>constraint type</strong> from the engineer's words (material, manpower, machinery, weather, drawings, approvals, payment, power/water, site access, quality, safety). The same constraint at the same place on the same day counts once.</li>
              <li><strong>How often</strong> = the typical gap (in working days) between the days a constraint was reported: up to 1.5 → <em>Daily</em>, up to 3.5 → <em>Every 2–3 days</em>, up to 9 → <em>Weekly</em>, more → <em>Monthly</em>, one day only → <em>Once</em>. Change the limits in <code>server/src/config/formulas.js</code>.</li>
              <li><strong>Characterise them your way:</strong> rename a constraint, change its category or merge two into one (✎ in the table), move a single report to another constraint, or add a keyword rule below so the engineers' own words always land in the right constraint.</li>
            </ul>
          </div>
        )}
      </section>

      <div className="dkpi-row dkpi-row-6">
        <Kpi label="Constraints reported" value={num(k.reports, 0)} sub={`${num(k.types, 0)} constraint types`} />
        <Kpi label="Recurring daily" value={num(k.daily, 0)} sub="constraint types" tone={k.daily ? 'danger' : 'success'} />
        <Kpi label="Every 2–3 days" value={num(k.every23, 0)} sub="constraint types" tone={k.every23 ? 'danger' : 'success'} />
        <Kpi label="Weekly / monthly" value={`${num(k.weekly, 0)} / ${num(k.monthly, 0)}`} sub="constraint types" tone={k.weekly ? 'warning' : 'neutral'} />
        <Kpi label="Still active" value={num(k.active, 0)} sub="recurring and reported in the last 7 days" tone={k.active ? 'danger' : 'success'} />
        <Kpi label="Days with a constraint" value={`${num(k.daysWithConstraints, 0)} / ${num(k.workingDays, 0)}`} sub={k.topCategory ? `most: ${k.topCategory.label}` : 'working days in the period'} />
      </div>

      <div className="dash-grid">
        <ChartCard title="Constraints by category" unit="reports" asOf={c.to} note="use the buttons below to filter the table">
          <GroupedBars categories={c.byCategory.map((x) => x.label)} format={(v) => num(v, 0)} series={[{ name: 'Reports', color: COLORS.behind, values: c.byCategory.map((x) => x.reports) }, { name: 'Constraint types', color: COLORS.planned, values: c.byCategory.map((x) => x.types) }]} />
          <div className="chip-row no-print">
            <button type="button" className={`chip ${!cat ? 'chip-on' : ''}`} onClick={() => setCat('')}>All</button>
            {c.byCategory.map((x) => <button key={x.key} type="button" className={`chip ${cat === x.key ? 'chip-on' : ''}`} onClick={() => setCat(cat === x.key ? '' : x.key)}>{x.label} · {x.reports}</button>)}
          </div>
        </ChartCard>
        <ChartCard title="How often constraints come back" unit="constraint types" asOf={c.to}>
          <GroupedBars categories={c.byFrequency.map((x) => x.label)} format={(v) => num(v, 0)} series={[{ name: 'Constraint types', color: COLORS.behind, values: c.byFrequency.map((x) => x.types), colors: c.byFrequency.map((x) => BAND_COLOR[x.key]) }]} />
          <div className="chip-row no-print">
            <button type="button" className={`chip ${!band ? 'chip-on' : ''}`} onClick={() => setBand('')}>All</button>
            {c.byFrequency.filter((x) => x.types).map((x) => <button key={x.key} type="button" className={`chip ${band === x.key ? 'chip-on' : ''}`} onClick={() => setBand(band === x.key ? '' : x.key)}>{x.label} · {x.types}</button>)}
          </div>
        </ChartCard>
      </div>

      <ChartCard title="Recurrence timeline" asOf={c.to} note="each dot = a day the constraint was reported · colour = how often">
        <DotTimeline rows={timelineRows.map((t) => ({ ...t, label: c.groupBy === 'building' ? `${t.label} · ${t.building}` : t.label }))} from={c.from} to={c.to} colorOf={(t) => BAND_COLOR[t.frequency]} />
        <div className="legend">{c.bands.filter((b) => b.key !== 'once').map((b) => <span key={b.key} className="legend-item"><span className="legend-swatch" style={{ background: BAND_COLOR[b.key], borderRadius: 6 }} />{b.label}</span>)}</div>
      </ChartCard>

      {c.trend.series.length > 0 && (
        <ChartCard title="Weekly trend by category" unit="reports per week" asOf={c.to}>
          <LineChart labels={c.trend.weeks.map((w) => dshort(w))} format={(v) => num(v, 0)} series={c.trend.series.map((s, i) => ({ name: s.label, color: CAT_COLORS[i % CAT_COLORS.length], values: s.values }))} />
        </ChartCard>
      )}

      <ChartCard title="Constraint types" asOf={c.to} note={`${rows.length} shown · daily first`}>
        {rows.length ? (
          <div className="table-wrap">
            <table className="table compact constraint-table">
              <thead><tr><th>Constraint</th><th>Category</th><th>How often</th><th className="right">Days</th><th className="right">Typical gap</th><th>First / last</th><th>Where</th><th>What the engineers said</th><th className="no-print" /></tr></thead>
              <tbody>{rows.map((t) => (
                <tr key={t.id}>
                  <td><strong>{t.label}</strong>{t.building && <div className="muted small">{t.building}</div>}{t.characterised && <div><Badge label="characterised" tone="info" /></div>}{t.note && <div className="small muted">{t.note}</div>}</td>
                  <td>{t.categoryLabel}</td>
                  <td><Badge label={t.frequencyLabel} tone={BAND_TONE[t.frequency]} />{t.active && <div className="danger-text small">active</div>}</td>
                  <td className="right">{t.days}{t.reports !== t.days && <div className="muted small">{t.reports} reports</div>}</td>
                  <td className="right">{t.medianGap == null ? '—' : `${num(t.medianGap)} wd`}</td>
                  <td className="nowrap small">{dshort(t.firstSeen)} – {dshort(t.lastSeen)}</td>
                  <td className="small">{t.buildings.join(', ') || '—'}{t.floors.length > 0 && <div className="muted">{t.floors.join(', ')}</div>}{t.activities.length > 0 && <div className="muted">{t.activities.join(', ')}</div>}</td>
                  <td className="small quote">“{t.examples[t.examples.length - 1]}”<div className="muted">{t.sources.join(' · ')}{t.open ? ` · ${t.open} still open` : ''}</div></td>
                  <td className="row-actions no-print">
                    <button className="icon-btn" title="Reports of this constraint" aria-label={`Reports of ${t.label}`} onClick={() => setDrill(t)}><FiList /></button>
                    <button className="icon-btn" title="Characterise" aria-label={`Characterise ${t.label}`} onClick={() => setEdit(t)}><FiEdit2 /></button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <div className="chart-empty">No constraints for this selection.</div>}
      </ChartCard>

      <KeywordRules c={c} onChanged={reload} />
      {edit && <CharacteriseModal t={edit} c={c} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {drill && <ReportsModal t={drill} c={c} query={query} onClose={() => setDrill(null)} onChanged={reload} />}
    </>
  );
}

function CharacteriseModal({ t, c, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ label: t.label, category: t.category, mergeInto: '', note: t.note || '' });
  const [busy, setBusy] = useState(false);
  const others = [...new Map(c.types.filter((x) => x.key !== t.key).map((x) => [x.key, x])).values()];
  const save = async () => {
    setBusy(true);
    try { await api.post('/constraints/rules', { kind: 'type', key: t.key, ...f }); toast('Constraint characterised', { type: 'success' }); onSaved(); } catch (e) { toast(e.message, { type: 'error' }); } finally { setBusy(false); }
  };
  return (
    <Modal open width={560} title={`Characterise: ${t.label}`} onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></>}>
      <p className="muted modal-intro">Applies to every report of this constraint, past and future.</p>
      <div className="form-grid">
        <Field label="Constraint name"><input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
        <Field label="Category"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{c.categories.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field>
        <Field label="Merge into another constraint" hint="Count its reports under the chosen constraint">
          <select value={f.mergeInto} onChange={(e) => setF({ ...f, mergeInto: e.target.value })}><option value="">— keep separate —</option>{others.map((x) => <option key={x.key} value={x.key}>{x.label} ({x.categoryLabel})</option>)}</select>
        </Field>
        <Field label="Note / action" hint="e.g. who follows it up"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Standby rig arranged with vendor" /></Field>
      </div>
    </Modal>
  );
}

function ReportsModal({ t, c, query, onClose, onChanged }) {
  const toast = useToast();
  const params = new URLSearchParams(query);
  params.set('key', t.key);
  if (t.building) params.set('building', t.building);
  const list = useAsync(() => api.get(`/constraints/occurrences?${params.toString()}`), [t.key, t.building, query]);
  const types = [...new Map(c.types.map((x) => [x.key, x])).values()];
  const move = async (o, key) => {
    if (!key) return;
    try { await api.post('/constraints/rules', { kind: 'occurrence', occurrenceId: o.id, key }); toast('Moved', { type: 'success' }); list.reload({ silent: true }); onChanged(); } catch (e) { toast(e.message, { type: 'error' }); }
  };
  return (
    <Modal open width={820} title={`${t.label}${t.building ? ` · ${t.building}` : ''} — ${t.frequencyLabel.toLowerCase()}`} onClose={onClose}>
      {list.loading && !list.data ? <Spinner /> : (
        <div className="table-wrap">
          <table className="table compact">
            <thead><tr><th>Date</th><th>Where</th><th>What the engineer said</th><th>From</th><th>Move to</th></tr></thead>
            <tbody>{(list.data || []).map((o) => (
              <tr key={o.id}>
                <td className="nowrap">{dlong(o.date)}</td>
                <td className="small">{[o.building, o.floor].filter(Boolean).join(' · ')}{o.activity && <div className="muted">{o.activity}</div>}</td>
                <td className="small">{o.texts.map((x) => <div key={x}>“{x}”</div>)}{o.open && <Badge label="open" tone="warning" />}</td>
                <td className="small">{o.sources.join(', ')}</td>
                <td><select defaultValue="" onChange={(e) => move(o, e.target.value)} aria-label="Move this report to another constraint"><option value="">—</option>{types.filter((x) => x.key !== t.key).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

function KeywordRules({ c, onChanged }) {
  const toast = useToast();
  const [f, setF] = useState({ pattern: '', label: '', category: 'material' });
  const [busy, setBusy] = useState(false);
  const add = async (e) => {
    e.preventDefault();
    setBusy(true);
    try { await api.post('/constraints/rules', { kind: 'keyword', ...f }); setF({ pattern: '', label: '', category: f.category }); toast('Rule added', { type: 'success' }); onChanged(); } catch (err) { toast(err.message, { type: 'error' }); } finally { setBusy(false); }
  };
  const del = async (id) => { try { await api.del(`/constraints/rules/${id}`); onChanged(); } catch (err) { toast(err.message, { type: 'error' }); } };
  return (
    <section className="card no-print">
      <header className="chart-card-head"><div><h2>Your keyword rules</h2><div className="chart-meta">When an engineer's words contain one of these, the constraint is counted as you decide.</div></div></header>
      <div className="chart-card-body">
        {c.rules.length > 0 && (
          <table className="table compact">
            <thead><tr><th>When the engineer says…</th><th>Count it as</th><th>Category</th><th /></tr></thead>
            <tbody>{c.rules.map((r) => <tr key={r.id}><td>{r.pattern}</td><td><strong>{r.label}</strong></td><td>{r.categoryLabel}</td><td className="row-actions"><button className="icon-btn" aria-label="Delete rule" onClick={() => del(r.id)}><FiTrash2 /></button></td></tr>)}</tbody>
          </table>
        )}
        <form className="rule-form" onSubmit={add}>
          <Field label="Words (comma separated)"><input value={f.pattern} onChange={(e) => setF({ ...f, pattern: e.target.value })} placeholder="shuttering, plate, props" /></Field>
          <Field label="Constraint name"><input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Shuttering material shortage" /></Field>
          <Field label="Category"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{c.categories.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field>
          <button className="btn btn-primary" disabled={busy || !f.pattern.trim() || !f.label.trim()}><FiPlus /> Add rule</button>
        </form>
      </div>
    </section>
  );
}
