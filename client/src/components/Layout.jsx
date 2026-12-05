import { useEffect, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { FiGrid, FiFolder, FiPhoneCall, FiMessageSquare, FiUsers, FiLogOut, FiMenu, FiX, FiHome, FiSettings, FiFileText, FiCheckSquare, FiBarChart2, FiTrendingUp, FiLayers, FiAlertOctagon } from 'react-icons/fi';
import { useAuth } from '../lib/auth.jsx';
import { api } from '../lib/api.js';
import { useRealtime } from '../lib/realtime.js';
import { Avatar, useToast } from './ui.jsx';
import MessageAlerts from './MessageAlerts.jsx';

function useUnreadCount(user) {
  const [count, setCount] = useState(0);
  const refresh = () => api.get('/chats/unread').then((r) => setCount(r.count)).catch(() => {});
  useEffect(() => { if (user) refresh(); }, [user]);
  useRealtime('chat:message', refresh);
  useRealtime('chat:read', refresh);
  return count;
}

function usePendingCount(isAdmin) {
  const [count, setCount] = useState(0);
  const refresh = () => { if (isAdmin) api.get('/engineers/pending-count').then((r) => setCount(r.count)).catch(() => {}); };
  useEffect(() => { refresh(); }, [isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps
  useRealtime('user:pending', refresh);
  useRealtime('user:approved', refresh);
  return count;
}

export default function Layout({ children }) {
  const { user, isAdmin, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const unread = useUnreadCount(user);
  const pending = usePendingCount(isAdmin);

  useEffect(() => { setOpen(false); }, [location.pathname]);

  // Engineers get a heads-up when a site call is started for them
  useRealtime('round:auto', (p) => {
    if (!isAdmin) return;
    toast(`Automatic AI round · ${p.project?.name}: ${p.started ? `${p.started} conversation${p.started === 1 ? '' : 's'} started` : `nothing started — ${p.message}`}`, { type: p.started ? 'success' : 'info', duration: 9000 });
  });
  useRealtime('call:new', (p) => {
    if (isAdmin || p.initiator === 'engineer') return; // no "new request" popup for an update you started yourself
    toast(`New AI update request${p.building ? `: ${p.building}${p.floor ? ` · ${p.floor}` : ' (daily report)'}` : ''}`, { type: 'info', duration: 8000, action: { label: 'Answer', onClick: () => navigate(`/calls/${p.conversationId}`) } });
  });
  useRealtime('user:pending', (u) => {
    if (isAdmin) toast(`${u.name} signed up and is waiting for approval`, { type: 'info', duration: 8000, action: { label: 'Review', onClick: () => navigate('/engineers') } });
  });
  // message alerts (who, from where, what) are shown by <MessageAlerts />

  const nav = isAdmin
    ? [
      { to: '/', label: 'Dashboard', icon: FiGrid, end: true },
      { group: 'Construction dashboards' },
      { to: '/dashboards/portfolio', label: 'Portfolio', icon: FiBarChart2 },
      { to: '/dashboards/building', label: 'Building progress', icon: FiTrendingUp },
      { to: '/dashboards/constraints', label: 'Constraints', icon: FiAlertOctagon },
      { to: '/buildings', label: 'Buildings', icon: FiLayers },
      { group: 'Site updates' },
      { to: '/projects', label: 'Projects', icon: FiFolder },
      { to: '/calls', label: 'Conversations', icon: FiPhoneCall },
      { to: '/reports', label: 'Reports', icon: FiFileText },
      { to: '/actions', label: 'Action items', icon: FiCheckSquare },
      { to: '/messages', label: 'Messages', icon: FiMessageSquare, badge: unread },
      { to: '/engineers', label: 'Engineers', icon: FiUsers, badge: pending },
      { to: '/settings', label: 'Settings', icon: FiSettings },
    ]
    : [
      { to: '/', label: 'My work', icon: FiHome, end: true },
      { to: '/calls', label: 'My conversations', icon: FiPhoneCall },
      { to: '/messages', label: 'Messages', icon: FiMessageSquare, badge: unread },
      { to: '/projects', label: 'Projects', icon: FiFolder },
    ];

  return (
    <div className={`shell ${open ? 'nav-open' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true"><span /></span>
          <span className="brand-name">Site</span>
          <button className="icon-btn sidebar-close" onClick={() => setOpen(false)} aria-label="Close menu"><FiX /></button>
        </div>
        <nav className="sidebar-nav">
          {nav.map(({ to, label, icon: Icon, end, badge, group }) => (group ? <div key={group} className="nav-group">{group}</div> : (
            <NavLink key={to} to={to} end={end} onClick={() => setOpen(false)} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
              <Icon className="nav-icon" />
              <span>{label}</span>
              {badge > 0 && <span className="nav-badge">{badge > 99 ? '99+' : badge}</span>}
            </NavLink>
          )))}
        </nav>
        <div className="sidebar-user">
          <Avatar name={user.name} size={34} />
          <div className="sidebar-user-text">
            <div className="sidebar-user-name">{user.name}</div>
            <div className="sidebar-user-role">{isAdmin ? 'Admin' : user.designation || 'Site Engineer'}</div>
          </div>
          <button className="icon-btn" onClick={logout} title="Sign out" aria-label="Sign out"><FiLogOut /></button>
        </div>
      </aside>
      <div className="sidebar-scrim" onClick={() => setOpen(false)} />
      <div className="main-col">
        <header className="mobile-bar">
          <button className="icon-btn" onClick={() => setOpen(true)} aria-label="Open menu"><FiMenu /></button>
          <span className="brand-name">Site</span>
          {unread > 0 && <NavLink to="/messages" className="nav-badge">{unread}</NavLink>}
        </header>
        <main className="content">{children}</main>
        <MessageAlerts user={user} isAdmin={isAdmin} />
      </div>
    </div>
  );
}
