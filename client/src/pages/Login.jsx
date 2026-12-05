import { useEffect, useState } from 'react';
import { FiEye, FiEyeOff, FiCheck, FiAlertTriangle, FiCheckCircle, FiRefreshCw } from 'react-icons/fi';
import { useAuth } from '../lib/auth.jsx';
import { api, checkServer } from '../lib/api.js';
import { ErrorBanner, Segmented } from '../components/ui.jsx';


function PasswordInput({ value, onChange, autoComplete, placeholder }) {
  const [show, setShow] = useState(false);
  return (
    <span className="input-with-btn">
      <input type={show ? 'text' : 'password'} autoComplete={autoComplete} required minLength={autoComplete === 'new-password' ? 8 : undefined}
        value={value} onChange={onChange} placeholder={placeholder} />
      <button type="button" className="icon-btn" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? <FiEyeOff /> : <FiEye />}</button>
    </span>
  );
}

/** Explains what is wrong when the backend or database is not available. */
function ServerStatus({ status, onRecheck }) {
  if (!status || (status.reachable && status.db)) return null;
  return (
    <div className="alert alert-warning setup-alert" role="status">
      <FiAlertTriangle />
      <div>
        {!status.reachable ? (
          <>
            <strong>The Site server is not running.</strong>
            <div>Open a terminal in the project folder and run <code>npm run dev</code>. Keep it open while you use the app.</div>
          </>
        ) : (
          <>
            <strong>The server cannot connect to the database.</strong>
            <div>Set <code>MONGO_URI</code> in <code>server/.env</code> (for example a free MongoDB Atlas connection string), or start MongoDB on this computer. The server retries every 10 seconds.</div>
          </>
        )}
      </div>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onRecheck}><FiRefreshCw /> Check again</button>
    </div>
  );
}

export default function Login() {
  const { login } = useAuth();
  const [mode, setMode] = useState('signin');
  const [status, setStatus] = useState(null);
  const [setup, setSetup] = useState(null); // { hasAdmin, allowSignup }
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [signin, setSignin] = useState({ email: '', password: '' });
  const [reg, setReg] = useState({ name: '', email: '', phone: '', password: '', confirm: '' });

  const recheck = async () => {
    const s = await checkServer();
    setStatus(s);
    if (s.reachable && s.db) {
      try {
        const info = await api.get('/auth/setup');
        setSetup(info);
        if (!info.hasAdmin) setMode('register');
      } catch { /* ignore */ }
    }
  };
  useEffect(() => { recheck(); }, []);

  const firstAdmin = setup && !setup.hasAdmin;
  const setS = (k) => (e) => { const v = e.target.value; setSignin((x) => ({ ...x, [k]: v })); };
  const setR = (k) => (e) => { const v = e.target.value; setReg((x) => ({ ...x, [k]: v })); };
  const switchMode = (m) => { setMode(m); setError(null); setNotice(null); };

  const doSignin = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try { await login(signin.email, signin.password); } catch (err) { setError(err); setBusy(false); if (err.status >= 500) recheck(); }
  };

  const doRegister = async (e) => {
    e.preventDefault();
    setError(null);
    if (reg.password !== reg.confirm) { setError(new Error('Passwords do not match')); return; }
    setBusy(true);
    try {
      const res = await api.post('/auth/register', { name: reg.name, email: reg.email, phone: reg.phone, password: reg.password });
      setSignin({ email: reg.email.trim().toLowerCase(), password: '' });
      setReg({ name: '', email: '', phone: '', password: '', confirm: '' });
      setNotice({ type: res.status === 'active' ? 'success' : 'info', text: res.message });
      setMode('signin');
      recheck();
    } catch (err) { setError(err); if (err.status >= 500) recheck(); } finally { setBusy(false); }
  };

  return (
    <div className="login">
      <section className="login-brand">
        <div className="sidebar-brand"><span className="brand-mark"><span /></span><span className="brand-name">Site</span></div>
        <div>
          <h1>Every site, every day, on record.</h1>
          <ul className="login-points">
            <li><FiCheck /> AI site calls that ask one question at a time</li>
            <li><FiCheck /> Each answer stored and followed up the next day</li>
            <li><FiCheck /> PowerPoint reports and live chat with engineers</li>
          </ul>
        </div>
        <div className="login-foot">Construction progress, delays and risks in one place.</div>
      </section>

      <section className="login-form-wrap">
        <div className="login-form">
          <ServerStatus status={status} onRecheck={recheck} />
          {(!setup || setup.allowSignup) && (
            <Segmented value={mode} onChange={switchMode} options={[{ value: 'signin', label: 'Sign in' }, { value: 'register', label: 'Create account' }]} />
          )}

          {mode === 'signin' ? (
            <form onSubmit={doSignin} className="login-form-inner">
              <div>
                <h2>Sign in</h2>
                <p className="muted">Welcome back. Sign in to continue.</p>
              </div>
              {notice && <div className={`alert alert-${notice.type}`}><FiCheckCircle /><span>{notice.text}</span></div>}
              <ErrorBanner error={error} />
              <label className="field">
                <span className="field-label">Email</span>
                <input type="email" autoComplete="username" required value={signin.email} onChange={setS('email')} placeholder="you@company.com" />
              </label>
              <label className="field">
                <span className="field-label">Password</span>
                <PasswordInput value={signin.password} onChange={setS('password')} autoComplete="current-password" />
              </label>
              <button className="btn btn-primary btn-block btn-lg" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
              {(!setup || setup.allowSignup) && <p className="switch-line">New to Site? <button type="button" className="link" onClick={() => switchMode('register')}>Create an account</button></p>}
            </form>
          ) : (
            <form onSubmit={doRegister} className="login-form-inner">
              <div>
                <h2>{firstAdmin ? 'Create the admin account' : 'Create your account'}</h2>
                <p className="muted">
                  {firstAdmin
                    ? 'This is the first account on this Site server, so it becomes the admin. You can add engineers after signing in.'
                    : 'Site engineers can register here. An admin approves new accounts before the first sign-in.'}
                </p>
              </div>
              <ErrorBanner error={error} />
              <label className="field">
                <span className="field-label">Full name</span>
                <input required autoComplete="name" value={reg.name} onChange={setR('name')} placeholder="Rahul Sharma" />
              </label>
              <label className="field">
                <span className="field-label">Email</span>
                <input type="email" required autoComplete="email" value={reg.email} onChange={setR('email')} placeholder="you@company.com" />
              </label>
              <label className="field">
                <span className="field-label">Phone <span className="muted">(optional)</span></span>
                <input type="tel" autoComplete="tel" value={reg.phone} onChange={setR('phone')} placeholder="+91 98xxx xxxxx" />
              </label>
              <div className="form-grid">
                <label className="field">
                  <span className="field-label">Password</span>
                  <PasswordInput value={reg.password} onChange={setR('password')} autoComplete="new-password" placeholder="Min. 8 characters" />
                </label>
                <label className="field">
                  <span className="field-label">Confirm password</span>
                  <PasswordInput value={reg.confirm} onChange={setR('confirm')} autoComplete="new-password" />
                </label>
              </div>
              <button className="btn btn-primary btn-block btn-lg" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
              <p className="switch-line">Already have an account? <button type="button" className="link" onClick={() => switchMode('signin')}>Sign in</button></p>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
