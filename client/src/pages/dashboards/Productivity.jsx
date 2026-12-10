/* Labour & productivity: per engineer and day, the workers they had and what their crew got done in that working time
   (the day, or a night shift until the next morning). The AI asks each engineer after their labour report. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import DashboardShell, { Kpi, toQuery } from '../../components/DashboardShell.jsx';
import { ChartCard } from '../../components/dashCharts.jsx';
import { Badge } from '../../components/ui.jsx';
import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/useAsync.js';
import { useRealtime } from '../../lib/realtime.js';
import { num, dlong, dshort, NR } from '../../lib/dash.js';
import { fmtClock, fmtShort, cap } from '../../lib/format.js';

const WORK_SHOWN = 3;

/** "120 m²" / "+5%" — what was done on one activity. */
const doneText = (w) => (w.measure === 'quantity' ? (w.qty > 0 ? `${num(w.qty)} ${w.unit || ''}`.trim() : 'no progress') : w.pct ? `${w.pct > 0 ? '+' : ''}${num(w.pct)}%` : 'no progress');
const tradesText = (t) => Object.entries(t || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${cap(k)} ${n}`).join(', ');
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const when = (d) => (sameDay(d, new Date()) ? fmtClock(d) : `${fmtShort(d)}, ${fmtClock(d)}`);

/** One activity over 24 hours: "50 + 30 = 80 m²" (day + night), or one shift's figure. */
function comboText(w) {
  if (w.measure === 'quantity') {
    if (!(w.total > 0)) return 'no progress';
    const total = `${num(w.total)}${w.unit ? ` ${w.unit}` : ''}`;
    return w.day > 0 && w.night > 0 ? `${num(w.day)} + ${num(w.night)} = ${total}` : total;
  }
  if (!w.totalPct) return 'no progress';
  const pc = (v) => `${v > 0 ? '+' : ''}${num(v)}%`;
  return w.dayPct && w.nightPct ? `${pc(w.dayPct)} ${pc(w.nightPct)} = ${pc(w.totalPct)}` : pc(w.totalPct);
}

/** One shift of a building-day: its workers and engineers. */
function Side({ s }) {
  if (!s.engineers.length && s.workers === null) return <span className="muted">{NR}</span>;
  return (
    <>
      {s.workers === null ? <span className="muted" title="No labour report for this shift">{NR}</span> : <strong>{s.workers}</strong>}
      <div className="cell-sub">{s.engineers.join(', ')}</div>
    </>
  );
}

/** Each building and day: the day shift and the night that began that evening, added up. */
function Combined({ list, asOf }) {
  const [all, setAll] = useState(false);
  const LIMIT = 14;
  const shown = all ? list : list.slice(0, LIMIT);
  return (
    <ChartCard title="Day + night together (24 hours)" unit="workers; work in each activity's own unit" asOf={asOf}
      note="each building's day shift and the night that began that evening, added up">
      {list.length === 0 ? <div className="chart-empty">No labour or progress reported in these days.</div> : (
        <>
          <div className="table-wrap">
            <table className="table compact prod-table">
              <thead><tr><th>Date</th><th>Building</th><th className="right">Day shift</th><th className="right">Night shift</th><th className="right">Workers (24 h)</th><th>Work done: day + night</th><th>Per worker (24 h)</th></tr></thead>
              <tbody>
                {shown.map((c) => (
                  <tr key={`${c.date}|${c.building}`}>
                    <td className="nowrap">{dshort(c.date)}</td>
                    <td className="nowrap"><strong>{c.building}</strong>{!c.bothShifts && <div className="cell-sub">{c.night.engineers.length ? 'night shift only' : 'day shift only'}</div>}</td>
                    <td className="right nowrap"><Side s={c.day} /></td>
                    <td className="right nowrap"><Side s={c.night} /></td>
                    <td className="right"><strong>{c.workers ?? NR}</strong></td>
                    <td className="prod-work">
                      {c.work.length === 0 ? <span className={c.workers > 0 ? 'warning-text' : 'muted'}>No work reported</span> : (
                        <>
                          {c.work.slice(0, WORK_SHOWN).map((w, i) => (
                            <div key={i} className="prod-work-row" title={[w.activity, w.floor].filter(Boolean).join(' · ')}>
                              <span className="prod-act">{w.activity}{w.floor ? <span className="muted"> · {w.floor}</span> : null}</span>
                              <span className="prod-qty">{comboText(w)}</span>
                            </div>
                          ))}
                          {c.work.length > WORK_SHOWN && <div className="cell-sub" title={c.work.slice(WORK_SHOWN).map((w) => `${w.activity}${w.floor ? ` (${w.floor})` : ''}: ${comboText(w)}`).join('\n')}>+{c.work.length - WORK_SHOWN} more</div>}
                        </>
                      )}
                    </td>
                    <td className="nowrap">{c.output.length && c.workers > 0
                      ? c.output.map((o) => <div key={o.unit} title={`Day shift: ${o.dayPerWorker != null ? num(o.dayPerWorker, 2) : NR} · Night shift: ${o.nightPerWorker != null ? num(o.nightPerWorker, 2) : NR} ${o.unit} per worker`}>{num(o.perWorker, 2)} {o.unit}</div>)
                      : <span className="muted">{NR}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.length > LIMIT && <div className="card-foot"><button type="button" className="link" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show all ${list.length} building-days`}</button></div>}
        </>
      )}
    </ChartCard>
  );
}

/** The follow-up of one engineer-day, as a badge (with the conversation when there is one). */
function FollowUp({ f }) {
  if (!f) return <span className="muted" title="Labour given before the follow-up started, or filled in by the project office">{NR}</span>;
  const conv = f.conversations?.[f.conversations.length - 1];
  const open = (badge) => (conv ? <Link to={`/calls/${conv.id}`} title="Open the conversation">{badge}</Link> : badge);
  switch (f.status) {
    case 'waiting': return <Badge label={`Will ask ${when(f.askAt)}`} tone="neutral" />;
    case 'asking': return <Badge label="Asking…" tone="neutral" />;
    case 'asked': return open(<Badge label={`Asked ${when(f.askedAt)} · no answer yet`} tone="warning" />);
    case 'answered': return open(<Badge label="Answered" tone="success" />);
    case 'already_reported': return <span title={f.note || ''}><Badge label="Already reported" tone="success" /></span>;
    case 'nothing_to_ask': return <span title={f.note || ''}><Badge label="No open work" tone="neutral" /></span>;
    case 'no_workers': return <Badge label="No workers" tone="neutral" />;
    case 'off': return <span title={f.note || ''}><Badge label="Switched off" tone="neutral" /></span>;
    default: return <span title={f.note || ''}><Badge label={f.status === 'failed' ? 'Could not ask' : 'Not asked'} tone="danger" /></span>;
  }
}

export default function Productivity() {
  const [filters, setFilters] = useState({});
  const query = toQuery(filters);
  const d = useAsync(() => api.get(`/productivity${query ? `?${query}` : ''}`), [query]);
  const projects = useAsync(() => api.get('/projects'), []);
  const engineers = useAsync(() => api.get('/engineers'), []);
  useRealtime('productivity:update', () => d.reload({ silent: true }));
  useRealtime('dashboard:update', () => d.reload({ silent: true }));
  useRealtime('call:update', () => d.reload({ silent: true }));
  const p = d.data;
  return (
    <DashboardShell kind="productivity" noPpt title="Labour & productivity" subtitle={p ? `${dlong(p.from)} – ${dlong(p.to)} · each engineer's workers and what their crew got done` : ''}
      data={p ? { ...p, asOf: p.to } : null} loading={d.loading} error={d.error} reload={d.reload} query={query}
      filters={<Filters value={filters} onChange={setFilters} projects={projects.data || []} engineers={engineers.data || []} />}>
      {p && <Body p={p} />}
    </DashboardShell>
  );
}

function Filters({ value, onChange, projects, engineers }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  const list = Array.isArray(engineers) ? engineers : engineers.items || [];
  return (
    <div className="dash-filters no-print">
      <label className="dash-filter"><span>From</span><input type="date" value={value.from || ''} max={value.to || undefined} onChange={(e) => set('from', e.target.value)} /></label>
      <label className="dash-filter"><span>To</span><input type="date" value={value.to || ''} onChange={(e) => set('to', e.target.value)} /></label>
      {projects.length > 1 && (
        <label className="dash-filter"><span>Project</span>
          <select value={value.project || ''} onChange={(e) => set('project', e.target.value)}>
            <option value="">All projects</option>
            {projects.map((x) => <option key={x._id} value={x._id}>{x.name}</option>)}
          </select>
        </label>
      )}
      <label className="dash-filter"><span>Engineer</span>
        <select value={value.engineer || ''} onChange={(e) => set('engineer', e.target.value)}>
          <option value="">All engineers</option>
          {list.map((x) => <option key={x._id} value={x._id}>{x.name}</option>)}
        </select>
      </label>
      {(value.from || value.to || value.project || value.engineer) ? <button type="button" className="link" onClick={() => onChange({})}>Reset</button> : null}
    </div>
  );
}

function Body({ p }) {
  const [showAll, setShowAll] = useState(false);
  const withLabour = p.rows.filter((r) => r.workers > 0);
  const manDays = withLabour.reduce((s, r) => s + r.workers, 0);
  const dayMan = withLabour.filter((r) => r.shift !== 'night').reduce((s, r) => s + r.workers, 0);
  const noWork = withLabour.filter((r) => !r.work.some((w) => w.qty > 0 || w.pct)).length;
  const asked = p.engineers.reduce((s, e) => s + e.followUps.asked, 0);
  const answered = p.engineers.reduce((s, e) => s + e.followUps.answered, 0);
  const LIMIT = 25;
  const rows = showAll ? p.rows : p.rows.slice(0, LIMIT);

  return (
    <>
      <div className="dkpi-row">
        <Kpi label="Engineers with labour" value={p.engineers.filter((e) => e.days).length} sub={`${withLabour.length} engineer-days`} />
        <Kpi label="Man-days" value={num(manDays, 0)} sub="workers × days, all engineers" />
        <Kpi label="Day / night man-days" value={`${num(dayMan, 0)} / ${num(manDays - dayMan, 0)}`} sub={`avg ${withLabour.length ? num(manDays / withLabour.length) : NR} workers per shift`} />
        <Kpi label="Days with no work reported" value={noWork} tone={noWork ? 'warning' : 'success'} sub="labour given, no progress" />
        <Kpi label="Follow-ups answered" value={asked ? `${answered} of ${asked}` : NR} tone={asked && answered < asked ? 'warning' : 'neutral'} sub="end-of-shift questions" />
      </div>

      <Combined list={p.combined || []} asOf={p.to} />

      <ChartCard title="By engineer" unit="workers; work in each activity's own unit" asOf={p.to} note="output per man-day = work done ÷ (workers × days)">
        {p.engineers.length === 0 ? <div className="chart-empty">No labour reported in these days.</div> : (
          <div className="table-wrap">
            <table className="table compact prod-table">
              <thead><tr><th>Engineer</th><th className="right">Days</th><th className="right">Avg workers</th><th className="right">Man-days</th><th>Work done</th><th>Output per man-day</th><th className="right">No work reported</th><th className="right">Follow-ups</th></tr></thead>
              <tbody>
                {p.engineers.map((e) => (
                  <tr key={e.engineerId}>
                    <td><strong>{e.engineer}</strong><div className="cell-sub">{e.shift ? `${e.shift === 'night' ? 'Night' : 'Day'} shift` : 'Shift not set'}{e.nights && e.shift !== 'night' ? ` · ${e.nights} night${e.nights === 1 ? '' : 's'}` : ''}</div></td>
                    <td className="right">{e.days || NR}</td>
                    <td className="right">{num(e.avgWorkers)}</td>
                    <td className="right">{e.manDays || NR}</td>
                    <td>{e.output.length ? e.output.map((o) => <div key={o.unit}>{num(o.qty)} {o.unit}</div>) : <span className="muted">{NR}</span>}</td>
                    <td>{e.output.length ? e.output.map((o) => <div key={o.unit}>{num(o.perManDay, 2)} {o.unit}</div>) : <span className="muted">{NR}</span>}</td>
                    <td className={`right ${e.days - e.daysWithWork > 0 ? 'warning-text' : ''}`}>{e.days ? e.days - e.daysWithWork : NR}</td>
                    <td className="right">{e.followUps.asked ? `${e.followUps.answered} of ${e.followUps.asked}` : NR}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ChartCard>

      <ChartCard title="Day by day" unit="workers; work in each activity's own unit" asOf={p.to}
        note="day shift = the work updated that day; night shift = from the labour report to the next afternoon">
        {p.rows.length === 0 ? <div className="chart-empty">No labour or progress reported in these days.</div> : (
          <>
            <div className="table-wrap">
              <table className="table compact prod-table">
                <thead><tr><th>Date</th><th>Engineer</th><th>Shift</th><th className="right">Workers</th><th>Work done</th><th>Per worker</th><th>Follow-up</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.engineerId}|${r.date}`}>
                      <td className="nowrap">{dshort(r.date)}</td>
                      <td><strong>{r.engineer}</strong><div className="cell-sub">{r.buildings.map((b) => b.name).filter(Boolean).join(', ') || NR}</div></td>
                      <td className="nowrap">{r.shift === 'night' ? 'Night' : 'Day'}<div className="cell-sub">{r.workers === null ? 'no labour given' : r.byOffice && !r.labourAt ? 'by the office' : r.labourAt ? `labour ${fmtClock(r.labourAt)}` : ''}</div></td>
                      <td className="right" title={tradesText(r.trades)}>{r.workers === null ? <span className="muted" title="No labour report">{NR}</span> : <strong>{r.workers}</strong>}</td>
                      <td className="prod-work">
                        {r.work.length === 0 ? <span className={r.workers > 0 ? 'warning-text' : 'muted'}>No work reported</span> : (
                          <>
                            {r.work.slice(0, WORK_SHOWN).map((w, i) => (
                              <div key={i} className="prod-work-row" title={[w.activity, w.building, w.floor].filter(Boolean).join(' · ')}>
                                <span className="prod-act">{w.activity}{w.floor ? <span className="muted"> · {w.floor}</span> : null}</span>
                                <span className="prod-qty">{doneText(w)}</span>
                              </div>
                            ))}
                            {r.work.length > WORK_SHOWN && <div className="cell-sub" title={r.work.slice(WORK_SHOWN).map((w) => `${w.activity}${w.floor ? ` (${w.floor})` : ''}: ${doneText(w)}`).join('\n')}>+{r.work.length - WORK_SHOWN} more</div>}
                          </>
                        )}
                      </td>
                      <td className="nowrap">{r.output.length && r.workers > 0 ? r.output.map((o) => <div key={o.unit}>{num(o.perWorker, 2)} {o.unit}</div>) : <span className="muted">{NR}</span>}</td>
                      <td><FollowUp f={r.followUp} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {p.rows.length > LIMIT && (
              <div className="card-foot">
                <button type="button" className="link" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Show fewer' : `Show all ${p.rows.length} days`}</button>
              </div>
            )}
          </>
        )}
      </ChartCard>
    </>
  );
}
