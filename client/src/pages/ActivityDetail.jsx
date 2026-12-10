import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { FiArrowLeft, FiEdit2, FiPhoneCall, FiCheck } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { fmtShort, fmtDT, cap, isOverdue } from '../lib/format.js';
import { num, isQty, actualText, varianceText, plannedPercent, scheduleBadge, CATEGORY_LABEL } from '../lib/progress.js';
import { Badge, Card, EmptyState, ErrorBanner, PageHeader, Spinner, useToast } from '../components/ui.jsx';
import { PlanActualChart, DailyBars, PlanBar } from '../components/charts.jsx';
import ActivityModal from '../components/ActivityModal.jsx';
import StartCallModal from '../components/StartCallModal.jsx';
import HoverText from '../components/HoverText.jsx';

const shortKey = (k) => (k ? new Date(`${k}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '');

export default function ActivityDetail() {
  const { id } = useParams();
  const { isAdmin } = useAuth();
  const toast = useToast();
  const { data: a, error, loading, reload } = useAsync(() => api.get(`/activities/${id}`), [id]);
  const [edit, setEdit] = useState(false);
  const [callOpen, setCallOpen] = useState(false);
  useRealtime('call:update', () => reload({ silent: true }));

  const daily = useMemo(() => (a?.history || []).filter((h) => h.todayQuantity !== null && h.todayQuantity !== undefined)
    .map((h) => ({ label: shortKey(h.date), actual: h.todayQuantity, target: h.plannedTarget })), [a]);

  if (loading && !a) return <Spinner label="Loading activity…" />;
  if (error && !a) return <ErrorBanner error={error} onRetry={reload} />;
  if (!a) return null;
  const qty = isQty(a);
  const u = qty ? a.unit : '%';
  const s = a.schedule || {};
  const history = [...(a.history || [])].reverse();
  const closeItem = (o) => api.patch(`/openitems/${o._id}`, { status: 'closed', closedAt: new Date() }).then(() => { toast('Action item closed'); reload({ silent: true }); }).catch((e) => toast(e.message, { type: 'error' }));

  return (
    <>
      <Link to={`/projects/${a.project?._id || a.project}`} className="back-link"><FiArrowLeft /> {a.project?.name || 'Project'}</Link>
      <PageHeader eyebrow={[a.code, a.building, a.floor].filter(Boolean).join(' · ')} title={a.activity}
        subtitle={<>Responsible: {a.engineer?.name || <span className="danger-text">no engineer assigned</span>}{a.responsiblePerson ? ` · ${a.responsiblePerson}` : ''}</>}
        actions={isAdmin && <>
          <button className="btn btn-secondary" onClick={() => setEdit(true)}><FiEdit2 /> Edit</button>
          <button className="btn btn-primary" onClick={() => setCallOpen(true)} disabled={!a.engineer}><FiPhoneCall /> Ask for update</button>
        </>} />

      <div className="kpi-row">
        <div className="kpi"><span>Completed</span><strong>{actualText(a)}</strong><PlanBar percent={a.progress} plannedPercent={plannedPercent(a)} behind={s.behind} /></div>
        <div className="kpi"><span>Planned to date</span><strong>{s.planned != null ? `${num(s.planned)} ${u}` : '—'}</strong><small className={s.behind ? 'danger-text' : 'muted'}>{varianceText(a)}</small></div>
        <div className="kpi"><span>Today's target</span><strong>{a.todayTarget != null ? `${num(a.todayTarget)} ${u}` : '—'}</strong><small className="muted">{qty && a.dailyTarget ? `Standard ${num(a.dailyTarget)} ${u}/day` : 'No daily target'}</small></div>
        <div className="kpi"><span>Last reported</span><strong>{a.lastDailyQuantity != null ? `${num(a.lastDailyQuantity)} ${u}` : '—'}</strong><small className="muted">{a.lastUpdateAt ? fmtDT(a.lastUpdateAt) : 'No update yet'}</small></div>
        <div className="kpi"><span>Finish</span><strong>{fmtShort(a.plannedDate)}</strong><small className={a.forecastDate && a.plannedDate && new Date(a.forecastDate) > new Date(a.plannedDate) ? 'danger-text' : 'muted'}>{a.forecastDate ? `Forecast ${fmtShort(a.forecastDate)}` : 'Planned'}</small></div>
        <div className="kpi"><span>Status</span><strong><Badge value={scheduleBadge(a)} /></strong><small className="muted">{a.tomorrowTarget != null ? `Tomorrow: ${num(a.tomorrowTarget)} ${u}` : cap(a.status)}</small></div>
      </div>

      {a.combined && <AllFloors c={a.combined} unit={u} qty={qty} currentId={a._id} />}

      <div className="grid-2">
        <Card title={`${a.combined ? `This floor (${a.floor || '—'}): ` : ''}Planned vs actual (cumulative${qty ? `, ${a.unit}` : ', %'})`}>
          <PlanActualChart points={a.curve} unit={u} />
          {!a.plannedStart && !a.plannedDate && <p className="muted small">Add a planned start and finish (and a daily target) to draw the planned line.</p>}
        </Card>
        <Card title={`${a.combined ? `This floor (${a.floor || '—'}): ` : ''}Daily output vs target`}>
          {qty ? <DailyBars rows={daily} unit={a.unit} /> : <EmptyState title="Daily output is tracked for quantity activities" text="This activity is tracked in % complete." />}
        </Card>
      </div>

      <Card title="Progress history" padded={false} actions={<span className="muted small">Every update is kept; nothing is overwritten</span>}>
        {history.length === 0 ? <EmptyState title="No progress recorded yet" /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Date</th><th>Source</th>{qty ? <><th>Previous</th><th>Today</th><th>Total</th><th>Target</th><th>Shortfall</th></> : <><th>Previous</th><th>Now</th></>}<th>Reason / notes</th><th>Next</th></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h._id}>
                    <td className="nowrap">{shortKey(h.date)}<div className="cell-sub">{fmtDT(h.reportedAt)}</div></td>
                    <td>{h.source === 'ai_conversation' ? <>{h.conversation ? <Link to={`/calls/${h.conversation}`}>AI conversation</Link> : 'AI conversation'}<div className="cell-sub">{h.engineer?.name}</div></> : <>Admin entry<div className="cell-sub">{h.notes}</div></>}</td>
                    {qty ? <>
                      <td>{num(h.previousQuantity)}</td>
                      <td>{h.todayQuantity != null ? <strong>{num(h.todayQuantity)}</strong> : '—'}</td>
                      <td>{num(h.cumulativeQuantity)}</td>
                      <td>{num(h.plannedTarget)}</td>
                      <td className={h.shortfall > 0 ? 'danger-text' : ''}>{h.shortfall != null ? num(h.shortfall) : '—'}</td>
                    </> : <>
                      <td>{h.previousPercent != null ? `${num(h.previousPercent)}%` : '—'}</td>
                      <td><strong>{h.currentPercent != null ? `${num(h.currentPercent)}%` : '—'}</strong></td>
                    </>}
                    <td>
                      {h.delayReason || (h.source === 'ai_conversation' ? <span className="muted">No delay</span> : '')}
                      {h.delayCategory && <div className="cell-sub">{CATEGORY_LABEL[h.delayCategory] || cap(h.delayCategory)}</div>}
                      {h.equipment?.name && <div className="cell-sub">{cap(h.equipment.name)}: {h.equipment.operational === true ? 'operational' : h.equipment.operational === false ? `down${h.equipment.expectedDate ? `, back ${fmtShort(h.equipment.expectedDate)}` : ''}` : 'status not given'}</div>}
                      {h.manpower?.additionalRequired != null && <div className="cell-sub">Needs {h.manpower.additionalRequired} more workers{h.manpower.expectedDate ? ` by ${fmtShort(h.manpower.expectedDate)}` : ''}</div>}
                      {(h.flags || []).length > 0 && <div className="cell-sub">{h.flags.map((f) => <Badge key={f} value={f} label={cap(f)} tone="warning" />)}</div>}
                    </td>
                    <td className="nowrap">{h.tomorrowTarget != null ? `${num(h.tomorrowTarget)} ${u}` : ''}{h.expectedRecoveryDate && <div className="cell-sub">Recover by {fmtShort(h.expectedRecoveryDate)}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Action items" padded={false}>
        {(a.actionItems || []).length === 0 ? <EmptyState title="No action items" text="Actions agreed in AI conversations for this activity appear here." /> : (
          <ul className="list">
            {a.actionItems.map((o) => (
              <li key={o._id} className={`list-row ${o.status === 'closed' ? 'is-closed' : ''}`}>
                <span className={`cat-dot cat-${o.category}`} />
                <div className="list-main">
                  <div className="list-title"><HoverText text={o.description} /></div>
                  <div className="list-sub">{o.responsible || 'Not assigned'} · <span className={o.status === 'open' && isOverdue(o.dueDate) ? 'danger-text' : ''}>due {fmtShort(o.dueDate)}</span></div>
                </div>
                <Badge value={o.status === 'open' && isOverdue(o.dueDate) ? 'overdue' : o.status} />
                {isAdmin && o.status === 'open' && <button className="icon-btn" title="Close" aria-label="Close action item" onClick={() => closeItem(o)}><FiCheck /></button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {edit && <ActivityModal item={a} ctx={{ project: a.project?._id || a.project, building: a.building, floor: a.floor }} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload({ silent: true }); }} />}
      {callOpen && <StartCallModal open onClose={() => setCallOpen(false)} preset={{ project: a.project?._id || a.project, engineer: a.engineer?._id, scope: 'engineer', activities: [a._id] }} />}
    </>
  );
}

/** The same activity on every floor of the building, as one graph. */
function AllFloors({ c, unit, qty, currentId }) {
  const daily = (c.daily || []).map((d) => ({ label: shortKey(d.date), actual: d.quantity, target: d.target }));
  return (
    <>
      <div className="kpi-row">
        <div className="kpi"><span>{c.building} · all {c.floors} floors</span><strong>{qty ? `${num(c.done)} / ${num(c.total)} ${unit}` : `${num(c.actualPct)}%`}</strong><PlanBar percent={c.actualPct || 0} plannedPercent={c.plannedPct} behind={c.behindFloors > 0} /></div>
        <div className="kpi"><span>Planned to date (all floors)</span><strong>{qty ? (c.planned != null ? `${num(c.planned)} ${unit}` : '—') : (c.plannedPct != null ? `${num(c.plannedPct)}%` : '—')}</strong><small className={c.variancePts < -5 ? 'danger-text' : 'muted'}>{c.variancePts == null ? 'no plan dates' : `${c.variancePts > 0 ? '+' : ''}${num(c.variancePts)} pts vs plan`}</small></div>
        <div className="kpi"><span>Floors behind plan</span><strong className={c.behindFloors ? 'danger-text' : ''}>{c.behindFloors} of {c.floors}</strong><small className="muted">{c.completedFloors} completed</small></div>
      </div>
      <div className="grid-2">
        <Card title={`${c.building} · all floors: planned vs actual (cumulative${qty ? `, ${unit}` : ', average %'})`}>
          <PlanActualChart points={c.curve} unit={unit} />
        </Card>
        <Card title={`${c.building} · all floors: ${qty ? 'daily output vs target' : 'floors'}`}>
          {qty && daily.length ? <DailyBars rows={daily} unit={unit} /> : (
            <table className="table compact">
              <thead><tr><th>Floor</th><th>Progress</th><th className="right">{qty ? 'Done' : '%'}</th></tr></thead>
              <tbody>{c.floorRows.map((f) => (
                <tr key={f.id}><td>{String(f.id) === String(currentId) ? <strong>{f.floor}</strong> : <Link to={`/activities/${f.id}`}>{f.floor}</Link>}</td><td style={{ width: '45%' }}><PlanBar percent={f.actualPct || 0} plannedPercent={f.plannedPct} behind={f.behind} /></td><td className="right">{qty ? `${num(f.done)} / ${num(f.total)}` : `${num(f.actualPct)}%`}</td></tr>
              ))}</tbody>
            </table>
          )}
        </Card>
      </div>
      {qty && daily.length > 0 && (
        <Card title={`${c.building}: each floor`} padded={false}>
          <table className="table compact">
            <thead><tr><th>Floor</th><th>Progress</th><th className="right">Done</th></tr></thead>
            <tbody>{c.floorRows.map((f) => (
              <tr key={f.id}><td>{String(f.id) === String(currentId) ? <strong>{f.floor}</strong> : <Link to={`/activities/${f.id}`}>{f.floor}</Link>}</td><td style={{ width: '45%' }}><PlanBar percent={f.actualPct || 0} plannedPercent={f.plannedPct} behind={f.behind} /></td><td className="right">{`${num(f.done)} / ${num(f.total)} ${unit}`}</td></tr>
            ))}</tbody>
          </table>
        </Card>
      )}
    </>
  );
}
