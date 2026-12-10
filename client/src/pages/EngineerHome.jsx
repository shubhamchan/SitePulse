import { Fragment, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FiPhoneCall, FiMessageSquare, FiPlus, FiArrowRight, FiCheckSquare, FiClipboard } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { fmtShort, greeting, isOverdue, relTime, cap } from '../lib/format.js';
import { Badge, Card, EmptyState, ErrorBanner, PageHeader, Spinner, useToast } from '../components/ui.jsx';
import { PlanBar } from '../components/charts.jsx';
import { num, actualText, plannedPercent, scheduleBadge } from '../lib/progress.js';
import StartCallModal from '../components/StartCallModal.jsx';
import PmCard from '../components/PmCard.jsx';
import LabourCard from '../components/LabourCard.jsx';
import HoverText from '../components/HoverText.jsx';

export default function EngineerHome() {
  const { user } = useAuth();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.get('/me/home'), []);
  const mine = useAsync(() => api.get('/activities?mine=true'), []);
  const [startOpen, setStartOpen] = useState(false);
  const navigate = useNavigate();
  const myBuildings = useAsync(() => api.get('/buildings'), []);
  const pmBuildings = useAsync(() => api.get('/pm/mine'), []);
  const reportBuildings = myBuildings.data || [];
  const building = reportBuildings[0] || null;
  const [starting, setStarting] = useState(false);
  const todayKey = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const startReport = async (b = building) => {
    setStarting(true);
    try {
      const r = await api.post('/conversations', { scope: 'building', ...(b?._id ? { buildingId: b._id, project: b.project?._id || b.project } : {}) });
      navigate(`/calls/${r.conversationId}`);
    } catch (e) {
      if (e.data?.conversationId) navigate(`/calls/${e.data.conversationId}`);
      else toast(e.message, { type: 'error' });
    } finally { setStarting(false); }
  };
  useRealtime('call:update', () => myBuildings.reload({ silent: true }));
  useRealtime('call:new', () => reload({ silent: true }));
  useRealtime('call:update', () => mine.reload({ silent: true }));
  useRealtime('chat:message', () => reload({ silent: true }));


  return (
    <>
      <PageHeader title={`${greeting()}, ${user.name.split(' ')[0]}`} subtitle="Your activities, AI progress updates, pending items and messages."
        actions={building
          ? <><button className="btn btn-primary" onClick={() => startReport(building)} disabled={starting}><FiClipboard /> {starting ? 'Starting…' : "Start today's site report"}</button>{(mine.data || []).length > 0 && <button className="btn btn-secondary" onClick={() => setStartOpen(true)}><FiPlus /> Activity update</button>}</>
          : <button className="btn btn-primary" onClick={() => setStartOpen(true)}><FiPlus /> Start my site update</button>} />
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? <Spinner /> : data && (
        <>
          {data.activeCalls.map((c) => (
            <div key={c._id} className="callout">
              <div className="callout-icon"><FiPhoneCall /></div>
              <div className="callout-main">
                <div className="callout-title">The AI is waiting for your progress update</div>
                <div className="muted">{c.project?.name} · {c.scope === 'engineer' ? (c.next?.scope === 'building' ? "your work first, then today's site report" : 'your assigned activities') : c.scope === 'building' ? `daily site report${c.building ? ` for ${c.building}` : ''}` : `${c.building} · ${c.floor}`} · started {relTime(c.createdAt)}</div>
              </div>
              <Link to={`/calls/${c._id}`} className="btn btn-primary">Answer now <FiArrowRight /></Link>
            </div>
          ))}

          {reportBuildings.map((b) => (
            <Fragment key={b._id}>
            <Card title={`Daily site report · ${b.name}`}>
              <div className="report-card">
                <div>
                  {b.reportFloors?.length > 0 && <p className="report-floors"><strong>Your floors:</strong> {b.reportFloors.join(', ')}</p>}
                  {b.lastReport === todayKey
                    ? <><Badge value="completed" label="Today's report saved" /> <span className="muted">You can start it again to update today's figures.</span></>
                    : <><Badge value="pending" label="Not reported yet today" /> <span className="muted">Last report: {b.lastReport ? fmtShort(b.lastReport) : 'none yet'}.</span></>}
                  <p className="muted small">First the work going on on your floors, then manpower, P&amp;M, safety, procurement and hindrances — one question at a time{b.reportFloors?.length ? ' (for your floors; the admin sees the building added up)' : ''}. Every number is read back before it is saved. Say "not sure" for anything you don't know, or "all work complete" when it is.</p>
                </div>
                <button className="btn btn-primary" onClick={() => startReport(b)} disabled={starting}><FiClipboard /> {b.lastReport === todayKey ? 'Update today\'s report' : "Start today's site report"}</button>
              </div>
            </Card>
            </Fragment>
          ))}
          {/* every building the engineer works in (report or activities): today's plant & machinery (the building's
              one shared list) and, just below it, the labour of their own crew (only they see it; the admin sees the total) */}
          {(pmBuildings.data || []).map((b) => (
            <Fragment key={`site-${b._id}`}>
              <PmCard building={b} />
              <LabourCard building={b} />
            </Fragment>
          ))}
          {(mine.data || []).length > 0 || !building ? (
          <Card title="My activities" padded={false}>
            {(mine.data || []).length === 0 ? <EmptyState title="No activities assigned to you" text="The project office assigns activities with targets; the AI then asks you for their daily progress." /> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Activity</th><th style={{ width: '24%' }}>Progress</th><th>Done</th><th>Today's target</th><th>Status</th></tr></thead>
                  <tbody>
                    {mine.data.map((a) => (
                      <tr key={a._id}>
                        <td><Link to={`/activities/${a._id}`} className="strong-link">{a.activity}</Link><div className="cell-sub">{[a.projectName, a.building, a.floor].filter(Boolean).join(' · ')}</div></td>
                        <td><PlanBar percent={a.progress} plannedPercent={plannedPercent(a)} behind={a.schedule?.behind} /></td>
                        <td className="nowrap">{actualText(a)}</td>
                        <td className="nowrap">{a.todayTarget != null ? `${num(a.todayTarget)} ${a.unit || ''}` : '—'}</td>
                        <td><Badge value={scheduleBadge(a)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          ) : null}

          <div className="grid-2">
            <Card title="My open items" padded={false}>
              {data.openItems.length === 0 ? <EmptyState icon={FiCheckSquare} title="Nothing pending" text="Items you commit to in site calls show up here." /> : (
                <ul className="list">
                  {data.openItems.map((o) => (
                    <li key={o._id} className="list-row">
                      <span className={`cat-dot cat-${o.category}`} />
                      <div className="list-main">
                        <div className="list-title"><HoverText text={o.description} /></div>
                        <div className="list-sub">{[cap(o.category), o.place?.building || o.building, o.place?.floor || o.floor].filter(Boolean).join(' · ')}{o.engineer?.name && String(o.engineer._id) !== String(user?._id) ? ` · reported by ${o.engineer.name}` : ''}</div>
                      </div>
                      <span className={isOverdue(o.dueDate) ? 'danger-text nowrap' : 'muted nowrap'}>{fmtShort(o.dueDate)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="Messages" actions={<Link to="/messages" className="link">Open chat</Link>}>
              {data.lastMessage ? (
                <Link to="/messages" className="message-preview">
                  <FiMessageSquare />
                  <div>
                    <div className="list-title">{data.lastMessage.senderRole === 'engineer' ? 'You' : data.lastMessage.sender?.name || 'Project office'}</div>
                    <div className="list-sub clamp-2">{data.lastMessage.text}</div>
                  </div>
                  {data.unread > 0 && <span className="nav-badge">{data.unread}</span>}
                </Link>
              ) : <EmptyState icon={FiMessageSquare} title="No messages yet" action={<Link to="/messages" className="btn btn-secondary btn-sm">Message the project office</Link>} />}
            </Card>
          </div>

          <Card title="My recent calls" padded={false}>
            {data.recentCalls.length === 0 ? <EmptyState icon={FiPhoneCall} title="No completed calls yet" /> : (
              <ul className="list">
                {data.recentCalls.map((c) => (
                  <li key={c._id} className="list-row">
                    <div className="list-main">
                      <Link to={`/calls/${c._id}`} className="list-title">{c.scope === 'engineer' ? 'My site update' : c.scope === 'building' ? `Daily site report${c.building ? ` · ${c.building}` : ''}` : `${c.building} · ${c.floor}`}</Link>
                      <div className="list-sub">{c.project?.name} · {relTime(c.createdAt)}</div>
                    </div>
                    <Badge value={c.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
      <StartCallModal open={startOpen} onClose={() => setStartOpen(false)} />
    </>
  );
}
