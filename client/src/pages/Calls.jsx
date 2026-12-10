import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FiPlus, FiDownload, FiPhoneCall, FiMonitor, FiPhone, FiCpu } from 'react-icons/fi';
import { FaWhatsapp } from 'react-icons/fa';
import { api, downloadReport } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { fmtDT, relTime } from '../lib/format.js';
import ActivitiesAbout from '../components/ActivitiesAbout.jsx';
import { Avatar, Badge, Card, EmptyState, ErrorBanner, PageHeader, SearchInput, Segmented, Spinner, useToast } from '../components/ui.jsx';
import StartCallModal from '../components/StartCallModal.jsx';
import RoundModal from '../components/RoundModal.jsx';

const CHANNEL = { chat: [FiMonitor, 'Site app'], whatsapp: [FaWhatsapp, 'WhatsApp'], voice: [FiPhone, 'Phone call'] };

export default function Calls() {
  const { isAdmin } = useAuth();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.get('/conversations'), []);
  const [params] = useSearchParams();
  const [status, setStatus] = useState(params.get('status') || 'all');
  const [channel, setChannel] = useState('');
  const [q, setQ] = useState('');
  const [startOpen, setStartOpen] = useState(false);
  const [roundOpen, setRoundOpen] = useState(false);
  useRealtime('call:update', () => reload({ silent: true }));
  useRealtime('call:new', () => reload({ silent: true }));

  const calls = data || [];
  const shown = useMemo(() => calls.filter((c) => (status === 'all' || c.status === status) && (!channel || c.channel === channel)
    && `${c.engineer?.name} ${c.project?.name} ${c.building} ${c.floor} ${(c.activities || []).map((a) => a.activity).join(' ')}`.toLowerCase().includes(q.toLowerCase())), [calls, status, channel, q]);
  const count = (s) => calls.filter((c) => c.status === s).length;
  const download = (id) => downloadReport(id).then((n) => toast(`Downloaded ${n}`)).catch((e) => toast(e.message, { type: 'error' }));

  return (
    <>
      <PageHeader title={isAdmin ? 'AI conversations' : 'My site updates'} subtitle={isAdmin ? 'Ongoing, completed and pending conversations with their important points and PowerPoint reports.' : 'Your AI site updates and their important points.'}
        actions={<>
          <button className={`btn ${isAdmin ? 'btn-secondary' : 'btn-primary'}`} onClick={() => setStartOpen(true)}><FiPlus /> {isAdmin ? 'Conversation' : 'Start my update'}</button>
          {isAdmin && <button className="btn btn-primary" onClick={() => setRoundOpen(true)}><FiCpu /> Run AI update round</button>}
        </>} />
      <ErrorBanner error={error} onRetry={reload} />
      <Card padded={false}>
        <div className="toolbar">
          <Segmented value={status} onChange={setStatus} options={[
            { value: 'all', label: 'All', count: calls.length },
            { value: 'active', label: 'In progress', count: count('active') },
            { value: 'completed', label: 'Completed', count: count('completed') },
            { value: 'abandoned', label: 'Abandoned', count: count('abandoned') },
          ]} />
          <select className="select-compact" value={channel} onChange={(e) => setChannel(e.target.value)} aria-label="Channel">
            <option value="">All channels</option><option value="chat">Site app</option><option value="whatsapp">WhatsApp</option><option value="voice">Phone call</option>
          </select>
          <SearchInput value={q} onChange={setQ} placeholder="Search engineer, activity or location" />
        </div>
        {loading && !data ? <Spinner /> : shown.length === 0 ? (
          <EmptyState icon={FiPhoneCall} title="No conversations found" text={calls.length ? 'Try another filter.' : 'Run an AI update round or start a conversation.'} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Started</th>{isAdmin && <th>Engineer</th>}<th>About</th><th>Channel</th><th>Records</th><th>Status</th><th /></tr></thead>
              <tbody>
                {shown.map((c) => (
                  <tr key={c._id}>
                    <td className="nowrap"><Link to={`/calls/${c._id}`} className="strong-link">{fmtDT(c.createdAt)}</Link><div className="cell-sub">{relTime(c.createdAt)}</div></td>
                    {isAdmin && <td><span className="person"><Avatar name={c.engineer?.name || '?'} size={28} />{c.engineer?.name || 'Former engineer'}</span></td>}
                    <td>{c.scope === 'building' ? `Daily site report${c.building ? ` · ${c.building}` : ''}` : c.scope === 'engineer' ? <ActivitiesAbout activities={c.activities} fallback="Assigned activities" /> : `${c.building} · ${c.floor}`}<div className="cell-sub">{c.project?.name}{c.trigger === 'schedule' ? ' · automatic' : c.trigger === 'round' ? ' · update round' : ''}</div></td>
                    <td className="nowrap">{(() => { const [Icon, label] = CHANNEL[c.channel] || CHANNEL.chat; return <span className="chan"><Icon className={c.channel === 'whatsapp' ? 'wa-green' : ''} /> {label}</span>; })()}</td>
                    <td>{c.recordCount}{c.verifyCount > 0 && <span className="danger-text small"> · {c.verifyCount} to verify</span>}</td>
                    <td><Badge value={c.status === 'active' && c.communicationStatus && c.communicationStatus !== 'in_progress' ? c.communicationStatus : c.status} />{c.communicationError && <div className="cell-sub danger-text">{c.communicationError.slice(0, 80)}</div>}</td>
                    <td className="row-actions">
                      {c.status === 'active' && <Link to={`/calls/${c._id}`} className="btn btn-secondary btn-sm">{isAdmin ? 'Open' : 'Answer'}</Link>}
                      {isAdmin && c.status === 'completed' && <button className="btn btn-ghost btn-sm" onClick={() => download(c._id)}><FiDownload /> PPT</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <StartCallModal open={startOpen} onClose={() => setStartOpen(false)} />
      {isAdmin && <RoundModal open={roundOpen} onClose={() => setRoundOpen(false)} onStarted={() => reload({ silent: true })} />}
    </>
  );
}
