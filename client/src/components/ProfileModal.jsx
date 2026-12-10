/* Your own profile: name, phone and language, and a new password. The email, role and projects are set by an admin. */
import { useState } from 'react';
import { FiEye, FiEyeOff } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { ErrorBanner, Field, Modal, Segmented, useToast } from './ui.jsx';

function Password({ value, onChange, autoComplete }) {
  const [show, setShow] = useState(false);
  return (
    <span className="input-with-btn">
      <input type={show ? 'text' : 'password'} value={value} onChange={onChange} autoComplete={autoComplete} />
      <button type="button" className="icon-btn" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? <FiEyeOff /> : <FiEye />}</button>
    </span>
  );
}

export default function ProfileModal({ open, tab: initialTab = 'profile', onClose }) {
  const { user, updateUser } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState(initialTab);
  const [form, setForm] = useState({ name: user?.name || '', phone: user?.phone || '', language: user?.language || 'english' });
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!open || !user) return null;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const setP = (k) => (e) => setPw((f) => ({ ...f, [k]: e.target.value }));

  const saveProfile = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const me = await api.patch('/auth/me', { name: form.name, phone: form.phone, language: form.language });
      updateUser(me);
      toast('Profile updated', { type: 'success' });
      onClose();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const savePassword = async (e) => {
    e.preventDefault();
    setError(null);
    if (pw.next.length < 8) { setError(new Error('New password must be at least 8 characters')); return; }
    if (pw.next !== pw.confirm) { setError(new Error('The new passwords do not match')); return; }
    setBusy(true);
    try {
      await api.post('/auth/change-password', { currentPassword: pw.current, newPassword: pw.next });
      toast('Password changed', { type: 'success' });
      onClose();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  const formId = tab === 'profile' ? 'profile-form' : 'password-form';
  return (
    <Modal open title="My profile" onClose={onClose} width={520}
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button type="submit" form={formId} className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : tab === 'profile' ? 'Save profile' : 'Change password'}</button></>}>
      <div className="profile-tabs">
        <Segmented value={tab} onChange={(v) => { setTab(v); setError(null); }} options={[{ value: 'profile', label: 'Profile' }, { value: 'password', label: 'Password' }]} />
      </div>
      <ErrorBanner error={error} />
      {tab === 'profile' ? (
        <form id="profile-form" className="form-grid" onSubmit={saveProfile}>
          <Field label="Full name" full><input required minLength={2} value={form.name} onChange={set('name')} autoComplete="name" /></Field>
          <Field label="Email" hint="You sign in with this. Ask your admin to change it." full><input value={user.email} disabled /></Field>
          <Field label="Phone" hint="Used for the AI site calls and WhatsApp."><input type="tel" value={form.phone} onChange={set('phone')} autoComplete="tel" placeholder="+91 98xxx xxxxx" /></Field>
          <Field label="Language" hint="The AI talks to you in this language.">
            <select value={form.language} onChange={set('language')}>
              <option value="english">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hindi">Hindi</option>
            </select>
          </Field>
          <div className="field-full muted small">Role: {user.role === 'admin' ? 'Admin' : user.designation || 'Site Engineer'}</div>
        </form>
      ) : (
        <form id="password-form" className="form-grid" onSubmit={savePassword}>
          <Field label="Current password" full><Password value={pw.current} onChange={setP('current')} autoComplete="current-password" /></Field>
          <Field label="New password" hint="At least 8 characters"><Password value={pw.next} onChange={setP('next')} autoComplete="new-password" /></Field>
          <Field label="Confirm new password"><Password value={pw.confirm} onChange={setP('confirm')} autoComplete="new-password" /></Field>
          <div className="field-full muted small">Forgot your current password? Sign out, then choose “Forgot password?” on the sign-in page.</div>
        </form>
      )}
    </Modal>
  );
}
