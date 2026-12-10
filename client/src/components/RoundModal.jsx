import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FiMonitor, FiPhone, FiCpu, FiAlertTriangle } from 'react-icons/fi';
import { FaWhatsapp } from 'react-icons/fa';
import { api } from '../lib/api.js';
import { Avatar, ErrorBanner, Field, Modal, Spinner, useToast } from './ui.jsx';

const fmtN = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 }));

function actSummary(a) {
  if (a.measure === 'quantity') return `${fmtN(a.completedQuantity)} of ${fmtN(a.quantity)} ${a.unit || ''}${a.dailyTarget ? ` · ${fmtN(a.dailyTarget)}/day` : ''}`;
  return `${fmtN(a.progress)}% complete`;
}

/**
 * AI update round: shows which activities need today's update, grouped by responsible engineer,
 * and starts one AI conversation per engineer on the chosen channel.
 */
export default function RoundModal({ open, onClose, projectId: initialProject, onStarted }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(initialProject || '');
  const [plan, setPlan] = useState(null);
  const [health, setHealth] = useState({});
  const [channel, setChannel] = useState('chat');
  const [selected, setSelected] = useState([]);
  const [reports, setReports] = useState([]); // daily site reports: "<buildingId>|<engineerId>"
  const [loading, setLoading] = useState(false);
  const [engineers, setEngineers] = useState([]);
  const [assignTo, setAssignTo] = useState('');
  const [assigning, setAssigning] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    Promise.all([api.get('/projects'), fetch('/api/health').then((r) => r.json()).catch(() => ({})), api.get('/engineers?status=active').catch(() => [])])
      .then(([p, h, e]) => { setProjects(p); setHealth(h); setEngineers(e); setAssignTo((cur) => cur || e[0]?._id || ''); setProject((cur) => cur || initialProject || p[0]?._id || ''); })
      .catch(setError);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || !project) return;
    setLoading(true);
    setPlan(null);
    api.get(`/rounds/plan?project=${project}`)
      .then((p) => {
        setPlan(p);
        setSelected(p.groups.filter((g) => !g.activeConversation).map((g) => g.engineer._id));
        setReports((p.buildings || []).filter((b) => b.engineer && !b.reportedToday && !b.activeConversation).map((b) => `${b._id}|${b.engineer._id}`));
      })
      .catch(setError)
      .finally(() => setLoading(false));
  }, [open, project, refresh]);

  // Activities without a responsible engineer can be assigned right here
  const assign = async (activityIds) => {
    if (!assignTo) return;
    setAssigning(true);
    setError(null);
    try {
      await Promise.all(activityIds.map((id) => api.patch(`/activities/${id}`, { responsibleEngineer: assignTo })));
      toast(`Assigned to ${engineers.find((e) => e._id === assignTo)?.name}`);
      setRefresh((n) => n + 1);
    } catch (e) { setError(e); } finally { setAssigning(false); }
  };

  const toggle = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const reachable = (g) => g.reachable?.[channel] !== false;

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/rounds', { project, channel, engineers: selected, reports });
      const parts = [`${r.started.length} conversation${r.started.length === 1 ? '' : 's'} started`];
      if (r.skipped.length) parts.push(`${r.skipped.length} skipped`);
      if (r.failed.length) parts.push(`${r.failed.length} failed: ${r.failed.map((f) => `${f.engineer}: ${f.error}`).join('; ')}`);
      toast(parts.join(' · '), { type: r.failed.length ? 'error' : 'success', duration: r.failed.length ? 10000 : 5000 });
      onStarted?.(r);
      onClose();
      if (r.started.length === 1) navigate(`/calls/${r.started[0].conversationId}`);
      else navigate('/calls?status=active');
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const channels = [
    { value: 'chat', icon: FiMonitor, title: 'Site app', text: 'Engineer answers on screen (text or voice)', enabled: true },
    { value: 'whatsapp', icon: FaWhatsapp, title: 'WhatsApp', text: health.whatsapp ? 'Questions go to the engineer\'s WhatsApp' : 'Configure WhatsApp in Settings', enabled: !!health.whatsapp },
    { value: 'voice', icon: FiPhone, title: 'Phone call', text: health.voice ? 'Real call via Twilio, spoken questions' : 'Configure Twilio voice in Settings', enabled: !!health.voice },
  ];
  const reportKey = (b) => `${b._id}|${b.engineer?._id}`;
  const reportOk = (b) => b.engineer && !b.reportedToday && !b.activeConversation && b.reachable?.[channel] !== false;
  const startable = plan ? [...plan.groups.filter((g) => selected.includes(g.engineer._id) && !g.activeConversation && reachable(g)), ...(plan.buildings || []).filter((b) => reports.includes(reportKey(b)) && reportOk(b))] : [];

  return (
    <Modal open={open} onClose={onClose} width={680} title="Run AI update round"
      footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={start} disabled={busy || !startable.length}><FiCpu /> {busy ? 'Starting…' : `Start ${startable.length || ''} conversation${startable.length === 1 ? '' : 's'}`}</button>
      </>}>
      <p className="muted modal-intro">Site checks every activity that has not been updated today, groups them by the responsible engineer and asks about them using the stored targets and previous progress.</p>
      <ErrorBanner error={error} />
      <div className="form-grid">
        <Field label="Project" full>
          <select value={project} onChange={(e) => setProject(e.target.value)}>{projects.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</select>
        </Field>
        <div className="field field-full">
          <span className="field-label">How should the AI reach the engineers?</span>
          <div className="channel-options three">
            {channels.map((c) => (
              <label key={c.value} className={`channel-option ${channel === c.value ? 'checked' : ''} ${c.enabled ? '' : 'disabled'}`}>
                <input type="radio" name="round-channel" disabled={!c.enabled} checked={channel === c.value} onChange={() => setChannel(c.value)} />
                <c.icon className={c.value === 'whatsapp' ? 'wa-green' : ''} /><span><strong>{c.title}</strong><small>{c.text}</small></span>
              </label>
            ))}
          </div>
        </div>
      </div>

      {loading && <Spinner label="Checking activities…" />}
      {plan && (
        <div className="round-plan">
          {!plan.workingDay && <div className="notice warning"><FiAlertTriangle /> Today is not a working day for this project. You can still run the round.</div>}
          {(plan.buildings || []).length > 0 && (
            <div className="round-reports">
              <div className="round-subhead">Daily site reports</div>
              {plan.buildings.map((b) => {
                const k = reportKey(b);
                const ok = reportOk(b);
                return (
                  <label key={k} className={`round-group compact ${ok ? '' : 'disabled'}`}>
                    <input type="checkbox" checked={ok && reports.includes(k)} disabled={!ok} onChange={() => setReports((r) => (r.includes(k) ? r.filter((x) => x !== k) : [...r, k]))} />
                    <Avatar name={b.engineer?.name || '?'} size={30} />
                    <div className="round-main">
                      <div className="round-title">{b.name}{b.floorsLabel ? <span className="muted"> · {b.floorsLabel}</span> : <span className="muted"> · whole building</span>}</div>
                      <div className="small muted">{b.engineer ? b.engineer.name : 'No engineer assigned'}{b.reportedToday ? ' · today\'s report saved' : b.activeConversation ? ' · in progress' : ''}{b.engineer && b.reachable?.[channel] === false ? ` · no valid phone number for ${channel === 'voice' ? 'a phone call' : 'WhatsApp'}` : ''}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
          {plan.groups.length === 0 && !plan.unassigned.length && <div className="notice">No activity needs an update right now{plan.upToDate.length ? ` (${plan.upToDate.length} already updated today)` : ''}{plan.notStarted.length ? `; ${plan.notStarted.length} not started yet` : ''}.</div>}
          {plan.groups.map((g) => {
            const id = g.engineer._id;
            const disabled = !!g.activeConversation || !reachable(g);
            return (
              <label key={id} className={`round-group ${disabled ? 'disabled' : ''}`}>
                <input type="checkbox" checked={selected.includes(id) && !disabled} disabled={disabled} onChange={() => toggle(id)} />
                <Avatar name={g.engineer.name} size={34} />
                <div className="round-main">
                  <div className="round-title">{g.engineer.name}{g.engineer.phone && <span className="muted small"> · {g.engineer.phone}</span>}</div>
                  {g.activeConversation && <div className="small warning-text">A conversation is already in progress</div>}
                  {!g.activeConversation && !reachable(g) && <div className="small danger-text">No valid phone number for {channel === 'voice' ? 'a phone call' : 'WhatsApp'}</div>}
                  <ul className="round-acts">
                    {g.activities.map((a) => (
                      <li key={a._id}>
                        <strong>{a.activity}</strong> <span className="muted">{actSummary(a)}</span>
                        {a.behind && <span className="pill danger">behind plan</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              </label>
            );
          })}
          {plan.unassigned.length > 0 && (
            <div className="assign-box">
              <div className="assign-head"><FiAlertTriangle /> <span><strong>{plan.unassigned.length} activit{plan.unassigned.length === 1 ? 'y has' : 'ies have'} no responsible engineer:</strong> {plan.unassigned.map((a) => a.activity).join(', ')}. The AI needs to know whom to ask.</span></div>
              {engineers.length ? (
                <div className="assign-row">
                  <span>Assign to</span>
                  <select value={assignTo} onChange={(e) => setAssignTo(e.target.value)} aria-label="Engineer">
                    {engineers.map((e) => <option key={e._id} value={e._id}>{e.name}{e.phone ? ` · ${e.phone}` : ''}</option>)}
                  </select>
                  <button className="btn btn-primary btn-sm" disabled={assigning || !assignTo} onClick={() => assign(plan.unassigned.map((a) => a._id))}>{assigning ? 'Assigning…' : `Assign ${plan.unassigned.length === 1 ? 'it' : `all ${plan.unassigned.length}`}`}</button>
                </div>
              ) : (
                <div className="assign-row"><span>There are no engineers yet.</span><Link to="/engineers" className="btn btn-primary btn-sm" onClick={onClose}>Add an engineer</Link></div>
              )}
            </div>
          )}
          {plan.notStarted.length > 0 && <p className="muted small">Not asked yet because the planned start is in the future: {plan.notStarted.map((a) => a.activity).join(', ')}. Change the planned start to today or earlier to include them.</p>}
          {plan.resting?.length > 0 && <p className="muted small">Not asked today — a completion date was given and the next check-in is later: {plan.resting.map((a) => `${a.activity}${a.promisedDate ? ` (by ${new Date(a.promisedDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})` : ''}`).join(', ')}.</p>}
          {plan.upToDate.length > 0 && plan.groups.length > 0 && <p className="muted small">Already updated today: {plan.upToDate.map((a) => a.activity).join(', ')}</p>}
        </div>
      )}
    </Modal>
  );
}
