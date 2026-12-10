import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiPhoneCall, FiAlertCircle, FiCheckSquare, FiPlus, FiDownload, FiClock, FiActivity, FiTrendingDown, FiCpu, FiFileText, FiCalendar } from 'react-icons/fi';
import { FaWhatsapp } from 'react-icons/fa';
import { api, downloadReportFile } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { fmtShort, fmtDT, greeting, isOverdue, cap, relTime } from '../lib/format.js';
import ActivitiesAbout from '../components/ActivitiesAbout.jsx';
import { num, actualText, varianceText, plannedPercent, scheduleBadge, CATEGORY_LABEL } from '../lib/progress.js';
import { Badge, Card, EmptyState, ErrorBanner, PageHeader, Segmented, Spinner, StatCard, useToast } from '../components/ui.jsx';
import { PlanBar } from '../components/charts.jsx';
import StartCallModal from '../components/StartCallModal.jsx';
import RoundModal from '../components/RoundModal.jsx';
import HoverText from '../components/HoverText.jsx';

const PROJECT_KEY = 'site.dashboardProject';
// a report's activities with their floors; an older report kept only the names (one per floor: shown once each)
const reportActs = (r) => {
  const a = (r.activities || []).filter((x) => x && x.activity);
  return a.length ? a : [...new Set(r.activityNames || [])].map((activity) => ({ activity }));
};
const readPref = () => { try { return localStorage.getItem(PROJECT_KEY) || ''; } catch { return ''; } };

export default function Dashboard() {
  const { user } = useAuth();
  const toast = useToast();
  const [project, setProject] = useState(readPref);
  const projects = useAsync(() => api.get('/projects'), []);
  const { data, error, loading, reload } = useAsync(() => api.get(`/analytics/overview${project ? `?project=${project}` : ''}`), [project]);
  const legacy = useAsync(() => api.get('/dashboard'), []);
  const plans = useAsync(() => api.get('/monthly-plan/missing'), []); // buildings without this month's plan
  const [startOpen, setStartOpen] = useState(false);
  const [roundOpen, setRoundOpen] = useState(false);
  const [view, setView] = useState('all');
  const [group, setGroup] = useState('building'); // one row per building and activity (all floors together) or each floor
  const [showAll, setShowAll] = useState(false); // the activity list shows the first rows (the most behind first) until "Show all"
  const LIMIT = 8;
  const refresh = () => { reload({ silent: true }); legacy.reload({ silent: true }); };
  useRealtime('call:update', refresh);
  useRealtime('call:new', refresh);
  useRealtime('report:ready', refresh);
  useEffect(() => { try { localStorage.setItem(PROJECT_KEY, project); } catch { /* ignore */ } }, [project]);

  // each building with all its floors together: one row per activity
  const buildingRows = useMemo(() => {
    const rows = (data?.byBuilding || []).flatMap((b) => b.types.map((t) => ({ ...t, project: b.project, projectName: b.projectName, building: b.building })));
    const byBehind = (a, z) => (z.behindFloors || 0) - (a.behindFloors || 0) || (a.variancePts ?? 0) - (z.variancePts ?? 0);
    if (view === 'behind') return rows.filter((t) => t.behindFloors > 0).sort(byBehind);
    if (view === 'pending') return rows.filter((t) => t.pendingFloors > 0).sort(byBehind);
    return rows.sort(byBehind);
  }, [data, view]);
  const activities = useMemo(() => {
    const list = data?.activities || [];
    const byBehind = (a, z) => Number(Boolean(z.schedule?.behind)) - Number(Boolean(a.schedule?.behind)) || (a.schedule?.variance ?? 0) - (z.schedule?.variance ?? 0);
    if (view === 'behind') return list.filter((a) => a.schedule?.behind && a.status !== 'completed').sort(byBehind);
    if (view === 'pending') return list.filter((a) => a.status !== 'completed' && !a.updatedToday).sort(byBehind);
    return [...list].sort(byBehind);
  }, [data, view]);
  const shownRows = showAll ? buildingRows : buildingRows.slice(0, LIMIT);
  const shownActs = showAll ? activities : activities.slice(0, LIMIT);
  const total = group === 'building' ? buildingRows.length : activities.length;
  const maxReason = Math.max(1, ...(data?.reasons || []).map((r) => r.count));
  const issues = (legacy.data?.openItems || []).filter((o) => !project || String(o.project?._id || o.project) === project);
  const download = (r) => downloadReportFile(r._id, r.fileName).then((n) => toast(`Downloaded ${n}`)).catch((e) => toast(e.message, { type: 'error' }));
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  const s = data?.stats;

  return (
    <>
      <PageHeader eyebrow={today} title={`${greeting()}, ${user.name.split(' ')[0]}`} subtitle="Planned vs actual progress, delays and today's AI site updates."
        actions={<>
          <select className="select-compact" value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {(projects.data || []).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
          </select>
          <button className="btn btn-secondary" onClick={() => setStartOpen(true)}><FiPlus /> Conversation</button>
          <button className="btn btn-primary" onClick={() => setRoundOpen(true)} disabled={!projects.data?.length}><FiCpu /> Run AI update round</button>
        </>} />
      <ErrorBanner error={error} onRetry={reload} />
      {plans.data?.length > 0 && (
        <div className="team-merge">
          <FiCalendar />
          <div><strong>Monthly plan for {new Date().toLocaleDateString('en-GB', { month: 'long' })} not entered</strong> for {plans.data.map((b) => b.name).join(', ')}. Enter it so the graphs compare the work done with the plan.</div>
          <Link className="btn btn-primary btn-sm" to={`/dashboards/monthly-plan?building=${plans.data[0].id}`}>Enter plan</Link>
        </div>
      )}
      {loading && !data ? <Spinner label="Loading dashboard…" /> : data && (
        <>
          <div className="stat-grid">
            <StatCard icon={FiActivity} tone="accent" value={s.activities} label="Activities tracked" hint={`${s.updatedToday} updated today`} />
            <StatCard icon={FiTrendingDown} tone={s.delayed ? 'danger' : 'success'} value={s.delayed} label="Delayed activities" hint={s.delayed ? 'Behind plan or below target' : 'All on plan'} />
            <StatCard icon={FiPhoneCall} tone={s.pendingUpdates ? 'warning' : 'success'} value={s.pendingUpdates} label="Updates pending" hint={`${s.activeConversations} conversation${s.activeConversations === 1 ? '' : 's'} ongoing · ${s.completedToday} completed today`} />
            <StatCard icon={FiCheckSquare} tone={s.overdueActions ? 'danger' : 'warning'} value={s.openActions} label="Open action items" hint={s.overdueActions ? `${s.overdueActions} overdue` : 'None overdue'} />
          </div>

          <Card title="Delayed activities" padded={false} actions={<span className="muted small">Reasons come from the engineers' answers</span>}>
            {data.delayed.length === 0 ? <EmptyState icon={FiTrendingDown} title="No delayed activities" text="Activities behind plan or below today's target appear here with the reason given by the engineer." /> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Activity</th><th>Actual</th><th>Vs plan</th><th>Today</th><th>Reason</th><th>Recovery</th><th>Engineer</th></tr></thead>
                  <tbody>
                    {data.delayed.map((a) => (
                      <tr key={a._id}>
                        <td><Link to={`/activities/${a._id}`} className="strong-link">{a.activity}</Link><div className="cell-sub">{[a.projectName, a.location].filter(Boolean).join(' · ')}</div></td>
                        <td className="nowrap">{actualText(a)}</td>
                        <td className={`nowrap ${a.schedule?.behind ? 'danger-text' : ''}`}>{varianceText(a)}</td>
                        <td className="nowrap">{a.lastUpdate?.todayQuantity != null ? <>{num(a.lastUpdate.todayQuantity)} / {num(a.lastUpdate.plannedTarget)}{a.lastUpdate.shortfall > 0 && <div className="cell-sub danger-text">short by {num(a.lastUpdate.shortfall)}</div>}</> : <span className="muted">—</span>}</td>
                        <td>{a.lastUpdate?.delayReason ? <>{a.lastUpdate.delayReason}{a.lastUpdate.delayCategory && <div className="cell-sub">{CATEGORY_LABEL[a.lastUpdate.delayCategory] || cap(a.lastUpdate.delayCategory)}</div>}</> : <span className="muted">Not reported yet</span>}</td>
                        <td className="nowrap">{a.lastUpdate?.expectedRecoveryDate ? fmtShort(a.lastUpdate.expectedRecoveryDate) : a.lastUpdate?.tomorrowTarget != null ? <span className="muted">Tomorrow {num(a.lastUpdate.tomorrowTarget)}</span> : '—'}</td>
                        <td>{a.engineer?.name || <span className="danger-text">Not assigned</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div className="grid-2">
            <Card title="Delay reasons · last 30 days">
              {data.reasons.length === 0 ? <EmptyState title="No delay reasons recorded" /> : (
                <ul className="reason-bars">
                  {data.reasons.map((r) => (
                    <li key={r.category}>
                      <div className="reason-head"><span><span className={`cat-dot cat-${r.category}`} />{CATEGORY_LABEL[r.category] || cap(r.category)}</span><strong>{r.count}</strong></div>
                      <div className="reason-track"><div style={{ width: `${(r.count / maxReason) * 100}%` }} /></div>
                      {r.examples.length > 0 && <div className="cell-sub">{r.examples.join(' · ')}</div>}
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="Today's AI conversations" padded={false} actions={<Link to="/calls" className="link">All conversations</Link>}>
              {data.conversations.length === 0 ? (
                <EmptyState icon={FiPhoneCall} title="No conversations today" text="Run an AI update round to collect today's progress from the responsible engineers." action={<button className="btn btn-primary btn-sm" onClick={() => setRoundOpen(true)}>Run AI update round</button>} />
              ) : (
                <ul className="list">
                  {data.conversations.map((c) => (
                    <li key={c._id} className="list-row">
                      <div className="list-main">
                        <Link to={`/calls/${c._id}`} className="list-title">{c.engineer?.name || 'Former engineer'}</Link>
                        <div className="list-sub">
                          {c.channel === 'whatsapp' && <><FaWhatsapp className="inline-icon wa-green" /> </>}{c.channel === 'voice' && <><FiPhoneCall className="inline-icon" /> </>}
                          <ActivitiesAbout activities={c.activities} fallback={[c.building, c.floor].filter(Boolean).join(' · ') || '—'} /> · <FiClock className="inline-icon" /> {relTime(c.createdAt)}
                        </div>
                      </div>
                      <Badge value={c.status === 'active' ? (c.communicationStatus || 'active') : c.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card title="Activity progress · planned vs actual" padded={false}
            actions={<><Segmented value={group} onChange={setGroup} options={[{ value: 'building', label: 'By building (all floors)' }, { value: 'floor', label: 'Each floor' }]} /><Segmented value={view} onChange={setView} options={[
              { value: 'all', label: 'All', count: data.activities.length },
              { value: 'behind', label: 'Behind plan', count: data.activities.filter((a) => a.schedule?.behind && a.status !== 'completed').length },
              { value: 'pending', label: 'Not updated today', count: data.activities.filter((a) => a.status !== 'completed' && !a.updatedToday).length },
            ]} /></>}>
            {group === 'building' && data.activities.length > 0 ? (buildingRows.length === 0 ? <EmptyState icon={FiActivity} title="Nothing in this view" /> : (
              <div className="table-wrap">
                <table className="table compact">
                  <thead><tr><th>Activity · building</th><th style={{ width: '22%' }}>Progress, all floors <span className="muted small">(| = plan)</span></th><th>Done</th><th>Vs plan</th><th>Updated today</th><th>Floors behind</th></tr></thead>
                  <tbody>
                    {shownRows.map((t) => (
                      <tr key={`${t.project}|${t.building}|${t.key}`}>
                        <td className="col-main"><Link to={`/projects/${t.project}?building=${encodeURIComponent(t.building)}`} className="strong-link">{t.activity}</Link><div className="cell-sub">{[t.projectName, t.building, `${t.floors} floor${t.floors === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</div></td>
                        <td><PlanBar percent={t.actualPct || 0} plannedPercent={t.plannedPct} behind={t.behindFloors > 0} /></td>
                        <td className="nowrap">{t.measure === 'quantity' ? `${num(t.done)} / ${num(t.total)} ${t.unit || ''}` : `avg ${num(t.actualPct)}%`}</td>
                        <td className={`nowrap ${t.variancePts < -5 ? 'danger-text' : t.variancePts > 0 ? 'success-text' : ''}`}>{t.variancePts == null ? '—' : `${t.variancePts > 0 ? '+' : ''}${num(t.variancePts)} pts`}</td>
                        <td className="nowrap">{t.updatedFloors} of {t.floors}</td>
                        <td>{t.behindFloors ? <Badge label={`${t.behindFloors} of ${t.floors}`} tone="danger" /> : <Badge label="On plan" tone="success" />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )) : activities.length === 0 ? <EmptyState icon={FiActivity} title={data.activities.length ? 'Nothing in this view' : 'No activities yet'} text={data.activities.length ? undefined : 'Open a project and add its activities with targets and the responsible engineer.'} action={!data.activities.length && <Link to="/projects" className="btn btn-primary btn-sm">Go to projects</Link>} /> : (
              <div className="table-wrap">
                <table className="table compact">
                  <thead><tr><th>Activity</th><th style={{ width: '22%' }}>Progress <span className="muted small">(| = plan)</span></th><th>Actual</th><th>Vs plan</th><th>Today's target</th><th>Today</th><th>Status</th></tr></thead>
                  <tbody>
                    {shownActs.map((a) => (
                      <tr key={a._id}>
                        <td className="col-main"><Link to={`/activities/${a._id}`} className="strong-link">{a.activity}</Link><div className="cell-sub">{[a.projectName, a.location, a.engineer?.name].filter(Boolean).join(' · ')}</div></td>
                        <td><PlanBar percent={a.progress} plannedPercent={plannedPercent(a)} behind={a.schedule?.behind} /></td>
                        <td className="nowrap">{actualText(a)}</td>
                        <td className={`nowrap ${a.schedule?.behind ? 'danger-text' : a.schedule?.variance > 0 ? 'success-text' : ''}`}>{varianceText(a)}</td>
                        <td className="nowrap">{a.todayTarget != null ? `${num(a.todayTarget)} ${a.unit}` : '—'}</td>
                        <td className="nowrap">{a.updatedToday ? (a.lastUpdate?.todayQuantity != null ? <span className={a.lastUpdate.shortfall > 0 ? 'danger-text' : 'success-text'}>{num(a.lastUpdate.todayQuantity)} {a.unit}</span> : <span className="success-text">Updated</span>) : <span className="muted">Pending</span>}</td>
                        <td><Badge value={scheduleBadge(a)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {total > LIMIT && (
              <div className="card-foot">
                <button type="button" className="link" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${total} activities`}</button>
                <span className="muted small">{showAll ? '' : `showing the ${LIMIT} most behind`}</span>
              </div>
            )}
          </Card>

          <div className="grid-2">
            <Card title="Latest reports" padded={false} actions={<Link to="/reports" className="link">All reports</Link>}>
              {data.reports.length === 0 ? <EmptyState icon={FiFileText} title="No reports yet" text="A PowerPoint report is generated automatically when an AI conversation is completed." /> : (
                <ul className="list">
                  {data.reports.map((r) => (
                    <li key={r._id} className="list-row">
                      <span className="file-icon">PPT</span>
                      <div className="list-main">
                        <div className="list-title"><ActivitiesAbout activities={reportActs(r)} fallback="Site update" /></div>
                        <div className="list-sub">{r.engineer?.name} · {fmtDT(r.generatedAt)}{r.version > 1 ? ` · v${r.version}` : ''} · <Link to={`/calls/${r.conversation}`} className="link">Open chat</Link></div>
                      </div>
                      <button className="icon-btn" title="Download PowerPoint" aria-label="Download PowerPoint" onClick={() => download(r)}><FiDownload /></button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="Pending action items" padded={false} actions={<Link to="/actions" className="link">All action items</Link>}>
              {issues.length === 0 ? <EmptyState icon={FiAlertCircle} title="Nothing open" text="Actions agreed in AI conversations appear here until they are closed." /> : (
                <ul className="list">
                  {issues.slice(0, 8).map((o) => (
                    <li key={o._id} className="list-row">
                      <span className={`cat-dot cat-${o.category}`} />
                      <div className="list-main">
                        <div className="list-title"><HoverText text={o.description} /></div>
                        <div className="list-sub item-where">
                          <strong>{[o.place?.building, o.place?.floor].filter(Boolean).join(' · ') || 'No building'}</strong>
                          {' · '}reported by {o.engineer?.name || 'project office'}
                        </div>
                        <div className="list-sub">{o.responsible || 'Not assigned'} · <span className={isOverdue(o.dueDate) ? 'danger-text' : ''}>due {fmtShort(o.dueDate)}</span></div>
                      </div>
                      {o.escalate ? <Badge value="escalate" /> : isOverdue(o.dueDate) ? <Badge value="overdue" /> : <Badge value="open" />}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
          <p className="muted small">Updated {fmtDT(new Date())}</p>
        </>
      )}
      <StartCallModal open={startOpen} onClose={() => setStartOpen(false)} preset={project ? { project } : {}} />
      <RoundModal open={roundOpen} onClose={() => setRoundOpen(false)} projectId={project || undefined} onStarted={refresh} />
    </>
  );
}
