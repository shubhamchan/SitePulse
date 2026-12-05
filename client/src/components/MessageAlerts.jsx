/**
 * Message alerts: whenever someone messages you — an engineer or an admin, in the app or on WhatsApp,
 * or an engineer answering in a site conversation — an alert shows who it is, where it came from and
 * what they said. When the Site tab is in the background: a desktop notification, a short sound and
 * the unread count in the tab title. "… is typing" is shown too.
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
    setTimeout(() => dismiss(id), 15000);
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

  // Messages (app chat or WhatsApp), both directions: engineer → admin and admin → engineer
  useRealtime('chat:message', (m) => {
    if (String(m.sender?._id) === String(user._id)) return;
    const to = isAdmin ? `/messages/${m.engineer}` : '/messages';
    if (pathname === to || (!isAdmin && pathname.startsWith('/messages'))) return; // already reading this chat
    show({
      key: `chat:${m.engineer}`, to, icon: m.via === 'whatsapp' ? 'whatsapp' : 'chat',
      name: m.sender?.name || 'Someone', role: ROLE[m.sender?.role || m.senderRole] || 'User',
      source: `Messages · ${VIA[m.via] || 'Site app'}`, text: m.text || '',
    });
  });

  // An engineer answered in a site conversation (admins)
  useRealtime('conv:message', (m) => {
    if (!isAdmin || pathname === `/calls/${m.conversationId}`) return;
    const where = [m.project, m.building, m.floor].filter(Boolean).join(' · ');
    show({
      key: `conv:${m.conversationId}`, to: `/calls/${m.conversationId}`, icon: m.via === 'whatsapp' ? 'whatsapp' : m.via === 'voice' ? 'call' : 'conv',
      name: m.from?.name || 'Site engineer', role: ROLE.engineer,
      source: `Site conversation${m.scope === 'building' ? ' (daily report)' : ''}${where ? ` · ${where}` : ''} · ${VIA[m.via] || 'Site app'}`, text: m.text || '',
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

  // "… is typing a message"
  useRealtime('chat:typing', (t) => {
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
              <button type="button" className="btn btn-primary btn-sm" onClick={() => { navigate(a.to); dismiss(a.id); }}>{a.icon === 'conv' || a.icon === 'call' || a.icon === 'safety' ? 'Open conversation' : 'Reply'}</button>
              {perm === 'default' && <button type="button" className="link small" onClick={askPermission}><FiBell className="inline-icon" /> Alert me even when Site is in the background</button>}
            </div>
          </div>
          <button type="button" className="icon-btn msg-alert-close" aria-label="Dismiss" onClick={() => dismiss(a.id)}><FiX /></button>
        </div>
      ))}
    </div>
  );
}
