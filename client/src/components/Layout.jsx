import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { FiGrid, FiFolder, FiPhoneCall, FiMessageSquare, FiUsers, FiLogOut, FiMenu, FiX, FiHome, FiSettings, FiFileText, FiCheckSquare, FiBarChart2, FiTrendingUp, FiLayers, FiAlertOctagon, FiUser, FiKey, FiChevronUp, FiActivity, FiCalendar } from 'react-icons/fi';
import { useAuth } from '../lib/auth.jsx';
import { api } from '../lib/api.js';
import { useRealtime } from '../lib/realtime.js';
import { Avatar, useToast } from './ui.jsx';
import MessageAlerts from './MessageAlerts.jsx';
import ProfileModal from './ProfileModal.jsx';

/** The signed-in user at the foot of the sidebar: a menu with the profile, the password and sign out. */
function UserMenu({ user, isAdmin, logout }) {
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState(null); // 'profile' | 'password'
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const pick = (tab) => { setOpen(false); setProfile(tab); };
  return (
    <div className="sidebar-user-wrap" ref={ref}>
      {open && (
        <div className="user-menu" role="menu">
          <div className="user-menu-head"><strong>{user.name}</strong><span>{user.email}</span></div>
          <button type="button" role="menuitem" onClick={() => pick('profile')}><FiUser /> Update profile</button>
          <button type="button" role="menuitem" onClick={() => pick('password')}><FiKey /> Change password</button>
          <div className="user-menu-sep" />
          <button type="button" role="menuitem" className="danger" onClick={() => { setOpen(false); logout(); }}><FiLogOut /> Sign out</button>
        </div>
      )}
      <button type="button" className={`sidebar-user ${open ? 'is-open' : ''}`} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} title="Profile and sign out">
        <Avatar name={user.name} size={34} />
        <span className="sidebar-user-text">
          <span className="sidebar-user-name">{user.name}</span>
          <span className="sidebar-user-role">{isAdmin ? 'Admin' : user.designation || 'Site Engineer'}</span>
        </span>
        <FiChevronUp className="sidebar-user-caret" />
      </button>
      {profile && <ProfileModal open tab={profile} key={profile} onClose={() => setProfile(null)} />}
    </div>
  );
}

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
  const refresh = () => { if (isAdmin) api.get('/engineers/pending-count').then((r) => setCount((r.count || 0) + (r.resets || 0))).catch(() => {}); };
  useEffect(() => { refresh(); }, [isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps
  useRealtime('user:pending', refresh);
  useRealtime('user:approved', refresh);
  useRealtime('user:reset', refresh);
  useRealtime('user:reset-done', refresh);
  return count;
}

/** Admins: issues not resolved by their date that the office has not replied to yet. */
function useWaitingIssues(isAdmin) {
  const [count, setCount] = useState(0);
  const refresh = () => { if (isAdmin) api.get('/openitems/awaiting-office').then((r) => setCount(r.length)).catch(() => {}); };
  useEffect(() => { refresh(); }, [isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps
  useRealtime('issue:alert', refresh);
  useRealtime('issue:replied', refresh);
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
  const issues = useWaitingIssues(isAdmin);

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
  useRealtime('user:reset', (u) => {
    if (isAdmin) toast(`${u.name} forgot their password and asked for a reset code`, { type: 'info', duration: 10000, action: { label: 'Give code', onClick: () => navigate('/engineers') } });
  });
  // message alerts (who, from where, what) are shown by <MessageAlerts />

  const nav = isAdmin
    ? [
      { to: '/', label: 'Dashboard', icon: FiGrid, end: true },
      { group: 'Construction dashboards' },
      { to: '/dashboards/portfolio', label: 'Portfolio', icon: FiBarChart2 },
      { to: '/dashboards/building', label: 'Building progress', icon: FiTrendingUp },
      { to: '/dashboards/monthly-plan', label: 'Monthly plan', icon: FiCalendar },
      { to: '/dashboards/constraints', label: 'Constraints', icon: FiAlertOctagon },
      { to: '/dashboards/productivity', label: 'Labour & productivity', icon: FiActivity },
      { to: '/buildings', label: 'Buildings', icon: FiLayers },
      { group: 'Site updates' },
      { to: '/projects', label: 'Projects', icon: FiFolder },
      { to: '/calls', label: 'Conversations', icon: FiPhoneCall },
      { to: '/reports', label: 'Reports', icon: FiFileText },
      { to: '/actions', label: 'Action items', icon: FiCheckSquare },
      { to: '/messages', label: 'Messages', icon: FiMessageSquare, badge: unread + issues },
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
        <UserMenu user={user} isAdmin={isAdmin} logout={logout} />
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
