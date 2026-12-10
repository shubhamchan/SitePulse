/**
 * Alerts. Admins are alerted only for what needs them: an issue the engineer says is still not resolved by
 * its date (until someone replies), and an urgent safety incident. Engineers' chat messages and their
 * answers in site conversations do not pop up: they are counted on Messages and read there, and the
 * chatbot and the engineer talk without interrupting the office.
 * Engineers are alerted when the project office messages them (in the app or on WhatsApp).
 * When the Site tab is in the background: a desktop notification, a short sound and the count in the tab title.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { FiMessageSquare, FiPhoneCall, FiX, FiBell, FiEdit3, FiAlertTriangle } from 'react-icons/fi';
import { FaWhatsapp } from 'react-icons/fa';
import { useRealtime } from '../lib/realtime.js';

const ROLE = { admin: 'Admin', engineer: 'Site engineer', system: 'Site' };
const VIA = { app: 'Site app', chat: 'Site app', whatsapp: 'WhatsApp', voice: 'Phone call' };
const canNotify = () => typeof window !== 'undefined' && 'Notification' in window;

function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(880, ctx.currentTime);
    o.frequency.setValueAtTime(660, ctx.currentTime + 0.12);
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.3);
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.32);
    setTimeout(() => ctx.close().catch(() => {}), 600);
  } catch { /* sound is optional */ }
}

export default function MessageAlerts({ user, isAdmin }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [alerts, setAlerts] = useState([]);
  const [typing, setTyping] = useState(null);
  const [perm, setPerm] = useState(canNotify() ? Notification.permission : 'unsupported');
  const unread = useRef(0);
  const baseTitle = useRef(typeof document !== 'undefined' ? document.title.replace(/^\(\d+\)\s*/, '') : 'Site');
  const typingTimer = useRef(null);

  // tab title: "(2) Site" while new messages wait in a background tab
  useEffect(() => {
    const reset = () => { if (!document.hidden) { unread.current = 0; document.title = baseTitle.current; } };
    document.addEventListener('visibilitychange', reset);
    window.addEventListener('focus', reset);
    return () => { document.removeEventListener('visibilitychange', reset); window.removeEventListener('focus', reset); };
  }, []);

  const dismiss = useCallback((id) => setAlerts((a) => a.filter((x) => x.id !== id)), []);
  const show = useCallback((a) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setAlerts((list) => [...list.filter((x) => x.key !== a.key).slice(-3), { ...a, id }]);
    if (!a.sticky) setTimeout(() => dismiss(id), 15000); // an unresolved issue stays until it is opened or closed
    const background = typeof document !== 'undefined' && (document.hidden || !document.hasFocus());
    if (background) {
      unread.current += 1;
      document.title = `(${unread.current}) ${baseTitle.current}`;
      beep();
      if (canNotify() && Notification.permission === 'granted') {
        try {
          const n = new Notification(`${a.name} · ${a.role}`, { body: `${a.source}\n${a.text}`, tag: a.key, renotify: true });
          n.onclick = () => { window.focus(); navigate(a.to); n.close(); };
        } catch { /* some browsers only allow notifications from a service worker */ }
      }
    }
  }, [dismiss, navigate]);

  // Messages from the project office to the engineer (app chat or WhatsApp). An engineer's messages to the
  // office do not pop up for admins: they are counted on Messages.
  useRealtime('chat:message', (m) => {
    if (isAdmin || String(m.sender?._id) === String(user._id)) return;
    const to = isAdmin ? `/messages/${m.engineer}` : '/messages';
    if (pathname === to || (!isAdmin && pathname.startsWith('/messages'))) return; // already reading this chat
    show({
      key: `chat:${m.engineer}`, to, icon: m.via === 'whatsapp' ? 'whatsapp' : 'chat',
      name: m.sender?.name || 'Someone', role: ROLE[m.sender?.role || m.senderRole] || 'User',
      source: `Messages · ${VIA[m.via] || 'Site app'}`, text: m.text || '',
    });
  });


  // Urgent: a safety incident reported in a site conversation (admins, straight away)
  useRealtime('safety:alert', (m) => {
    if (!isAdmin) return;
    const where = [m.project, m.building, m.floor].filter(Boolean).join(' · ');
    show({
      key: `safety:${m.conversationId}`, to: `/calls/${m.conversationId}`, icon: 'safety',
      name: `URGENT safety incident — ${m.engineer || 'Site engineer'}`, role: ROLE.engineer,
      source: `Reported in a site conversation${where ? ` · ${where}` : ''}`, text: m.summary || '',
    });
  });

  // An issue not resolved by its date: the office is asked to reply (the reply goes back to the engineer)
  useRealtime('issue:alert', (m) => {
    if (!isAdmin) return;
    const what = (m.items || []).map((i) => i.description).join('; ');
    const conv = String(m.conversationId);
    const issue = (m.items || []).find((i) => i.id)?.id;
    // the chat with this engineer opens, with the issue picked to reply to
    const to = m.engineerId ? `/messages/${m.engineerId}${issue ? `?issue=${issue}` : ''}` : m.projectId ? `/projects/${m.projectId}` : `/calls/${conv}`;
    show({
      key: `issue:${conv}:${what}`, to, icon: 'safety', sticky: true, issueIds: (m.items || []).map((i) => String(i.id)),
      name: `Issue not resolved — ${m.engineer || 'Site engineer'}`, role: ROLE.engineer,
      source: `Escalated by the chatbot${m.project ? ` · ${m.project}` : ''} · reply with the reason or a plan`, text: what,
    });
  });

  // someone replied to the issue: its alert closes
  useRealtime('issue:replied', (r) => {
    setAlerts((list) => list.filter((x) => !(x.issueIds || []).includes(String(r.id))));
  });

  // "… is typing a message" (engineers: the office is writing to them)
  useRealtime('chat:typing', (t) => {
    if (isAdmin) return;
    const to = isAdmin ? `/messages/${t.engineerId}` : '/messages';
    if (String(t.userId) === String(user._id) || pathname === to || (!isAdmin && pathname.startsWith('/messages'))) return;
    setTyping({ name: t.name || 'Someone', to });
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(null), 5000);
  });
  useEffect(() => () => clearTimeout(typingTimer.current), []);

  const askPermission = () => {
    if (!canNotify()) return;
    Notification.requestPermission().then((p) => setPerm(p)).catch(() => {});
  };

  if (!alerts.length && !typing) return null;
  return (
    <div className="msg-alerts" role="region" aria-live="polite" aria-label="Message alerts">
      {typing && (
        <button type="button" className="msg-typing" onClick={() => { navigate(typing.to); setTyping(null); }}>
          <FiEdit3 /> <strong>{typing.name}</strong> is typing a message…
        </button>
      )}
      {alerts.map((a) => (
        <div key={a.id} className={`msg-alert msg-alert-${a.icon}`} role="alert">
          <span className="msg-alert-icon">{a.icon === 'whatsapp' ? <FaWhatsapp /> : a.icon === 'safety' ? <FiAlertTriangle /> : a.icon === 'call' || a.icon === 'conv' ? <FiPhoneCall /> : <FiMessageSquare />}</span>
          <div className="msg-alert-body">
            <div className="msg-alert-head"><strong>{a.name}</strong> <span className="msg-alert-role">{a.role}</span></div>
            <div className="msg-alert-source">{a.source}</div>
            <div className="msg-alert-text">“{a.text.length > 140 ? `${a.text.slice(0, 137)}…` : a.text}”</div>
            <div className="msg-alert-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => { navigate(a.to); dismiss(a.id); }}>{String(a.key || '').startsWith('issue:') ? 'Open and reply' : a.icon === 'conv' || a.icon === 'call' || a.icon === 'safety' ? 'Open conversation' : 'Reply'}</button>
              {perm === 'default' && <button type="button" className="link small" onClick={askPermission}><FiBell className="inline-icon" /> Alert me even when Site is in the background</button>}
            </div>
          </div>
          <button type="button" className="icon-btn msg-alert-close" aria-label="Dismiss" onClick={() => dismiss(a.id)}><FiX /></button>
        </div>
      ))}
    </div>
  );
}
