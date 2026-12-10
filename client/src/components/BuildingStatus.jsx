/* Where each building stands today, from its progress (not from the baseline calendar):
 * the phase the work is in, how far it has got, the phase the plan says, day N of the project,
 * days left to the planned and to the expected handover, and how the delay moved. Shown on every dashboard. */
import { Badge, Spinner } from './ui.jsx';
import { api } from '../lib/api.js';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { toQuery } from './DashboardShell.jsx';
import { num, dlong, dshort } from '../lib/dash.js';

const days = (n) => `${num(n, 0)} day${n === 1 ? '' : 's'}`;
const moved = (v) => (v == null ? null : v > 0 ? `+${days(v)}` : v < 0 ? `−${days(-v)}` : 'no change');

function StatusCard({ s }) {
  const late = s.delayDays > 0;
  const now = s.now || {};
  const pg = now.progress;
  const overdue = s.daysLeftPlanned < 0;
  const dayPct = s.plannedDays ? Math.min(100, (s.dayOfProject / s.plannedDays) * 100) : 0;
  const ch = s.change || {};
  return (
    <div className={`bstatus ${late ? 'bstatus-late' : 'bstatus-ok'}`}>
      <div className="bstatus-head">
        <strong>{s.building}</strong>
        {s.completed ? <Badge label="All phases finished" tone="success" /> : <Badge label={late ? `Late by ${days(s.delayDays)}` : 'On plan'} tone={late ? 'danger' : 'success'} />}
      </div>

      {/* the phase the work is in, from the progress */}
      <div className="bstatus-now">
        <span className="bstatus-label">Now (from progress)</span>
        <div className="bstatus-phase">{s.completed ? 'All phases finished' : <>Phase {now.phase} · {now.name}</>}</div>
        {pg ? (
          <div className="bstatus-bar" title={`${num(pg.done, 0)} of ${num(pg.total, 0)} ${pg.unit}`}>
            <span style={{ width: `${pg.pct}%` }} />
            <em>{num(pg.pct)}% · {num(pg.done, 0)} of {num(pg.total, 0)} {pg.unit}</em>
          </div>
        ) : !s.completed && <div className="muted small">{now.reported ? 'work reported in this phase' : 'no progress reported in this phase yet'}</div>}
        {!s.completed && now.daysIn > 0 && (
          <div className={`small ${now.daysIn > now.plannedDays ? 'danger-text' : 'muted'}`}>
            in this phase {days(now.daysIn)} (planned {days(now.plannedDays)}){now.delayDays > 0 ? ` · expected to finish ${dshort(now.expectedFinish)}` : ''}
          </div>
        )}
        {s.alsoUnderWay?.length > 0 && <div className="muted small">also under way: {s.alsoUnderWay.map((x) => `Phase ${x.phase} · ${x.name}`).join(', ')}</div>}
      </div>

      {/* what the baseline says for today */}
      <div className="bstatus-plan small">
        Plan for today: <strong>{!s.planned ? 'not started yet' : s.planned.handover ? `handed over (${dshort(s.plannedHandover)})` : `Phase ${s.planned.phase} · ${s.planned.name}`}</strong>
        {s.behindBy > 0 && <span className="danger-text"> · {s.behindBy} phase{s.behindBy === 1 ? '' : 's'} behind</span>}
      </div>

      {/* the day count: day N of the project, days left */}
      <div className="bstatus-days">
        <div className="bstatus-track" title={`Day ${s.dayOfProject} of ${s.plannedDays} planned`}><span className={overdue ? 'over' : ''} style={{ width: `${dayPct}%` }} /></div>
        <div className="bstatus-nums">
          <div><span title="Day of the project">Day</span><strong>{num(s.dayOfProject, 0)}</strong><small>of {num(s.plannedDays, 0)} planned</small></div>
          <div className={overdue ? 'bad' : ''}><span title="Days left to the planned handover">Days left (plan)</span><strong>{overdue ? `−${num(-s.daysLeftPlanned, 0)}` : num(s.daysLeftPlanned, 0)}</strong><small>{overdue ? `was due ${dshort(s.plannedHandover)}` : `to ${dshort(s.plannedHandover)}`}</small></div>
          <div className={late ? 'bad' : 'good'}><span title="Days left to the expected handover">Days left (exp.)</span><strong>{num(s.daysLeftExpected, 0)}</strong><small>to {dshort(s.expectedHandover)} {String(s.expectedHandover).slice(0, 4)}</small></div>
        </div>
      </div>

      {(ch.day != null || ch.week != null) && (
        <div className="bstatus-change small">
          Delay {['day', 'week', 'month'].filter((k) => ch[k] != null).map((k) => (
            <span key={k} className={ch[k] > 0 ? 'danger-text' : ch[k] < 0 ? 'success-text' : 'muted'}>{moved(ch[k])} {k === 'day' ? 'since yesterday' : k === 'week' ? 'in 7 days' : 'in 30 days'}</span>
          ))}
          {ch.week < 0 && <span className="success-text"> · recovering</span>}
        </div>
      )}
    </div>
  );
}

/** rows: from the dashboard's own data (Portfolio). */
export default function BuildingStatus({ rows, date, title = 'Where each building stands today' }) {
  if (!rows?.length) return null;
  return (
    <section className="bstatus-wrap">
      <h3 className="dash-section">{title}{date ? <span className="muted small"> · live, {dlong(date)}</span> : null}</h3>
      <div className="bstatus-grid">{rows.map((s) => <StatusCard key={String(s.buildingId)} s={s} />)}</div>
    </section>
  );
}

/** Loads the status itself (for the dashboards that do not work out the program): project / building names filter it. */
export function BuildingStatusLive({ project, buildingNames = [], to }) {
  const query = toQuery({ project, to });
  const d = useAsync(() => api.get(`/dashboards/status${query ? `?${query}` : ''}`), [query]);
  useRealtime('dashboard:update', () => d.reload({ silent: true }));
  if (d.loading && !d.data) return <div className="bstatus-wrap"><Spinner /></div>;
  if (!d.data) return null;
  const rows = buildingNames.length ? d.data.rows.filter((r) => buildingNames.some((n) => n.replace(/[\s_-]+/g, '').toLowerCase() === r.building.replace(/[\s_-]+/g, '').toLowerCase())) : d.data.rows;
  return <BuildingStatus rows={rows} date={d.data.date} />;
}
