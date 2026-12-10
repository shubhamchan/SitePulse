import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiPlus, FiEdit2, FiTrash2, FiKey, FiMessageSquare, FiUsers, FiCopy, FiRefreshCw, FiCheck, FiX } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { relTime } from '../lib/format.js';
import { Avatar, Badge, Card, ConfirmDialog, EmptyState, ErrorBanner, Field, Modal, PageHeader, SearchInput, Segmented, Spinner, useToast } from '../components/ui.jsx';

const randomPassword = () => {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: 10 }, () => chars[Math.floor(Math.random() * chars.length)]).join('') + '@1';
};

export default function Engineers() {
  const toast = useToast();
  const { data, error, loading, reload, setData } = useAsync(() => Promise.all([api.get('/engineers'), api.get('/projects')]), []);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('all');
  const [editing, setEditing] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [secret, setSecret] = useState(null);
  const [busy, setBusy] = useState(false);
  useRealtime('user:pending', () => reload({ silent: true }));
  useRealtime('user:reset', () => reload({ silent: true }));
  useRealtime('user:reset-done', () => reload({ silent: true }));
  useRealtime('presence', (p) => setData((d) => d && [d[0].map((e) => (String(e._id) === String(p.userId) ? { ...e, online: p.online } : e)), d[1]]));

  const [engineers, projects] = data || [[], []];
  const stateOf = (e) => (e.pendingApproval ? 'pending' : e.active ? 'active' : 'inactive');
  const shown = useMemo(() => engineers.filter((e) => (status === 'all' || stateOf(e) === status)
    && `${e.name} ${e.email} ${e.phone || ''}`.toLowerCase().includes(q.toLowerCase())), [engineers, q, status]);

  const doDelete = async () => {
    setBusy(true);
    try {
      await api.del(`/engineers/${confirm.engineer._id}`);
      toast(confirm.reject ? `Sign-up from ${confirm.engineer.name} rejected` : `${confirm.engineer.name} was removed`);
      setConfirm(null);
      reload({ silent: true });
    } catch (e) { toast(e.message, { type: 'error' }); } finally { setBusy(false); }
  };
  const resetPassword = async (e) => {
    try {
      const r = await api.post(`/engineers/${e._id}/reset-password`);
      setSecret({ name: e.name, email: e.email, password: r.tempPassword, title: 'Password reset' });
    } catch (err) { toast(err.message, { type: 'error' }); }
  };
  // forgot password: a one-time code the engineer enters on the sign-in page with a new password
  const giveCode = async (e) => {
    try {
      const r = await api.post(`/engineers/${e._id}/reset-code`);
      setSecret({ name: e.name, email: e.email, code: r.code, minutes: r.minutes, title: 'Password reset code' });
      reload({ silent: true });
    } catch (err) { toast(err.message, { type: 'error' }); }
  };
  const approve = async (e) => {
    try {
      await api.post(`/engineers/${e._id}/approve`);
      toast(`${e.name} approved. They can sign in now.`);
      reload({ silent: true });
    } catch (err) { toast(err.message, { type: 'error' }); }
  };
  const toggleActive = async (e) => {
    try {
      await api.patch(`/engineers/${e._id}`, { active: !e.active });
      toast(e.active ? `${e.name} deactivated` : `${e.name} activated`);
      reload({ silent: true });
    } catch (err) { toast(err.message, { type: 'error' }); }
  };

  return (
    <>
      <PageHeader title="Engineers" subtitle="Add site engineers, assign projects and manage their sign-in."
        actions={<button className="btn btn-primary" onClick={() => setEditing({})}><FiPlus /> Add engineer</button>} />
      <ErrorBanner error={error} onRetry={reload} />
      <Card padded={false}>
        <div className="toolbar">
          <Segmented value={status} onChange={setStatus} options={[
            { value: 'all', label: 'All', count: engineers.length },
            { value: 'pending', label: 'Pending approval', count: engineers.filter((e) => stateOf(e) === 'pending').length },
            { value: 'active', label: 'Active', count: engineers.filter((e) => stateOf(e) === 'active').length },
            { value: 'inactive', label: 'Inactive', count: engineers.filter((e) => stateOf(e) === 'inactive').length },
          ]} />
          <SearchInput value={q} onChange={setQ} placeholder="Search name, email or phone" />
        </div>
        {loading && !data ? <Spinner /> : shown.length === 0 ? (
          <EmptyState icon={FiUsers} title={engineers.length ? 'No engineers match' : 'No engineers yet'} text={engineers.length ? undefined : 'Add your first site engineer.'}
            action={!engineers.length && <button className="btn btn-primary btn-sm" onClick={() => setEditing({})}>Add engineer</button>} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Engineer</th><th>Phone</th><th>Shift</th><th>Projects</th><th>Last call</th><th>Status</th><th className="right">Actions</th></tr></thead>
              <tbody>
                {shown.map((e) => (
                  <tr key={e._id} className={!e.active && !e.pendingApproval ? 'is-muted' : ''}>
                    <td>
                      <span className="person">
                        <Avatar name={e.name} size={36} online={e.online} />
                        <span><strong>{e.name}</strong><span className="cell-sub">{e.email}</span></span>
                      </span>
                    </td>
                    <td className="nowrap">{e.phone || '—'}</td>
                    <td className="nowrap">
                      {e.shift ? <Badge label={e.shift === 'night' ? 'Night shift' : 'Day shift'} tone={e.shift === 'night' ? 'info' : 'neutral'} /> : <span className="muted">Not set</span>}
                      {(e.shiftPartners || []).length > 0 && <div className="cell-sub">with {e.shiftPartners.map((x) => x.name).join(', ')}</div>}
                    </td>
                    <td>{e.projects?.length ? e.projects.map((p) => <span key={p._id} className="tag">{p.name}</span>) : <span className="muted">None</span>}</td>
                    <td className="nowrap">{e.stats?.lastCallAt ? relTime(e.stats.lastCallAt) : <span className="muted">Never</span>}{e.stats?.activeCalls > 0 && <div className="cell-sub accent-text">{e.stats.activeCalls} in progress</div>}</td>
                    <td>
                      {e.pendingApproval
                        ? <Badge value="pending" label="Pending approval" tone="warning" />
                        : <button className="badge-btn" onClick={() => toggleActive(e)} title={e.active ? 'Click to deactivate' : 'Click to activate'}>{e.active ? <Badge value="on_track" label="Active" /> : <Badge value="inactive" />}</button>}
                      {e.resetRequestedAt && <div className="cell-sub"><Badge value="pending" label="Forgot password" tone="warning" /></div>}
                    </td>
                    {e.pendingApproval ? (
                      <td className="row-actions">
                        <button className="btn btn-primary btn-sm" onClick={() => approve(e)}><FiCheck /> Approve</button>
                        <button className="btn btn-secondary btn-sm" onClick={() => setConfirm({ engineer: e, reject: true })}><FiX /> Reject</button>
                      </td>
                    ) : (
                    <td className="row-actions">
                      {e.resetRequestedAt && <button className="btn btn-primary btn-sm" onClick={() => giveCode(e)} title={`${e.name} asked for a reset code`}><FiKey /> Give reset code</button>}
                      <Link className="icon-btn" to={`/messages/${e._id}`} title="Message" aria-label={`Message ${e.name}`}><FiMessageSquare /></Link>
                      <button className="icon-btn" onClick={() => setEditing(e)} title="Edit" aria-label={`Edit ${e.name}`}><FiEdit2 /></button>
                      <button className="icon-btn" onClick={() => resetPassword(e)} title="Reset password" aria-label={`Reset password for ${e.name}`}><FiKey /></button>
                      <button className="icon-btn danger" onClick={() => setConfirm({ engineer: e })} title="Delete" aria-label={`Delete ${e.name}`}><FiTrash2 /></button>
                    </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {editing && <EngineerModal key={editing._id || 'new'} engineer={editing} projects={projects} engineers={engineers} onClose={() => setEditing(null)}
        onSaved={(res) => { setEditing(null); reload({ silent: true }); if (res?.warning) toast(res.warning, { type: 'error' }); if (res?.tempPassword) setSecret({ ...res.engineer, password: res.tempPassword, title: 'Engineer added' }); }} />}

      <ConfirmDialog open={!!confirm} danger busy={busy} confirmLabel={confirm?.reject ? 'Reject sign-up' : 'Delete engineer'}
        title={confirm?.reject ? `Reject ${confirm?.engineer.name}'s sign-up?` : `Delete ${confirm?.engineer.name}?`}
        message={confirm?.reject ? 'The account request is removed. They can register again with the same email if needed.' : 'They will no longer be able to sign in or receive site calls. Their past site calls, records, reports and messages stay in the history.'}
        onClose={() => setConfirm(null)} onConfirm={doDelete} />

      <Modal open={!!secret} title={secret?.title} onClose={() => setSecret(null)} width={460}
        footer={<button className="btn btn-primary" onClick={() => setSecret(null)}>Done</button>}>
        {secret?.code ? (
          <>
            <p>Tell <strong>{secret.name}</strong> this code (call or message). On the sign-in page they choose <strong>Forgot password? → I already have a code</strong>, enter it with a new password. It works once, for {secret.minutes} minutes, and is shown only now.</p>
            <div className="credential">
              <div><span className="muted small">Email</span><code>{secret.email}</code></div>
              <div><span className="muted small">Reset code</span><code className="reset-code">{secret.code}</code></div>
              <button className="btn btn-secondary btn-sm" onClick={() => navigator.clipboard?.writeText(`Your Site password reset code: ${secret.code} (valid ${secret.minutes} minutes)`).then(() => toast('Copied')).catch(() => toast('Copy is not available here; please note it down', { type: 'info' }))}><FiCopy /> Copy</button>
            </div>
          </>
        ) : secret && (
          <>
            <p>Share these sign-in details with <strong>{secret.name}</strong>. The password is shown only once.</p>
            <div className="credential">
              <div><span className="muted small">Email</span><code>{secret.email}</code></div>
              <div><span className="muted small">Temporary password</span><code>{secret.password}</code></div>
              <button className="btn btn-secondary btn-sm" onClick={() => navigator.clipboard?.writeText(`Email: ${secret.email}\nPassword: ${secret.password}`).then(() => toast('Copied')).catch(() => toast('Copy is not available here; please note it down', { type: 'info' }))}><FiCopy /> Copy</button>
            </div>
          </>
        )}
      </Modal>
    </>
  );
}

const SHIFT_HINT = {
  day: 'Asked in the evening what the crew got done (6 pm by default, on the project page).',
  night: 'Asked the next morning what the night crew got done (9 am by default).',
  '': 'Asked only after giving labour: day or night from the time of the labour report.',
};

function EngineerModal({ engineer, projects, engineers = [], onClose, onSaved }) {
  const toast = useToast();
  const isNew = !engineer._id;
  const [f, setF] = useState({
    name: engineer.name || '', email: engineer.email || '', phone: engineer.phone || '', designation: engineer.designation || 'Site Engineer',
    language: engineer.language || 'english', password: '',
    projects: engineer._id ? (engineer.projects || []).map((p) => p._id || p) : projects.length === 1 ? [projects[0]._id] : [],
    shift: engineer._id ? engineer.shift || '' : 'day',
    shiftPartners: (engineer.shiftPartners || []).map((p) => String(p._id || p)),
  });
  // engineers who can be on the other shift (not this one, active, not on the same shift)
  const others = engineers.filter((e) => String(e._id) !== String(engineer._id) && !e.pendingApproval && e.active !== false && (!e.shift || !f.shift || e.shift !== f.shift));
  const setShift = (e) => {
    const v = e.target.value;
    setF((x) => ({ ...x, shift: v, shiftPartners: v ? x.shiftPartners.filter((id) => engineers.find((o) => String(o._id) === id)?.shift !== v) : [] }));
  };
  const togglePartner = (id) => setF((x) => ({ ...x, shiftPartners: x.shiftPartners.includes(id) ? x.shiftPartners.filter((y) => y !== id) : [...x.shiftPartners, id] }));
  const otherShift = f.shift === 'night' ? 'day' : 'night';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => { const v = e.target.value; setF((x) => ({ ...x, [k]: v })); };
  const toggleProject = (id) => setF((x) => ({ ...x, projects: x.projects.includes(id) ? x.projects.filter((y) => y !== id) : [...x.projects, id] }));

  const save = async (e) => {
    e?.preventDefault();
    setBusy(true); setError(null);
    const { password, ...rest } = f;
    try {
      if (isNew) {
        const res = await api.post('/engineers', { ...rest, ...(password ? { password } : {}) });
        toast(`${f.name} added`);
        onSaved({ ...res, tempPassword: res.tempPassword || password });
      } else {
        await api.patch(`/engineers/${engineer._id}`, rest);
        toast('Changes saved');
        onSaved(null);
      }
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <Modal open title={isNew ? 'Add engineer' : `Edit ${engineer.name}`} onClose={onClose} width={600}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy || !f.name.trim() || !f.email.trim()}>{busy ? 'Saving…' : isNew ? 'Add engineer' : 'Save changes'}</button></>}>
      <ErrorBanner error={error} />
      <form className="form-grid" onSubmit={save}>
        <Field label="Full name"><input required value={f.name} onChange={set('name')} placeholder="Rahul Sharma" /></Field>
        <Field label="Designation"><input value={f.designation} onChange={set('designation')} /></Field>
        <Field label="Email (used to sign in)"><input type="email" required value={f.email} onChange={set('email')} placeholder="name@company.com" /></Field>
        <Field label="WhatsApp number" hint="Messages and site calls go to this number on WhatsApp."><input type="tel" value={f.phone} onChange={set('phone')} placeholder="+91 98xxx xxxxx" /></Field>
        <Field label="Conversation language" full hint="Hinglish and Hindi questions are phrased by the Claude API (key on the server); without it questions stay in English. Answers are understood in all three.">
          <select value={f.language} onChange={set('language')}><option value="english">English</option><option value="hinglish">Hinglish</option><option value="hindi">Hindi (हिन्दी)</option></select>
        </Field>
        <Field label="Working shift" full hint={SHIFT_HINT[f.shift]}>
          <select value={f.shift} onChange={setShift}>
            <option value="day">Day shift</option>
            <option value="night">Night shift</option>
            <option value="">Not set</option>
          </select>
        </Field>
        {f.shift && (
          <div className="field field-full">
            <span className="field-label">Same building and work as (the {otherShift} shift engineer)</span>
            <span className="field-hint">Two engineers on one building and work, in two shifts: the AI asks both about the same activities — the day engineer in the evening, the night engineer the next morning — and adds both shifts up for the 24-hour productivity.</span>
            <div className="partner-pick">
              {f.shiftPartners.map((id) => {
                const e = engineers.find((x) => String(x._id) === id);
                return (
                  <span key={id} className="partner-chip">
                    {e?.name || 'Engineer'}
                    <button type="button" onClick={() => togglePartner(id)} aria-label={`Remove ${e?.name || 'engineer'}`} title="Remove">×</button>
                  </span>
                );
              })}
              {others.some((e) => !f.shiftPartners.includes(String(e._id))) ? (
                <select value="" onChange={(e) => e.target.value && togglePartner(e.target.value)} aria-label="Add the engineer of the other shift">
                  <option value="">{f.shiftPartners.length ? 'Add another…' : `Choose the ${otherShift} shift engineer…`}</option>
                  {others.filter((e) => !f.shiftPartners.includes(String(e._id))).map((e) => (
                    <option key={e._id} value={String(e._id)}>{e.name}{e.shift ? ` (${e.shift} shift)` : ''}</option>
                  ))}
                </select>
              ) : !f.shiftPartners.length && <span className="muted">No engineer on the {otherShift} shift yet.</span>}
            </div>
          </div>
        )}
        <div className="field field-full">
          <span className="field-label">Assigned projects</span>
          <div className="check-grid">
            {projects.map((p) => (
              <label key={p._id} className={`check-card ${f.projects.includes(p._id) ? 'checked' : ''}`}>
                <input type="checkbox" checked={f.projects.includes(p._id)} onChange={() => toggleProject(p._id)} />
                <span>{p.name}</span>
              </label>
            ))}
            {projects.length === 0 && <span className="muted">No projects yet.</span>}
          </div>
        </div>
        {isNew && (
          <Field label="Password" full hint="Leave empty to generate a temporary password automatically.">
            <span className="input-with-btn">
              <input value={f.password} onChange={set('password')} placeholder="Minimum 8 characters" minLength={8} />
              <button type="button" className="icon-btn" onClick={() => setF((x) => ({ ...x, password: randomPassword() }))} title="Generate" aria-label="Generate password"><FiRefreshCw /></button>
            </span>
          </Field>
        )}
      </form>
    </Modal>
  );
}
