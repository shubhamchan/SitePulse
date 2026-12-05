/* Add several activities at once (e.g. HVAC, plumbing and wiring on floors 1–9), most measured in % complete. */
import { useEffect, useMemo, useState } from 'react';
import { FiPlus, FiTrash2 } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { ErrorBanner, Field, Modal, useToast } from './ui.jsx';

const yesterdayKey = () => new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const todayKey = () => new Date().toISOString().slice(0, 10);

export default function BulkActivityModal({ project, buildings, defaultBuilding, defaultFloor, onClose, onSaved }) {
  const toast = useToast();
  const [presets, setPresets] = useState([]);
  const [engineers, setEngineers] = useState([]);
  const [building, setBuilding] = useState(defaultBuilding || buildings[0]?.name || '');
  const floorsOf = (b) => buildings.find((x) => x.name === b)?.floors || [];
  const [floors, setFloors] = useState(defaultFloor ? [defaultFloor] : []);
  const [rows, setRows] = useState([]); // { activity, measure, progress, quantity, unit, completedQuantity, dailyTarget }
  const [common, setCommon] = useState({ plannedStart: '', plannedDate: '', responsibleEngineer: '', responsiblePerson: '', progressAsOf: yesterdayKey() });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  useEffect(() => { api.get('/activities/types').then(setPresets).catch(() => {}); api.get('/engineers?status=active').then(setEngineers).catch(() => {}); }, []);
  const picked = (name) => rows.some((r) => r.activity === name);
  const toggle = (p) => setRows((rs) => (picked(p.name) ? rs.filter((r) => r.activity !== p.name) : [...rs, { activity: p.name, measure: p.measure, progress: 0, quantity: '', unit: p.unit || '', completedQuantity: '', dailyTarget: '', preset: true }]));
  const setRow = (i, k, v) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const count = rows.filter((r) => r.activity.trim()).length * Math.max(1, floors.length);
  const allFloors = floorsOf(building);
  const toggleFloor = (fl) => setFloors((fs) => (fs.includes(fl) ? fs.filter((x) => x !== fl) : [...fs, fl]));
  const invalid = useMemo(() => rows.find((r) => r.activity.trim() && r.measure === 'quantity' && (!(Number(r.quantity) > 0) || !String(r.unit).trim())), [rows]);

  const save = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      const items = rows.filter((r) => r.activity.trim()).map((r) => (r.measure === 'quantity'
        ? { activity: r.activity.trim(), measure: 'quantity', quantity: r.quantity, unit: String(r.unit).trim(), completedQuantity: r.completedQuantity === '' ? 0 : r.completedQuantity, dailyTarget: r.dailyTarget }
        : { activity: r.activity.trim(), measure: 'percent', progress: r.progress === '' ? 0 : r.progress }));
      const r = await api.post('/activities/bulk', { project, building, floors, items, ...common, plannedStart: common.plannedStart || null, plannedDate: common.plannedDate || null, responsibleEngineer: common.responsibleEngineer || null });
      setResult(r);
      toast(`${r.created.length} activit${r.created.length === 1 ? 'y' : 'ies'} added${r.skipped.length ? ` · ${r.skipped.length} skipped` : ''}`, { type: 'success' });
      if (!r.skipped.length) onSaved();
    } catch (e) { setError(e); if (e.data?.skipped) setResult(e.data); } finally { setBusy(false); }
  };

  return (
    <Modal open width={860} title="Add several activities" onClose={result?.created?.length ? onSaved : onClose}
      footer={<>
        <span className="muted small bulk-count">{count ? `Creates ${count} activit${count === 1 ? 'y' : 'ies'}${floors.length > 1 ? ` (${rows.filter((r) => r.activity.trim()).length} × ${floors.length} floors)` : ''}` : 'Choose activities'}</span>
        <button className="btn btn-secondary" onClick={result?.created?.length ? onSaved : onClose}>{result?.created?.length ? 'Done' : 'Cancel'}</button>
        <button className="btn btn-primary" onClick={save} disabled={busy || !count || Boolean(invalid)}>{busy ? 'Adding…' : 'Add activities'}</button>
      </>}>
      <p className="muted modal-intro">Most work (HVAC, plumbing, wiring, reinforcement, brickwork, plastering…) is tracked as <strong>% complete</strong> — no quantities needed. Switch a row to Quantity only where you track numbers.</p>
      <ErrorBanner error={error} />
      {result?.skipped?.length > 0 && (
        <div className="alert alert-warning">Skipped {result.skipped.length}: {result.skipped.slice(0, 6).map((x) => `${x.activity}${x.floor ? ` (${x.floor})` : ''} — ${x.reason}`).join('; ')}{result.skipped.length > 6 ? '…' : ''}</div>
      )}
      <div className="form-grid">
        <Field label="Building">
          <select value={building} onChange={(e) => { setBuilding(e.target.value); setFloors([]); }}>
            <option value="">No specific building</option>
            {buildings.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
          </select>
        </Field>
        <div className="field">
          <span className="field-label">Floors / areas {allFloors.length > 1 && <button type="button" className="link small" onClick={() => setFloors(floors.length === allFloors.length ? [] : allFloors)}>{floors.length === allFloors.length ? 'Clear' : 'All floors'}</button>}</span>
          <div className="chip-row">{allFloors.length ? allFloors.map((fl) => <button key={fl} type="button" className={`chip ${floors.includes(fl) ? 'chip-on' : ''}`} onClick={() => toggleFloor(fl)}>{fl}</button>) : <span className="muted small">No floors for this building — the activities are added to the building as a whole.</span>}</div>
        </div>
      </div>

      <div className="preset-groups">
        {presets.map((g) => (
          <div key={g.trade} className="preset-group">
            <div className="preset-trade">{g.trade}</div>
            <div className="chip-row">{g.items.map((p) => <button key={p.name} type="button" className={`chip ${picked(p.name) ? 'chip-on' : ''}`} onClick={() => toggle(p)}>{p.name}{p.measure === 'quantity' ? ' · qty' : ''}</button>)}</div>
          </div>
        ))}
      </div>

      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="table compact edit-table bulk-table">
            <thead><tr><th>Activity</th><th>Measured by</th><th>Current progress</th><th /></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i}>
                <td><input value={r.activity} onChange={(e) => setRow(i, 'activity', e.target.value)} placeholder="Activity name" /></td>
                <td>
                  <select value={r.measure} onChange={(e) => setRow(i, 'measure', e.target.value)}>
                    <option value="percent">% complete</option><option value="quantity">Quantity</option>
                  </select>
                </td>
                <td>{r.measure === 'percent' ? (
                  <div className="inline-row"><input type="number" min="0" max="100" value={r.progress} onChange={(e) => setRow(i, 'progress', e.target.value)} aria-label="Current %" /><span className="muted">%</span></div>
                ) : (
                  <div className="inline-row qty-inputs">
                    <input type="number" min="0" placeholder="Total" value={r.quantity} onChange={(e) => setRow(i, 'quantity', e.target.value)} aria-label="Total quantity" />
                    <input placeholder="Unit" value={r.unit} onChange={(e) => setRow(i, 'unit', e.target.value)} aria-label="Unit" />
                    <input type="number" min="0" placeholder="Done" value={r.completedQuantity} onChange={(e) => setRow(i, 'completedQuantity', e.target.value)} aria-label="Completed so far" />
                    <input type="number" min="0" placeholder="Per day" value={r.dailyTarget} onChange={(e) => setRow(i, 'dailyTarget', e.target.value)} aria-label="Daily target" />
                  </div>
                )}</td>
                <td><button type="button" className="icon-btn" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} aria-label="Remove"><FiTrash2 /></button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <button type="button" className="btn btn-ghost btn-sm fit" onClick={() => setRows((rs) => [...rs, { activity: '', measure: 'percent', progress: 0, quantity: '', unit: '', completedQuantity: '', dailyTarget: '' }])}><FiPlus /> Add another activity</button>
      {invalid && <p className="danger-text small">"{invalid.activity}": a quantity activity needs a total and a unit (or switch it to % complete).</p>}

      <div className="form-grid bulk-common">
        <Field label="Responsible site engineer" hint={common.responsibleEngineer ? 'The AI asks this engineer for the updates' : 'Each floor and work gets the engineer assigned on the project page (Engineers on this building).'}>
          <select value={common.responsibleEngineer} onChange={(e) => setCommon((c) => ({ ...c, responsibleEngineer: e.target.value }))}>
            <option value="">Automatic — engineer of each floor / work</option>
            {engineers.map((e) => <option key={e._id} value={e._id}>{e.name}</option>)}
          </select>
        </Field>
        <Field label="Responsible person / agency"><input value={common.responsiblePerson} onChange={(e) => setCommon((c) => ({ ...c, responsiblePerson: e.target.value }))} placeholder="Subcontractor or foreman" /></Field>
        <Field label="Planned start"><input type="date" value={common.plannedStart} onChange={(e) => setCommon((c) => ({ ...c, plannedStart: e.target.value }))} /></Field>
        <Field label="Planned completion"><input type="date" value={common.plannedDate} onChange={(e) => setCommon((c) => ({ ...c, plannedDate: e.target.value }))} /></Field>
        <Field label="Progress figures are as of"><input type="date" value={common.progressAsOf} max={todayKey()} onChange={(e) => setCommon((c) => ({ ...c, progressAsOf: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}
