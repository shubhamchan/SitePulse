import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { FiArrowLeft, FiPhoneCall, FiPlus, FiTrash2, FiEdit2, FiDownload, FiCheck, FiFlag, FiList, FiAlertCircle, FiCpu } from 'react-icons/fi';
import { api, downloadReport } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { fmtShort, fmtDT, isOverdue, cap } from '../lib/format.js';
import { num, actualText, varianceText, plannedPercent } from '../lib/progress.js';
import { Badge, Card, ConfirmDialog, EmptyState, ErrorBanner, Field, Modal, PageHeader, ProgressBar, Spinner, useToast } from '../components/ui.jsx';
import StartCallModal from '../components/StartCallModal.jsx';
import RoundModal from '../components/RoundModal.jsx';
import ActivityModal from '../components/ActivityModal.jsx';
import BulkActivityModal from '../components/BulkActivityModal.jsx';
import { PlanBar } from '../components/charts.jsx';
import { ProjectFormModal } from './Projects.jsx';
import BuildingRollup from '../components/BuildingRollup.jsx';
import BuildingTeam from '../components/BuildingTeam.jsx';
import HoverText from '../components/HoverText.jsx';

const norm = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();

export default function ProjectDetail() {
  const { id } = useParams();
  const { isAdmin } = useAuth();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => Promise.all([api.get(`/projects/${id}/overview`), api.get(`/activities?project=${id}`)])
    .then(([o, acts]) => ({ ...o, activities: acts })), [id]);
  const search = useLocation().search || '';
  const wantBuilding = new URLSearchParams(search).get('building');
  // 'all' · 'b:<building>' (all floors of a building) · 'l:<building|floor>' (one floor)
  const [loc, setLoc] = useState(wantBuilding ? `b:${wantBuilding}` : 'all');
  const [modal, setModal] = useState(null); // {type, item}
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  useRealtime('call:update', () => reload({ silent: true }));

  const locations = useMemo(() => (data ? data.project.buildings.flatMap((b) => b.floors.map((f) => ({ key: `${b.name}|${f}`, building: b.name, floor: f }))) : []), [data]);
  // one building = all its floors (a building entered with its floor in the name belongs to the building)
  const groups = useMemo(() => (data ? data.buildingGroups || data.project.buildings.map((b) => ({ name: b.name, sources: [b.name], locations: b.floors.map((f) => ({ key: `${b.name}|${f}`, building: b.name, floor: f, label: f })), floors: b.floors.length, rollup: null })) : []), [data]);
  const allLocs = useMemo(() => groups.flatMap((g) => g.locations.map((l) => ({ ...l, group: g.name }))), [groups]);
  useEffect(() => {
    if (!data || loc === 'all') return;
    if (loc.startsWith('b:') && !groups.some((g) => norm(g.name) === norm(loc.slice(2)))) setLoc('all');
    if (loc.startsWith('l:') && !allLocs.some((l) => l.key === loc.slice(2))) setLoc('all');
  }, [data, groups, allLocs, loc]);

  if (loading && !data) return <Spinner label="Loading project…" />;
  if (error && !data) return <ErrorBanner error={error} onRetry={reload} />;
  if (!data) return null;

  const all = loc === 'all';
  const floorLoc = loc.startsWith('l:') ? allLocs.find((l) => l.key === loc.slice(2)) || null : null;
  const group = loc.startsWith('b:') ? groups.find((g) => norm(g.name) === norm(loc.slice(2))) : floorLoc ? groups.find((g) => g.name === floorLoc.group) : null;
  const wholeBuilding = Boolean(group && !floorLoc);
  const current = floorLoc ? { building: floorLoc.building, floor: floorLoc.floor } : group ? { building: group.sources[0] } : {};
  const inGroup = (x) => group && group.sources.some((s) => norm(s) === norm(x.building));
  const at = (x) => all || (floorLoc ? x.building === floorLoc.building && (x.floor || '') === (floorLoc.floor || '') : inGroup(x));
  const activities = data.activities.filter(at);
  const milestones = data.milestones.filter(at);
  const openItems = data.openItems.filter(at);
  const calls = data.conversations.filter((c) => all || c.scope === 'engineer' || c.scope === 'building' || at(c));
  const countFor = (l) => data.openItems.filter((o) => o.status === 'open' && o.building === l.building && (o.floor || '') === (l.floor || '')).length;
  const avg = activities.length ? activities.reduce((n, w) => n + (w.progress || 0), 0) / activities.length : 0;
  const groupPct = (g) => g.rollup?.overall.actualPct;
  const behind = activities.filter((a) => a.schedule?.behind && a.status !== 'completed').length;

  const run = async (fn, msg) => {
    setBusy(true);
    try { await fn(); toast(msg); setConfirm(null); await reload({ silent: true }); } catch (e) { toast(e.message, { type: 'error' }); } finally { setBusy(false); }
  };
  const download = (cid) => downloadReport(cid).then((n) => toast(`Downloaded ${n}`)).catch((e) => toast(e.message, { type: 'error' }));
  const locLabel = (x) => [x.building, x.floor].filter(Boolean).join(' · ');

  return (
    <>
      <Link to="/projects" className="back-link"><FiArrowLeft /> Projects</Link>
      <PageHeader eyebrow={[data.project.code, data.project.client, data.project.location].filter(Boolean).join(' · ')} title={data.project.name}
        actions={<>
          {isAdmin && <button className="btn btn-secondary" onClick={() => setModal({ type: 'project' })}><FiEdit2 /> Edit</button>}
          {floorLoc && <button className="btn btn-secondary" onClick={() => setModal({ type: 'call' })}><FiPhoneCall /> Call about this floor</button>}
          {isAdmin && <button className="btn btn-primary" onClick={() => setModal({ type: 'round' })}><FiCpu /> Run AI update round</button>}
        </>} />

      <div className="loc-tabs" role="tablist" aria-label="Buildings">
        <button role="tab" aria-selected={all} className={`loc-tab ${all ? 'active' : ''}`} onClick={() => setLoc('all')}>
          <span className="loc-building">Whole project</span>
          <span className="loc-floor">All activities</span>
        </button>
        {groups.map((g) => {
          const n = data.openItems.filter((o) => o.status === 'open' && g.sources.some((s) => norm(s) === norm(o.building))).length;
          const active = group?.name === g.name;
          return (
            <button key={g.name} role="tab" aria-selected={active} className={`loc-tab ${active ? 'active' : ''}`} onClick={() => setLoc(`b:${g.name}`)}>
              <span className="loc-building">{g.name}</span>
              <span className="loc-floor">All {g.floors} floor{g.floors === 1 ? '' : 's'}{groupPct(g) != null ? ` · ${num(groupPct(g))}%` : ''}{n > 0 && <span className="loc-count">{n}</span>}</span>
            </button>
          );
        })}
      </div>
      {group && group.locations.length > 0 && (
        <div className="floor-chips" role="tablist" aria-label={`Floors of ${group.name}`}>
          <button role="tab" aria-selected={wholeBuilding} className={`chip ${wholeBuilding ? 'chip-on' : ''}`} onClick={() => setLoc(`b:${group.name}`)}>All floors together</button>
          {group.locations.map((l) => {
            const n = countFor(l);
            return <button key={l.key} role="tab" aria-selected={floorLoc?.key === l.key} className={`chip ${floorLoc?.key === l.key ? 'chip-on' : ''}`} onClick={() => setLoc(`l:${l.key}`)}>{l.label}{n > 0 && <span className="loc-count">{n}</span>}</button>;
          })}
        </div>
      )}

      {wholeBuilding && group.rollup && <BuildingRollup rollup={group.rollup} name={group.name} compact />}

      {group && <BuildingTeam key={group.name} projectId={id} building={group.name} isAdmin={isAdmin} onChanged={() => reload({ silent: true })} />}

      {!wholeBuilding && <div className="mini-stats">
        <div><span className="muted small">Average progress</span><ProgressBar value={avg} size="lg" /></div>
        <div><span className="muted small">Activities</span><strong>{activities.length}</strong></div>
        <div><span className="muted small">Behind plan</span><strong className={behind ? 'danger-text' : ''}>{behind}</strong></div>
        <div><span className="muted small">Open action items</span><strong className={openItems.some((o) => o.status === 'open') ? 'warning-text' : ''}>{openItems.filter((o) => o.status === 'open').length}</strong></div>
      </div>}

      <Card title="Activities" padded={false} actions={isAdmin && <><button className="btn btn-ghost btn-sm" onClick={() => setModal({ type: 'bulk' })}><FiPlus /> Add several</button><button className="btn btn-ghost btn-sm" onClick={() => setModal({ type: 'work', item: {} })}><FiPlus /> Add activity</button></>}>
        {activities.length === 0 ? <EmptyState icon={FiList} title={all ? 'No activities yet' : wholeBuilding ? `No activities in ${group.name} yet` : 'No activities on this floor'} text={isAdmin ? 'Add activities with their planned dates and responsible engineer — as % complete (HVAC, plumbing, wiring, plastering…) or with quantities and a daily target. The AI asks only about what is entered here.' : undefined} action={isAdmin && <><button className="btn btn-primary btn-sm" onClick={() => setModal({ type: 'bulk' })}><FiPlus /> Add several activities</button> <button className="btn btn-secondary btn-sm" onClick={() => setModal({ type: 'work', item: {} })}><FiPlus /> Add one</button></>} /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Activity</th><th style={{ width: '20%' }}>Progress <span className="muted small">(| = plan)</span></th><th>Actual</th><th>Vs plan</th><th>Today's target</th><th>Planned finish</th><th>Last update</th>{isAdmin && <th />}</tr></thead>
              <tbody>
                {activities.map((w) => (
                  <tr key={w._id}>
                    <td className="col-main">
                      <Link to={`/activities/${w._id}`} className="strong-link">{w.activity}</Link>
                      <div className="cell-sub">{[all ? locLabel(w) : wholeBuilding ? w.floor || locLabel(w) : null, w.engineer?.name || 'No engineer assigned'].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td><PlanBar percent={w.progress} plannedPercent={plannedPercent(w)} behind={w.schedule?.behind} /></td>
                    <td className="nowrap">{actualText(w)}</td>
                    <td className={`nowrap ${w.schedule?.behind ? 'danger-text' : ''}`}>{varianceText(w)}</td>
                    <td className="nowrap">{w.todayTarget != null ? `${num(w.todayTarget)} ${w.unit || ''}` : '—'}</td>
                    <td className={`nowrap ${w.forecastDate && w.plannedDate && new Date(w.forecastDate) > new Date(w.plannedDate) ? 'danger-text' : ''}`}>{fmtShort(w.plannedDate)}{w.forecastDate && <div className="cell-sub">Forecast {fmtShort(w.forecastDate)}</div>}</td>
                    <td className="nowrap">{w.lastUpdate ? <>{fmtDT(w.lastUpdate.reportedAt)}<div className="cell-sub">{w.lastUpdate.source === 'ai_conversation' ? 'AI conversation' : 'Admin entry'}</div></> : <span className="muted">—</span>}</td>
                    {isAdmin && (
                      <td className="row-actions">
                        <button className="icon-btn" aria-label={`Edit ${w.activity}`} onClick={() => setModal({ type: 'work', item: w })}><FiEdit2 /></button>
                        <button className="icon-btn danger" aria-label={`Delete ${w.activity}`} onClick={() => setConfirm({ title: `Delete ${w.activity}?`, message: 'Activities with AI progress history cannot be deleted (put them on hold instead).', action: () => api.del(`/activities/${w._id}`), done: 'Activity deleted' })}><FiTrash2 /></button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="grid-2">
        <Card title="Milestones" padded={false} actions={isAdmin && floorLoc && <button className="btn btn-ghost btn-sm" onClick={() => setModal({ type: 'milestone', item: {} })}><FiPlus /> Add milestone</button>}>
          {milestones.length === 0 ? <EmptyState icon={FiFlag} title="No milestones" text={!floorLoc && isAdmin ? 'Pick a floor to add a milestone.' : undefined} /> : (
            <ul className="list">
              {milestones.map((m) => (
                <li key={m._id} className="list-row">
                  <div className="list-main">
                    <div className="list-title">{m.name}</div>
                    <div className="list-sub">{all ? `${locLabel(m)} · ` : ''}Planned {fmtShort(m.plannedDate)}{m.revisedDate && <span className="danger-text"> · revised {fmtShort(m.revisedDate)}</span>}</div>
                    {m.delayReason && <div className="list-sub">{m.delayReason}</div>}
                  </div>
                  <Badge value={m.status} />
                  {isAdmin && <button className="icon-btn danger" aria-label={`Delete ${m.name}`} onClick={() => setConfirm({ title: `Delete ${m.name}?`, message: 'This milestone will be removed from the plan.', action: () => api.del(`/milestones/${m._id}`), done: 'Milestone deleted' })}><FiTrash2 /></button>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Action items and follow-ups" padded={false}>
          {openItems.length === 0 ? <EmptyState icon={FiAlertCircle} title="Nothing recorded" text="Open items are asked about first in the next AI conversation." /> : (
            <ul className="list">
              {openItems.map((o) => (
                <li key={o._id} className={`list-row ${o.status === 'closed' ? 'is-closed' : ''}`}>
                  <span className={`cat-dot cat-${o.category}`} />
                  <div className="list-main">
                    <div className="list-title"><HoverText text={o.description} /></div>
                    <div className="list-sub">{cap(o.category)} · {o.responsible || 'Not assigned'} · <span className={o.status === 'open' && isOverdue(o.dueDate) ? 'danger-text' : ''}>due {fmtShort(o.dueDate)}</span></div>
                    {o.status === 'open' && o.awaitingOffice && <div className="list-sub danger-text">Not resolved by its date — waiting for the project office&apos;s reply</div>}
                    {o.officeReply && <div className="list-sub">Office reply ({fmtShort(o.officeReplyAt)}{o.officeReplyBy ? `, ${o.officeReplyBy}` : ''}): {o.officeReply}</div>}
                  </div>
                  {o.escalate && o.status === 'open' ? <Badge value="escalate" /> : <Badge value={o.status} />}
                  {isAdmin && o.status === 'open' && o.awaitingOffice && <button className="btn btn-primary btn-sm" onClick={() => setModal({ type: 'reply', item: o })}>Reply to engineer</button>}
                  {isAdmin && o.status === 'open' && <button className="icon-btn" title="Mark resolved" aria-label="Mark resolved" onClick={() => run(() => api.patch(`/openitems/${o._id}`, { status: 'closed', closedAt: new Date() }), 'Marked as resolved')}><FiCheck /></button>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {isAdmin && <AutomationCard project={data.project} onSaved={() => reload({ silent: true })} />}

      <Card title="Conversation history and reports" padded={false}>
        {calls.length === 0 ? <EmptyState icon={FiPhoneCall} title="No conversations yet" /> : (
          <ul className="list">
            {calls.map((c) => (
              <li key={c._id} className="list-row">
                <div className="list-main">
                  <Link to={`/calls/${c._id}`} className="list-title">{fmtDT(c.createdAt)} · {c.engineer?.name || 'Former engineer'}</Link>
                  <div className="list-sub">{c.scope === 'building' ? `Daily site report · ${c.building}` : c.scope === 'engineer' ? `${(c.activities || []).length} activit${(c.activities || []).length === 1 ? 'y' : 'ies'}` : locLabel(c)} · {c.channel === 'voice' ? 'Phone call' : c.channel === 'whatsapp' ? 'WhatsApp' : 'Site app'}</div>
                </div>
                <Badge value={c.status === 'active' ? c.communicationStatus || 'active' : c.status} />
                {isAdmin && c.status === 'completed' && <button className="btn btn-ghost btn-sm" onClick={() => download(c._id)}><FiDownload /> PPT</button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {modal?.type === 'call' && <StartCallModal open onClose={() => setModal(null)} preset={{ project: id, building: current.building, floor: current.floor, scope: 'location' }} />}
      {modal?.type === 'round' && <RoundModal open onClose={() => setModal(null)} projectId={id} onStarted={() => reload({ silent: true })} />}
      {modal?.type === 'project' && <ProjectFormModal project={data.project} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload({ silent: true }); }} />}
      {modal?.type === 'bulk' && <BulkActivityModal project={id} buildings={data.project.buildings || []} defaultBuilding={current.building} defaultFloor={current.floor} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload({ silent: true }); }} />}
      {modal?.type === 'work' && <ActivityModal item={modal.item} locations={locations} ctx={{ project: id, building: modal.item.building ?? current.building, floor: modal.item.floor ?? current.floor }} milestones={data.milestones.filter((m) => !modal.item._id || (m.building === modal.item.building && m.floor === modal.item.floor))} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload({ silent: true }); }} />}
      {modal?.type === 'reply' && <OfficeReplyModal item={modal.item} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload({ silent: true }); }} />}
      {modal?.type === 'milestone' && <MilestoneModal ctx={{ project: id, ...current }} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload({ silent: true }); }} />}
      <ConfirmDialog open={!!confirm} title={confirm?.title} message={confirm?.message} danger confirmLabel="Delete" busy={busy} onClose={() => setConfirm(null)} onConfirm={() => run(confirm.action, confirm.done)} />
    </>
  );
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmtDay = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** Daily automatic AI round, working days and how much the AI checks beyond progress. */
function AutomationCard({ project, onSaved }) {
  const toast = useToast();
  const st = project.settings || {};
  const [f, setF] = useState({
    enabled: !!st.autoRound?.enabled, time: st.autoRound?.time || '18:00', channel: st.autoRound?.channel || 'chat',
    workingDays: st.workingDays?.length ? st.workingDays : [1, 2, 3, 4, 5, 6], checks: st.checks || 'combined',
  });
  const pa = st.productivityAsk || {};
  const [prod, setProd] = useState({
    enabled: pa.enabled !== false, eveningAt: pa.eveningAt || '18:00', nightFrom: pa.nightFrom || '20:00', morningAt: pa.morningAt || '09:00', channel: pa.channel || 'chat',
  });
  const setP = (k) => (e) => { const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value; setProd((x) => ({ ...x, [k]: v })); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const status = useAsync(() => api.get(`/rounds/schedule/${project._id}`), [project._id]);
  useRealtime('round:auto', (p) => { if (String(p.project?._id) === String(project._id)) { status.reload({ silent: true }); onSaved(); } });
  const toggleDay = (d) => setF((x) => ({ ...x, workingDays: x.workingDays.includes(d) ? x.workingDays.filter((y) => y !== d) : [...x.workingDays, d].sort() }));
  const save = async () => {
    setBusy(true); setError(null);
    try {
      const saved = await api.patch(`/rounds/settings/${project._id}`, { autoRound: { enabled: f.enabled, time: f.time, channel: f.channel }, workingDays: f.workingDays, checks: f.checks, productivityAsk: prod });
      const n = saved.schedule;
      toast(n ? `Saved. Next automatic round: ${n.dueNow ? 'within a minute' : `${n.today ? 'today' : fmtDay(n.date)} at ${n.time}`}` : 'Automation settings saved');
      status.reload({ silent: true });
      onSaved();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <Card title="AI automation" actions={<button className="btn btn-primary btn-sm" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>}>
      <ErrorBanner error={error} />
      {status.data && (
        <div className="auto-status">
          <div>
            <span className="muted small">Next automatic round</span>
            <strong>{!status.data.schedulerOn ? 'Scheduler is turned off on the server (SCHEDULER_ENABLED=false)' : status.data.next ? (status.data.next.dueNow ? 'Starting within a minute' : `${status.data.next.today ? 'Today' : fmtDay(status.data.next.date)} at ${status.data.next.time}`) : 'Off — tick the box below and save'}</strong>
          </div>
          <div>
            <span className="muted small">Last automatic round</span>
            {status.data.last ? (
              <>
                <strong>{fmtDay(status.data.last.date)} at {status.data.last.time}</strong>
                <span className={`small ${status.data.last.started ? 'success-text' : 'warning-text'}`}>{status.data.last.started ? '' : 'No conversation started: '}{status.data.last.message}</span>
              </>
            ) : <strong>Not run yet</strong>}
          </div>
        </div>
      )}
      <p className="muted small auto-note">The server starts the round at this time on working days, for activities that have a responsible engineer and no update yet today. It must be running at that time (if it was asleep, the round starts when it wakes up the same day).</p>
      <div className="form-grid">
        <label className="check-row field-full"><input type="checkbox" checked={f.enabled} onChange={(e) => { const v = e.target.checked; setF((x) => ({ ...x, enabled: v })); }} /> Run the AI update round automatically every working day</label>
        <Field label={`Time (${status.data?.next?.timezone || 'Asia/Kolkata'})`}><input type="time" value={f.time} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, time: v })); }} disabled={!f.enabled} /></Field>
        <Field label="Channel">
          <select value={f.channel} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, channel: v })); }} disabled={!f.enabled}>
            <option value="chat">Site app</option><option value="whatsapp">WhatsApp</option><option value="voice">Phone call (Twilio)</option>
          </select>
        </Field>
        <div className="field field-full">
          <span className="field-label">Working days</span>
          <div className="day-picks">{DAYS.map((d, i) => <button type="button" key={d} className={`day-pick ${f.workingDays.includes(i) ? 'on' : ''}`} aria-pressed={f.workingDays.includes(i)} onClick={() => toggleDay(i)}>{d}</button>)}</div>
        </div>
        <Field label="Site checks after progress" full hint="Combined asks one question about material, manpower, equipment, quality and safety; detailed asks each separately.">
          <select value={f.checks} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, checks: v })); }}>
            <option value="combined">Combined (one question)</option><option value="detailed">Detailed (one question per topic)</option><option value="none">None</option>
          </select>
        </Field>
      </div>
      <div className="auto-sub">
        <h4>Productivity at the end of each shift</h4>
        <p className="muted small">The AI asks each engineer what their crew got done, activity by activity and floor by floor: <strong>day-shift engineers in the evening, night-shift engineers the next morning</strong> — every working day, with or without a labour report (set the shift on the Engineers page). Engineers without a set shift are asked after their labour report: before the night-shift time it counts as the day shift, after it as the night shift. Two engineers on the same work in two shifts are both asked, and the dashboard adds day and night up.</p>
        <div className="form-grid">
          <label className="check-row field-full"><input type="checkbox" checked={prod.enabled} onChange={setP('enabled')} /> Ask each engineer their productivity at the end of their shift</label>
          <Field label="Day shift: ask at"><input type="time" value={prod.eveningAt} onChange={setP('eveningAt')} disabled={!prod.enabled} /></Field>
          <Field label="Shift not set: labour from this time = night"><input type="time" value={prod.nightFrom} onChange={setP('nightFrom')} disabled={!prod.enabled} /></Field>
          <Field label="Night shift: ask next morning at"><input type="time" value={prod.morningAt} onChange={setP('morningAt')} disabled={!prod.enabled} /></Field>
          <Field label="Channel">
            <select value={prod.channel} onChange={setP('channel')} disabled={!prod.enabled}>
              <option value="chat">Site app</option><option value="whatsapp">WhatsApp</option><option value="voice">Phone call (Twilio)</option>
            </select>
          </Field>
        </div>
      </div>
    </Card>
  );
}

function MilestoneModal({ ctx, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ name: '', plannedDate: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async (e) => {
    e?.preventDefault();
    setBusy(true); setError(null);
    try {
      await api.post('/milestones', { ...f, project: ctx.project, building: ctx.building, floor: ctx.floor });
      toast('Milestone added');
      onSaved();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  return (
    <Modal open title={`Add milestone · ${ctx.building}, ${ctx.floor}`} onClose={onClose} width={460}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy || !f.name || !f.plannedDate}>{busy ? 'Saving…' : 'Add milestone'}</button></>}>
      <ErrorBanner error={error} />
      <form className="form-grid" onSubmit={save}>
        <Field label="Milestone" full><input required value={f.name} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, name: v })); }} placeholder="e.g. Slab casting" /></Field>
        <Field label="Planned date" full><input required type="date" value={f.plannedDate} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, plannedDate: v })); }} /></Field>
      </form>
    </Modal>
  );
}

/** The project office answers an issue the chatbot escalated: the reason / plan goes to the engineer at once. */
function OfficeReplyModal({ item, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ text: '', dueDate: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async (e) => {
    e?.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await api.post(`/openitems/${item._id}/office-reply`, { text: f.text, ...(f.dueDate ? { dueDate: f.dueDate } : {}) });
      toast(r.sentTo ? `Sent to ${r.sentTo}` : 'Reply saved (no engineer linked to this item)');
      onSaved();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  return (
    <Modal open title="Reply to the engineer" onClose={onClose} width={520}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy || !f.text.trim()}>{busy ? 'Sending…' : 'Send to engineer'}</button></>}>
      <ErrorBanner error={error} />
      <p className="muted small">Not resolved by its date: “{item.description}”. Tell the engineer why, or what the office is doing about it. The chatbot will not ask the engineer for a new date.</p>
      <form className="form-grid" onSubmit={save}>
        <Field label="Reason / plan" full><textarea rows={4} required value={f.text} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, text: v })); }} placeholder="e.g. The client will hand over the area after the boundary survey; the vendor is sending the shuttering on Friday." /></Field>
        <Field label="New expected date (optional)" hint="With a date, the chatbot checks on it again on its schedule; without one it stays with the office." full><input type="date" value={f.dueDate} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, dueDate: v })); }} /></Field>
      </form>
    </Modal>
  );
}
