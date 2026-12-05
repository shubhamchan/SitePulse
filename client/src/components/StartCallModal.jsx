import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaWhatsapp } from 'react-icons/fa';
import { FiMonitor, FiPhone } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { ErrorBanner, Field, Modal, Segmented, useToast } from './ui.jsx';

/**
 * Start one AI conversation.
 *  scope "engineer": the activities the engineer is responsible for (targets, previous progress)
 *  scope "location": everything stored for one building / floor (original location-based call)
 */
export default function StartCallModal({ open, onClose, preset = {} }) {
  const { user, isAdmin } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [projects, setProjects] = useState([]);
  const [engineers, setEngineers] = useState([]);
  const [activities, setActivities] = useState([]);
  const [f, setF] = useState({ project: '', building: '', floor: '', engineer: '', channel: 'chat', scope: 'engineer', activities: [] });
  const [health, setHealth] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    Promise.all([api.get('/projects'), isAdmin ? api.get('/engineers?status=active') : Promise.resolve([]), fetch('/api/health').then((r) => r.json()).catch(() => ({}))])
      .then(([p, e, h]) => {
        setProjects(p);
        setEngineers(e);
        setHealth(h);
        setF({
          project: preset.project || p[0]?._id || '', building: preset.building || '', floor: preset.floor || '',
          engineer: preset.engineer || e[0]?._id || '', channel: 'chat', scope: preset.scope || 'engineer', activities: preset.activities || [],
        });
      })
      .catch(setError);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const engineerId = isAdmin ? f.engineer : user._id;
  useEffect(() => {
    if (!open || !f.project || f.scope !== 'engineer' || !engineerId) { setActivities([]); return; }
    api.get(`/activities?project=${f.project}&engineer=${engineerId}`).then((list) => {
      const live = list.filter((a) => !['completed', 'on_hold'].includes(a.status));
      setActivities(live);
      setF((x) => ({ ...x, activities: x.activities.length ? x.activities.filter((id) => live.some((a) => a._id === id)) : live.map((a) => a._id) }));
    }).catch(() => setActivities([]));
  }, [open, f.project, f.scope, engineerId]);

  const project = projects.find((p) => p._id === f.project);
  const buildings = useMemo(() => project?.buildings || [], [project]);
  const floors = buildings.find((b) => b.name === f.building)?.floors || [];
  useEffect(() => { if (buildings.length && !buildings.some((b) => b.name === f.building)) setF((x) => ({ ...x, building: buildings[0].name, floor: '' })); }, [buildings, f.building]);
  useEffect(() => { if (floors.length && !floors.includes(f.floor)) setF((x) => ({ ...x, floor: floors[0] })); }, [floors, f.floor]);

  const set = (k) => (e) => { const v = e.target.value; setF((x) => ({ ...x, [k]: v, ...(k === 'project' || k === 'engineer' ? { activities: [] } : {}) })); };
  const toggleAct = (id) => setF((x) => ({ ...x, activities: x.activities.includes(id) ? x.activities.filter((a) => a !== id) : [...x.activities, id] }));
  const ready = f.project && (isAdmin ? f.engineer : true) && (f.scope === 'engineer' ? f.activities.length > 0 : f.floor);

  const start = async () => {
    setBusy(true);
    setError(null);
    const body = f.scope === 'engineer'
      ? { project: f.project, engineer: f.engineer, scope: 'engineer', activities: f.activities, channel: f.channel }
      : { project: f.project, engineer: f.engineer, scope: 'location', building: f.building, floor: f.floor, channel: f.channel };
    try {
      const res = await api.post('/conversations', body);
      const d = res.delivery;
      if (d?.status === 'failed') toast(`Conversation created, but ${f.channel === 'voice' ? 'the phone call' : 'WhatsApp'} failed: ${d.error}`, { type: 'error', duration: 10000 });
      else if (d?.status === 'waiting_reply') toast('WhatsApp template sent. Questions start when the engineer replies.', { type: 'info', duration: 8000 });
      else if (f.channel === 'voice') toast('Calling the engineer now. Answers will appear live.', { type: 'info', duration: 7000 });
      else toast(f.channel === 'whatsapp' ? 'Questions sent to WhatsApp' : 'Conversation started');
      onClose();
      navigate(`/calls/${res.conversationId}`);
    } catch (err) {
      if (err.status === 409 && err.data?.conversationId) { toast('A conversation is already in progress; opening it.', { type: 'info' }); onClose(); navigate(`/calls/${err.data.conversationId}`); } else setError(err);
    } finally { setBusy(false); }
  };

  const channels = [
    { value: 'chat', icon: FiMonitor, title: 'Site app', text: 'Engineer answers on screen (type or speak)', enabled: true },
    { value: 'whatsapp', icon: FaWhatsapp, title: 'WhatsApp', text: health.whatsapp ? 'Questions go to the engineer\'s phone' : 'Set up WhatsApp in Settings', enabled: !!health.whatsapp },
    { value: 'voice', icon: FiPhone, title: 'Phone call', text: health.voice ? 'Real call via Twilio, spoken Q&A' : 'Set up Twilio in Settings', enabled: !!health.voice },
  ];

  return (
    <Modal open={open} onClose={onClose} width={620} title={isAdmin ? 'Start an AI conversation' : 'Start my site update'}
      footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={start} disabled={busy || !ready}>{busy ? 'Starting…' : f.channel === 'voice' ? 'Call now' : 'Start'}</button>
      </>}>
      <p className="muted modal-intro">The AI reads the stored targets, previous progress and open follow-ups and asks one question at a time.</p>
      <ErrorBanner error={error} />
      <div className="form-grid">
        <Field label="Project" full>
          <select value={f.project} onChange={set('project')}>{projects.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</select>
        </Field>
        <div className="field field-full">
          <span className="field-label">Ask about</span>
          <Segmented value={f.scope} onChange={(v) => setF((x) => ({ ...x, scope: v }))} options={[{ value: 'engineer', label: isAdmin ? 'Activities of an engineer' : 'My activities' }, { value: 'location', label: 'A location (building / floor)' }]} />
        </div>
        {isAdmin && (
          <Field label="Site engineer" full hint={engineers.length ? undefined : 'Add an engineer first.'}>
            <select value={f.engineer} onChange={set('engineer')}>{engineers.map((e) => <option key={e._id} value={e._id}>{e.name}{e.phone ? ` · ${e.phone}` : ''}</option>)}</select>
          </Field>
        )}
        {f.scope === 'engineer' ? (
          <div className="field field-full">
            <span className="field-label">Activities</span>
            {activities.length === 0 ? <p className="muted small">No open activities are assigned to {isAdmin ? 'this engineer' : 'you'} in this project. Assign the responsible engineer on the project's activities.</p> : (
              <div className="act-picks">
                {activities.map((a) => (
                  <label key={a._id} className="check-row">
                    <input type="checkbox" checked={f.activities.includes(a._id)} onChange={() => toggleAct(a._id)} />
                    <span><strong>{a.activity}</strong> <span className="muted small">{a.measure === 'quantity' ? `${a.completedQuantity ?? 0} of ${a.quantity} ${a.unit}` : `${a.progress}%`}{a.schedule?.behind ? ' · behind plan' : ''}</span></span>
                  </label>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <Field label="Building">
              <select value={f.building} onChange={set('building')}>{buildings.map((b) => <option key={b.name}>{b.name}</option>)}</select>
            </Field>
            <Field label="Floor / location">
              <select value={f.floor} onChange={set('floor')}>{floors.map((x) => <option key={x}>{x}</option>)}</select>
            </Field>
          </>
        )}
        {isAdmin && (
          <div className="field field-full">
            <span className="field-label">How does the engineer answer?</span>
            <div className="channel-options three">
              {channels.map((c) => (
                <label key={c.value} className={`channel-option ${f.channel === c.value ? 'checked' : ''} ${c.enabled ? '' : 'disabled'}`}>
                  <input type="radio" name="channel" disabled={!c.enabled} checked={f.channel === c.value} onChange={() => setF((x) => ({ ...x, channel: c.value }))} />
                  <c.icon className={c.value === 'whatsapp' ? 'wa-green' : ''} /><span><strong>{c.title}</strong><small>{c.text}</small></span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
