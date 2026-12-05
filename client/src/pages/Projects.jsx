import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiPlus, FiMapPin, FiLayers, FiFolder, FiEdit2, FiTrash2 } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useAsync } from '../lib/useAsync.js';
import { relTime } from '../lib/format.js';
import { EmptyState, ErrorBanner, Field, Modal, PageHeader, ProgressBar, SearchInput, Spinner, useToast } from '../components/ui.jsx';

export default function Projects() {
  const { isAdmin } = useAuth();
  const { data, error, loading, reload } = useAsync(() => Promise.all([api.get('/projects'), api.get('/projects/stats')]), []);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null); // null | {} (new) | project
  const [projects, stats] = data || [[], {}];
  const shown = useMemo(() => projects.filter((p) => `${p.name} ${p.code} ${p.client} ${p.location}`.toLowerCase().includes(q.toLowerCase())), [projects, q]);

  return (
    <>
      <PageHeader title="Projects" subtitle={`${projects.length} project${projects.length === 1 ? '' : 's'}`}
        actions={<>
          <SearchInput value={q} onChange={setQ} placeholder="Search projects" />
          {isAdmin && <button className="btn btn-primary" onClick={() => setEditing({})}><FiPlus /> New project</button>}
        </>} />
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? <Spinner /> : shown.length === 0 ? (
        <EmptyState icon={FiFolder} title={q ? 'No matching projects' : 'No projects yet'} text={isAdmin && !q ? 'Create a project with its buildings and floors to start site calls.' : undefined}
          action={isAdmin && !q && <button className="btn btn-primary" onClick={() => setEditing({})}>Create project</button>} />
      ) : (
        <div className="project-grid">
          {shown.map((p) => {
            const s = stats[p._id] || {};
            const floors = p.buildings.reduce((n, b) => n + b.floors.length, 0);
            return (
              <article key={p._id} className="project-card">
                <Link to={`/projects/${p._id}`} className="project-card-link" aria-label={`Open ${p.name}`} />
                <div className="project-card-top">
                  <span className="project-code">{p.code || 'Project'}</span>
                  {isAdmin && <button className="icon-btn" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}><FiEdit2 /></button>}
                </div>
                <h3>{p.name}</h3>
                <div className="project-meta">
                  {p.location && <span><FiMapPin /> {p.location}</span>}
                  <span><FiLayers /> {p.buildings.length} buildings · {floors} floors</span>
                </div>
                <div className="project-progress">
                  <span className="muted small">Average progress</span>
                  <ProgressBar value={s.avgProgress || 0} />
                </div>
                <div className="project-stats">
                  <div><strong className={s.openItems ? 'warning-text' : ''}>{s.openItems || 0}</strong><span>Open issues</span></div>
                  <div><strong className={s.atRisk ? 'danger-text' : ''}>{s.atRisk || 0}</strong><span>At risk</span></div>
                  <div><strong>{s.lastCallAt ? relTime(s.lastCallAt) : '—'}</strong><span>Last call</span></div>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {editing && <ProjectFormModal key={editing._id || 'new'} project={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload({ silent: true }); }} />}
    </>
  );
}

export function ProjectFormModal({ project, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !project._id;
  const [f, setF] = useState(() => ({
    name: project.name || '', code: project.code || '', client: project.client || '', location: project.location || '',
    buildings: (project.buildings?.length ? project.buildings : [{ name: '', floors: [] }]).map(fromBuilding),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const set = (k) => (e) => { const v = e.target.value; setF((x) => ({ ...x, [k]: v })); };
  const setB = (i, k, v) => setF((x) => ({ ...x, buildings: x.buildings.map((b, j) => (j === i ? { ...b, [k]: v } : b)) }));
  const save = async (e) => {
    e?.preventDefault();
    const buildings = f.buildings.filter((b) => b.name.trim()).map((b) => ({
      name: b.name.trim(), floors: floorsOf(b),
      ...(b.custom ? {} : { basements: Number(b.basements) || 0, ground: Boolean(b.ground), upperFloors: Number(b.upperFloors) || 0, terrace: Boolean(b.terrace) }),
    }));
    if (!buildings.length) return setError(new Error('Add at least one building with its floors'));
    const noFloors = buildings.find((b) => !b.floors.length);
    if (noFloors) return setError(new Error(`${noFloors.name}: enter how many floors it has`));
    const names = buildings.map((b) => b.name.toLowerCase());
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) return setError(new Error(`"${buildings[names.indexOf(dup)].name}" is entered twice — enter each building once, with all its floors`));
    setBusy(true); setError(null);
    try {
      const body = { name: f.name, code: f.code, client: f.client, location: f.location, buildings };
      if (isNew) await api.post('/projects', body); else await api.patch(`/projects/${project._id}`, body);
      toast(isNew ? 'Project created' : 'Project updated');
      onSaved();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <Modal open title={isNew ? 'New project' : `Edit ${project.name}`} onClose={onClose} width={640}
      footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={save} disabled={busy || !f.name.trim()}>{busy ? 'Saving…' : isNew ? 'Create project' : 'Save changes'}</button>
      </>}>
      <ErrorBanner error={error} />
      <form className="form-grid" onSubmit={save}>
        <Field label="Project name" full><input required value={f.name} onChange={set('name')} placeholder="Medical College" /></Field>
        <Field label="Code"><input value={f.code} onChange={set('code')} placeholder="MC-01" /></Field>
        <Field label="Client"><input value={f.client} onChange={set('client')} /></Field>
        <Field label="Location" full><input value={f.location} onChange={set('location')} placeholder="City / site address" /></Field>
        <div className="field-full">
          <div className="field-label">Buildings and floors</div>
          <p className="muted small" style={{ margin: '0 0 8px' }}>Enter each building <strong>once</strong> with how many floors it has. Engineers are assigned floor-wise and work-wise on the project page.</p>
          <div className="building-rows">
            {f.buildings.map((b, i) => (
              <div key={i} className="building-row">
                <div className="building-row-head">
                  <input aria-label="Building name" placeholder="Building (e.g. Hospital 1A)" value={b.name} onChange={(e) => setB(i, 'name', e.target.value)} />
                  <button type="button" className="icon-btn" aria-label="Remove building" disabled={f.buildings.length === 1} onClick={() => setF({ ...f, buildings: f.buildings.filter((_, j) => j !== i) })}><FiTrash2 /></button>
                </div>
                {!b.custom ? (
                  <div className="floor-gen">
                    <label>Basements <input type="number" min="0" max="10" value={b.basements} onChange={(e) => setB(i, 'basements', e.target.value)} /></label>
                    <label className="check"><input type="checkbox" checked={b.ground} onChange={(e) => setB(i, 'ground', e.target.checked)} /> Ground floor</label>
                    <label>Floors above ground <input type="number" min="0" max="200" value={b.upperFloors} onChange={(e) => setB(i, 'upperFloors', e.target.value)} /></label>
                    <label className="check"><input type="checkbox" checked={b.terrace} onChange={(e) => setB(i, 'terrace', e.target.checked)} /> Terrace</label>
                  </div>
                ) : (
                  <textarea rows={2} aria-label="Floor names" placeholder="Floor names, comma separated" value={b.floors} onChange={(e) => setB(i, 'floors', e.target.value)} />
                )}
                <div className="floor-preview">
                  <span className="muted small">{floorsOf(b).length} floor{floorsOf(b).length === 1 ? '' : 's'}: </span>
                  <span className="small">{floorsOf(b).length > 8 ? `${floorsOf(b).slice(0, 3).join(', ')} … ${floorsOf(b).slice(-2).join(', ')}` : floorsOf(b).join(', ') || '—'}</span>
                  <button type="button" className="link small" onClick={() => setB(i, 'custom', !b.custom) || (!b.custom && setB(i, 'floors', floorsOf(b).join(', ')))}>{b.custom ? 'Use floor counts' : 'Edit floor names'}</button>
                </div>
              </div>
            ))}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setF({ ...f, buildings: [...f.buildings, fromBuilding({ name: '', floors: [] })] })}><FiPlus /> Add building</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- floors from counts: Basement 2, Basement 1, Ground Floor, 1st Floor … Terrace ---------- */
const ordinal = (n) => `${n}${(n % 100 >= 11 && n % 100 <= 13) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'} Floor`;
export function generateFloors({ basements = 0, ground = true, upperFloors = 0, terrace = false }) {
  const b = Math.max(0, Math.min(10, Number(basements) || 0));
  const u = Math.max(0, Math.min(200, Number(upperFloors) || 0));
  const out = [];
  for (let i = b; i >= 1; i -= 1) out.push(b === 1 ? 'Basement' : `Basement ${i}`);
  if (ground) out.push('Ground Floor');
  for (let i = 1; i <= u; i += 1) out.push(ordinal(i));
  if (terrace) out.push('Terrace');
  return out;
}
const floorsOf = (b) => (b.custom ? String(b.floors || '').split(',').map((x) => x.trim()).filter(Boolean) : generateFloors(b));
function fromBuilding(b) {
  const floors = b.floors || [];
  if (b.upperFloors != null || b.basements != null) {
    const gen = generateFloors(b);
    const same = gen.length === floors.length && gen.every((x, i) => x === floors[i]);
    return { name: b.name, basements: b.basements || 0, ground: b.ground !== false, upperFloors: b.upperFloors || 0, terrace: Boolean(b.terrace), custom: !same && floors.length > 0, floors: floors.join(', ') };
  }
  if (!floors.length) return { name: b.name, basements: 0, ground: true, upperFloors: 0, terrace: false, custom: false, floors: '' };
  // an existing building without counts: try to read them from its floor names, else keep the names
  const basements = floors.filter((x) => /basement/i.test(x)).length;
  const ground = floors.some((x) => /ground/i.test(x));
  const terrace = floors.some((x) => /terrace/i.test(x));
  const upperFloors = floors.filter((x) => /^\d+(st|nd|rd|th) floor$/i.test(x)).length;
  const gen = generateFloors({ basements, ground, upperFloors, terrace });
  const same = gen.length === floors.length && gen.every((x, i) => x === floors[i]);
  return { name: b.name, basements, ground, upperFloors, terrace, custom: !same, floors: floors.join(', ') };
}
