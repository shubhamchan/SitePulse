import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FiArrowLeft, FiMessageSquare, FiSend, FiPhone, FiCheck, FiAlertCircle, FiClock, FiAlertTriangle, FiX } from 'react-icons/fi';
import { FaWhatsapp } from 'react-icons/fa';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { emit, useRealtime } from '../lib/realtime.js';
import { dayLabel, fmtDate, fmtTime, relTime } from '../lib/format.js';
import { Avatar, EmptyState, ErrorBanner, SearchInput, Spinner } from '../components/ui.jsx';

export default function Messages() {
  const { user, isAdmin } = useAuth();
  const params = useParams();
  const navigate = useNavigate();
  const [threads, setThreads] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  const [online, setOnline] = useState({});

  const selectedId = isAdmin ? params.engineerId : String(user._id);
  const loadThreads = useCallback(() => api.get('/chats').then((t) => {
    setThreads(t);
    setOnline((o) => ({ ...o, ...Object.fromEntries(t.filter((x) => x.online != null).map((x) => [String(x.engineer._id), x.online])) }));
  }).catch(setError), []);
  useEffect(() => { loadThreads(); }, [loadThreads]);

  // Admin on desktop: open the most recent thread automatically
  useEffect(() => {
    if (isAdmin && !params.engineerId && threads?.length && window.innerWidth > 900) navigate(`/messages/${threads[0].engineer._id}`, { replace: true });
  }, [isAdmin, params.engineerId, threads, navigate]);

  // issues not resolved by their date that no one in the office has replied to yet (kept until someone replies)
  const [issues, setIssues] = useState([]);
  const loadIssues = useCallback(() => { if (isAdmin) api.get('/openitems/awaiting-office').then(setIssues).catch(() => {}); }, [isAdmin]);
  useEffect(() => { loadIssues(); }, [loadIssues]);
  useRealtime('issue:alert', loadIssues);
  useRealtime('issue:replied', loadIssues);
  const issuesOf = (id) => issues.filter((i) => String(i.engineer?._id) === String(id));

  useRealtime('chat:message', loadThreads);
  useRealtime('chat:read', loadThreads);
  useRealtime('presence', (p) => setOnline((o) => ({ ...o, [p.userId]: p.online })));

  const shown = useMemo(() => (threads || []).filter((t) => t.engineer.name.toLowerCase().includes(q.toLowerCase())), [threads, q]);
  const selected = (threads || []).find((t) => String(t.engineer._id) === String(selectedId));

  return (
    <div className={`messenger ${isAdmin ? '' : 'single'} ${selectedId ? 'has-thread' : ''}`}>
      {isAdmin && (
        <aside className="thread-list">
          <div className="thread-list-head">
            <h1>Messages</h1>
            <SearchInput value={q} onChange={setQ} placeholder="Search engineers" />
          </div>
          <ErrorBanner error={error} />
          {issues.length > 0 && (
            <div className="issue-waiting">
              <div className="issue-waiting-head"><FiAlertTriangle /> Issues waiting for your reply ({issues.length})</div>
              <ul>
                {issues.map((i) => (
                  <li key={i._id}>
                    <Link to={i.engineer ? `/messages/${i.engineer._id}?issue=${i._id}` : `/projects/${i.project._id}`}>
                      <strong>{i.engineer?.name || 'No engineer'}</strong> · {i.description}
                      <span className="muted small"> — not resolved{i.dueDate ? ` by ${fmtDate(i.dueDate)}` : ''}{i.project?.name ? ` · ${i.project.name}` : ''} · {relTime(i.escalatedAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!threads ? <Spinner /> : shown.length === 0 ? <EmptyState title="No engineers" text="Add engineers to start chatting." action={<Link to="/engineers" className="btn btn-secondary btn-sm">Manage engineers</Link>} /> : (
            <ul>
              {shown.map((t) => {
                const id = String(t.engineer._id);
                const mine = t.lastMessage && t.lastMessage.senderRole !== 'engineer';
                return (
                  <li key={id}>
                    <Link to={`/messages/${id}`} className={`thread-item ${id === String(selectedId) ? 'active' : ''} ${t.unread ? 'unread' : ''}`}>
                      <Avatar name={t.engineer.name} size={40} online={online[id]} />
                      <div className="thread-item-main">
                        <div className="thread-item-top"><span className="thread-name">{t.engineer.name}</span><span className="thread-time">{t.lastMessage ? relTime(t.lastMessage.createdAt) : ''}</span></div>
                        {issuesOf(id).length > 0 && <div className="thread-issue"><FiAlertTriangle /> {issuesOf(id).length} issue{issuesOf(id).length > 1 ? 's' : ''} waiting for your reply</div>}
                        <div className="thread-preview">{t.lastMessage ? `${mine ? 'You: ' : ''}${t.lastMessage.text}` : <span className="muted">No messages yet</span>}</div>
                      </div>
                      {t.unread > 0 && <span className="nav-badge">{t.unread}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      )}
      <section className="chat-pane">
        {selectedId ? (
          <ChatThread key={selectedId} engineerId={selectedId} title={isAdmin ? selected?.engineer.name : 'Project office'}
            subtitle={isAdmin ? (online[selectedId] ? 'Online' : selected?.engineer.designation || 'Site Engineer') : 'Admins and project managers'}
            phone={isAdmin ? selected?.engineer.phone : null} online={isAdmin && online[selectedId]} whatsapp={isAdmin && selected?.whatsapp} onRead={loadThreads}
            issues={isAdmin ? issuesOf(selectedId) : []} onReplied={loadIssues} />
        ) : (
          <EmptyState icon={FiMessageSquare} title="Select a conversation" text="Choose an engineer to start chatting." />
        )}
      </section>
    </div>
  );
}

function WhatsAppStatus({ wa }) {
  if (!wa?.status) return null;
  const map = {
    queued: [FiClock, 'Sending to WhatsApp…', ''],
    sent: [FiCheck, 'Sent to WhatsApp', ''],
    delivered: [FiCheck, 'Delivered on WhatsApp', 'success-text'],
    read: [FiCheck, 'Read on WhatsApp', 'success-text'],
    waiting_reply: [FiClock, 'WhatsApp: will arrive after the engineer replies (24-hour rule)', 'warning-text'],
    failed: [FiAlertCircle, `WhatsApp not sent: ${wa.error || 'unknown error'}`, 'danger-text'],
    skipped: [FiAlertCircle, `WhatsApp not sent: ${wa.error || ''}`, 'muted'],
  };
  const [Icon, label, cls] = map[wa.status] || [FiClock, wa.status, ''];
  return <div className={`wa-status ${cls}`}><FaWhatsapp /> <Icon /> {label}</div>;
}

function ChatThread({ engineerId, title, subtitle, phone, online, whatsapp, onRead, issues = [], onReplied }) {
  const { user, isAdmin } = useAuth();
  // replying about an unresolved issue: the message is the office's reply on that issue (the chatbot then
  // stops waiting for the office, and a new date, when given, puts the issue back on the check-in schedule)
  const [params, setParams] = useSearchParams();
  const [replyTo, setReplyTo] = useState(params.get('issue'));
  const [newDate, setNewDate] = useState('');
  const issue = issues.find((i) => String(i._id) === String(replyTo)) || null;
  const pickIssue = (id) => {
    setReplyTo(id); setNewDate('');
    const next = new URLSearchParams(params);
    if (id) next.set('issue', id); else next.delete('issue');
    setParams(next, { replace: true });
    if (id) inputRef.current?.focus();
  };
  const [messages, setMessages] = useState(null);
  const [error, setError] = useState(null);
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(null);
  const endRef = useRef(null);
  const typingTimer = useRef(null);
  const lastTypingSent = useRef(0);
  const inputRef = useRef(null);

  const markRead = useCallback(() => api.post(`/chats/${engineerId}/read`).then(onRead).catch(() => {}), [engineerId, onRead]);

  useEffect(() => {
    api.get(`/chats/${engineerId}/messages`).then((m) => { setMessages(m); markRead(); }).catch(setError);
  }, [engineerId, markRead]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [messages?.length, typing]);

  useRealtime('chat:message', (m) => {
    if (String(m.engineer) !== String(engineerId)) return;
    setMessages((list) => (list || []).some((x) => x._id === m._id) ? list : [...(list || []).filter((x) => !(x.temp && x.text === m.text && String(m.sender?._id) === String(user._id))), m]);
    if (String(m.sender?._id) !== String(user._id)) { setTyping(null); markRead(); }
  });
  useRealtime('chat:read', (r) => {
    if (String(r.engineerId) !== String(engineerId)) return;
    const field = r.side === 'admin' ? 'readByAdminAt' : 'readByEngineerAt';
    setMessages((list) => (list || []).map((m) => (m[field] ? m : { ...m, [field]: r.at })));
  });
  useRealtime('chat:delivery', (d) => {
    if (String(d.engineerId) !== String(engineerId)) return;
    setMessages((list) => (list || []).map((m) => (String(m._id) === String(d.messageId) ? { ...m, whatsapp: d.whatsapp } : m)));
  });
  useRealtime('chat:typing', (t) => {
    if (String(t.engineerId) !== String(engineerId) || String(t.userId) === String(user._id)) return;
    setTyping(t.name);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(null), 3000);
  });

  const onChange = (e) => {
    setText(e.target.value);
    if (Date.now() - lastTypingSent.current > 2000) { emit('chat:typing', { engineerId }); lastTypingSent.current = Date.now(); }
  };

  const send = async () => {
    const t = text.trim();
    if (!t) return;
    if (issue) {
      setText('');
      try {
        const r = await api.post(`/openitems/${issue._id}/office-reply`, { text: t, ...(newDate ? { dueDate: newDate } : {}) });
        if (r.message) setMessages((list) => ((list || []).some((x) => x._id === r.message._id) ? list : [...(list || []), r.message]));
        pickIssue(null);
        onReplied?.();
      } catch (err) { setText(t); setError(err); }
      return;
    }
    const temp = { _id: `temp-${Date.now()}`, temp: true, text: t, engineer: engineerId, sender: { _id: user._id, name: user.name, role: user.role }, senderRole: user.role, createdAt: new Date().toISOString() };
    setMessages((list) => [...(list || []), temp]);
    setText('');
    inputRef.current?.focus();
    try {
      const saved = await api.post(`/chats/${engineerId}/messages`, { text: t });
      setMessages((list) => {
        const without = list.filter((x) => x._id !== temp._id);
        return without.some((x) => x._id === saved._id) ? without : [...without, saved];
      });
    } catch (err) {
      setMessages((list) => list.map((x) => (x._id === temp._id ? { ...x, failed: true } : x)));
      setError(err);
    }
  };

  const mineRole = isAdmin ? 'admin' : 'engineer';
  const seenField = isAdmin ? 'readByEngineerAt' : 'readByAdminAt';
  const lastMineIdx = (messages || []).map((m) => m.senderRole === mineRole).lastIndexOf(true);

  return (
    <div className="chat-thread">
      <header className="chat-head">
        {isAdmin && <Link to="/messages" className="icon-btn chat-back" aria-label="Back to conversations"><FiArrowLeft /></Link>}
        <Avatar name={title || '…'} size={40} online={online} />
        <div className="chat-head-main">
          <div className="chat-title">{title || 'Conversation'}</div>
          <div className={`chat-sub ${online ? 'success-text' : ''}`}>{typing ? `${typing} is typing…` : subtitle}</div>
        </div>
        {whatsapp && <span className="wa-chip" title="Your messages are also sent to this engineer's WhatsApp"><FaWhatsapp /> WhatsApp on</span>}
        {phone && <a className="btn btn-secondary btn-sm" href={`tel:${phone.replace(/\s/g, '')}`}><FiPhone /> {phone}</a>}
      </header>
      <ErrorBanner error={error} />
      <div className="chat-body">
        {!messages ? <Spinner /> : messages.length === 0 ? (
          <EmptyState icon={FiMessageSquare} title="No messages yet" text={isAdmin ? `Send ${title} a message about site work.` : 'Send the project office a message.'} />
        ) : messages.map((m, i) => {
          const showDay = i === 0 || dayLabel(m.createdAt) !== dayLabel(messages[i - 1].createdAt);
          if (m.senderRole === 'system') {
            return <div key={m._id} className="chat-system">{m.text}</div>;
          }
          const mine = m.senderRole === mineRole;
          return (
            <div key={m._id}>
              {showDay && <div className="day-sep"><span>{dayLabel(m.createdAt)}</span></div>}
              <div className={`bubble-row ${mine ? 'me' : 'them'}`}>
                <div className="bubble-col">
                  {!mine && isAdmin === false && <div className="bubble-sender">{m.sender?.name}</div>}
                  {mine && isAdmin && m.sender && String(m.sender._id) !== String(user._id) && <div className="bubble-sender">{m.sender.name}</div>}
                  <div className={`bubble ${m.temp ? 'pending' : ''} ${m.failed ? 'failed' : ''}`}>{m.text}</div>
                  {isAdmin && mine && <WhatsAppStatus wa={m.whatsapp} />}
                  <div className="bubble-meta">
                    {m.via === 'whatsapp' && <span className="via-wa"><FaWhatsapp /> via WhatsApp ·</span>}
                    {fmtTime(m.createdAt)}
                    {m.failed && ' · not sent'}
                    {mine && i === lastMineIdx && !m.temp && !m.failed && (m[seenField] ? <span className="seen"><FiCheck /> Seen</span> : ' · Sent')}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>
      {isAdmin && issues.length > 0 && (
        <div className="issue-bar">
          {issue ? (
            <div className="issue-reply-to">
              <FiAlertTriangle /> <span>Replying about: <strong>{issue.description}</strong>{issue.dueDate ? <span className="muted"> (was due {fmtDate(issue.dueDate)})</span> : null}</span>
              <label className="small">New date (optional) <input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} /></label>
              <button type="button" className="icon-btn" aria-label="Write a normal message instead" title="Write a normal message instead" onClick={() => pickIssue(null)}><FiX /></button>
            </div>
          ) : issues.map((i) => (
            <div key={i._id} className="issue-row">
              <FiAlertTriangle /> <span>Not resolved{i.dueDate ? ` by ${fmtDate(i.dueDate)}` : ''}: <strong>{i.description}</strong></span>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => pickIssue(String(i._id))}>Reply about this</button>
            </div>
          ))}
        </div>
      )}
      <form className="chat-composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea ref={inputRef} rows={1} value={text} onChange={onChange} placeholder={issue ? 'Write the reason it is not solved yet, or the plan — the engineer gets it at once…' : 'Write a message…'} aria-label="Message"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button className="btn btn-primary" disabled={!text.trim()} aria-label="Send message"><FiSend /></button>
      </form>
    </div>
  );
}
