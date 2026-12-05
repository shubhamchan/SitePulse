import { useEffect, useMemo, useState } from 'react';
import { FiPlus, FiTrash2, FiUsers, FiX, FiLayers } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { Card, ErrorBanner, useToast } from './ui.jsx';

const norm = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
const blank = () => ({ engineer: '', floors: [], works: [], dailyReport: false, discipline: '' });

/**
 * Who works where in one building: an engineer per floor(s) and per work.
 * Floors empty = all floors, works empty = all work. New activities, AI rounds and the daily site report follow it.
 */
export default function BuildingTeam({ projectId, building, isAdmin, onChanged }) {
  const toast = useToast();
  const [team, setTeam] = useState(null);
  const [engineers, setEngineers] = useState([]);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [workText, setWorkText] = useState({});

  const load = () => api.get(`/projects/${projectId}/team`).then((t) => { setTeam(t); setError(null); }).catch(setError);
  useEffect(() => { load(); if (isAdmin) api.get('/engineers?status=active').then(setEngineers).catch(() => {}); }, [projectId, isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  const entry = useMemo(() => team?.buildings.find((b) => norm(b.name) === norm(building)) || null, [team, building]);
  const perFloorEntries = useMemo(() => (team ? team.buildings.filter((b) => norm(b.name) !== norm(building) && norm(b.name).startsWith(`${norm(building)} `)) : []), [team, building]);
  useEffect(() => { setRows(null); }, [building]);

  if (error) return <ErrorBanner error={error} onRetry={load} />;
  if (!team) return null;

  if (!entry) {
    if (!isAdmin || !perFloorEntries.length) return null;
    const merge = async () => {
      setBusy(true);
      try {
        const r = await api.post(`/projects/${projectId}/buildings/${encodeURIComponent(perFloorEntries[0].name)}/merge-floors`, {});
        toast(`${r.building} is now one building with ${r.floors.length} floors`);
        await load(); onChanged?.();
      } catch (e) { setError(e); } finally { setBusy(false); }
    };
    return (
      <div className="team-merge">
        <FiLayers />
        <div><strong>{building} is entered once per floor ({perFloorEntries.length} entries).</strong> Make it one building with these floors — activities and action items keep their floor.</div>
        <button className="btn btn-primary btn-sm" onClick={merge} disabled={busy}>{busy ? 'Combining…' : 'Make it one building'}</button>
      </div>
    );
  }

  const editing = rows !== null;
  const list = editing ? rows : entry.assignments.map((a) => ({ engineer: a.engineer?._id || a.engineer, name: a.engineer?.name, floors: a.floors || [], works: a.works || [], dailyReport: a.dailyReport, discipline: a.discipline || '', floorsLabel: a.floorsLabel, kind: a.kind, asks: a.asks }));
  const setRow = (i, k, v) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const addWork = (i) => {
    const v = String(workText[i] || '').trim();
    if (!v) return;
    setRow(i, 'works', [...new Set([...rows[i].works, ...v.split(',').map((x) => x.trim()).filter(Boolean)])]);
    setWorkText((w) => ({ ...w, [i]: '' }));
  };

  const save = async (apply) => {
    if (rows.some((r) => !r.engineer)) return setError(new Error('Choose an engineer for every row (or remove the empty row)'));
    setBusy(true); setError(null);
    try {
      const r = await api.put(`/projects/${projectId}/buildings/${encodeURIComponent(entry.name)}/assignments`, { assignments: rows.map(({ engineer, floors, works, dailyReport, discipline }) => ({ engineer, floors, works, dailyReport, discipline })), ...(apply ? { apply } : {}) });
      toast(r.applied ? `Saved · ${r.applied.changed} activit${r.applied.changed === 1 ? 'y' : 'ies'} got their engineer` : 'Engineers saved');
      setRows(null); await load(); onChanged?.();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const applyNow = async (mode) => {
    setBusy(true);
    try {
      const r = await api.post(`/projects/${projectId}/buildings/${encodeURIComponent(entry.name)}/apply-assignments`, { mode });
      toast(`${r.changed} activit${r.changed === 1 ? 'y' : 'ies'} updated`);
      await load(); onChanged?.();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const worksOf = (r) => (r.works.length ? r.works.join(', ') : 'All work');
  const floorsText = (r) => (r.floors.length ? r.floorsLabel || r.floors.join(', ') : 'All floors');

  return (
    <Card title={<span><FiUsers /> Engineers on {entry.name}</span>} className="team-card"
      actions={isAdmin && !editing && <>
        {entry.unassigned > 0 && entry.assignments.length > 0 && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => applyNow('empty')}>Assign {entry.unassigned} activit{entry.unassigned === 1 ? 'y' : 'ies'} without engineer</button>}
        <button className="btn btn-secondary btn-sm" onClick={() => setRows(list.map((x) => ({ ...x })).concat(list.length ? [] : [blank()]))}>{list.length ? 'Edit' : 'Assign engineers'}</button>
      </>}>
      {error && <ErrorBanner error={error} />}
      {!editing && (list.length === 0 ? (
        <p className="muted small" style={{ margin: 0 }}>No engineers assigned yet. Assign them floor-wise and work-wise — new activities, AI rounds and the daily site report then go to the right engineer automatically.{entry.activities ? ` ${entry.unassigned} of ${entry.activities} activities have no engineer.` : ''}</p>
      ) : (
        <div className="team-list">
          {list.map((r, i) => (
            <div key={i} className="team-line">
              <strong>{r.name}</strong>
              <span>{floorsText(r)}</span>
              <span className="muted">{worksOf(r)}</span>
              <span>{r.dailyReport && <span className="badge badge-info">Daily site report</span>}</span>
              {r.asks && <div className="team-asks small muted"><strong>{r.kind}</strong> — asked: {r.asks}</div>}
            </div>
          ))}
          <p className="muted small" style={{ margin: '6px 0 0' }}>{entry.activities ? `${entry.activities} activit${entry.activities === 1 ? 'y' : 'ies'} · ${entry.unassigned ? `${entry.unassigned} without engineer` : 'all have an engineer'}.` : 'No activities yet — new ones get their engineer from these rules.'} The most specific rule wins: an engineer for a work (e.g. HVAC) comes before “all work on these floors”.</p>
        </div>
      ))}
      {!editing && entry.floorWork?.length > 0 && (
        <div className="team-reporters">
          <div className="team-sub">Productivity — asked floor by floor</div>
          {entry.floorWork.map((r) => (
            <div key={r.engineer._id} className="team-reporter small">
              <strong>{r.engineer.name}</strong>{r.main ? ' (building engineer)' : ''}:{' '}
              {r.open.length ? r.open.map((f) => `${f.floor} (${f.activities.join(', ')})`).join(' · ') : <span className="muted">nothing open</span>}
              {r.complete.length > 0 && <span className="muted"> — complete, not asked any more: {r.complete.join(', ')}</span>}
            </div>
          ))}
          <p className="muted small" style={{ margin: '4px 0 0' }}>The AI asks how much work was done on each floor, floor by floor. When all the work on a floor is complete (100%), that floor is not asked about any more from the next day. Manpower, P&amp;M, quality and safety stay for the building as a whole.</p>
        </div>
      )}
      {editing && (
        <div className="team-edit">
          {rows.map((r, i) => (
            <div key={i} className="team-row">
              <div className="team-row-head">
                <select aria-label="Engineer" value={r.engineer} onChange={(e) => setRow(i, 'engineer', e.target.value)}>
                  <option value="">Choose engineer…</option>
                  {engineers.map((e) => <option key={e._id} value={e._id}>{e.name}{e.phone ? ` · ${e.phone}` : ''}</option>)}
                  {r.engineer && !engineers.some((e) => e._id === r.engineer) && <option value={r.engineer}>{r.name || 'Engineer'}</option>}
                </select>
                <select aria-label="Kind of work" className="kind-select" value={r.discipline || ''} onChange={(e) => setRow(i, 'discipline', e.target.value)} title="What the daily site report asks this engineer">
                  <option value="">Questions: from the work</option>
                  {(team.kinds || []).map((k) => <option key={k.key} value={k.key}>Questions: {k.label}</option>)}
                  <option value="all">Questions: all (piles, concrete, slab …)</option>
                </select>
                <label className="check small"><input type="checkbox" checked={r.dailyReport} onChange={(e) => setRow(i, 'dailyReport', e.target.checked)} /> Gives the daily site report for these floors</label>
                <button type="button" className="icon-btn" aria-label="Remove row" onClick={() => setRows(rows.filter((_, j) => j !== i))}><FiTrash2 /></button>
              </div>
              <div className="team-sub">Floors <span className="muted small">(none chosen = all floors)</span></div>
              <div className="floor-chips tight">
                {entry.floors.map((f) => <button type="button" key={f} className={`chip ${r.floors.includes(f) ? 'chip-on' : ''}`} onClick={() => setRow(i, 'floors', toggle(r.floors, f))}>{f}</button>)}
              </div>
              <div className="team-sub">Work <span className="muted small">(none chosen = all work)</span></div>
              <div className="floor-chips tight">
                {r.works.map((w) => <span key={w} className="chip chip-on">{w} <button type="button" aria-label={`Remove ${w}`} className="chip-x" onClick={() => setRow(i, 'works', r.works.filter((x) => x !== w))}><FiX /></button></span>)}
                <input list={`works-${i}`} className="work-input" placeholder="Add work (e.g. Brickwork, HVAC)" value={workText[i] || ''} onChange={(e) => setWorkText((w) => ({ ...w, [i]: e.target.value }))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addWork(i); } }} />
                <datalist id={`works-${i}`}>{team.works.filter((w) => !r.works.includes(w)).map((w) => <option key={w} value={w} />)}</datalist>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => addWork(i)}>Add</button>
              </div>
            </div>
          ))}
          <p className="muted small" style={{ margin: 0 }}>The daily site report asks each engineer by their work: a PHE, HVAC, electrical or finishing engineer is not asked about piles or concrete — labour, P&amp;M and procurement are about their work, safety is the same for everyone. Their work's progress is asked first.</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRows([...rows, blank()])}><FiPlus /> Add engineer</button>
          <div className="team-actions">
            <button className="btn btn-secondary btn-sm" onClick={() => { setRows(null); setError(null); }} disabled={busy}>Cancel</button>
            <button className="btn btn-secondary btn-sm" onClick={() => save('empty')} disabled={busy}>Save + give activities without engineer</button>
            <button className="btn btn-secondary btn-sm" onClick={() => save('all')} disabled={busy}>Save + re-assign all activities</button>
            <button className="btn btn-primary btn-sm" onClick={() => save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      )}
    </Card>
  );
}
