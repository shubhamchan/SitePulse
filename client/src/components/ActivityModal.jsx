import { useEffect, useState } from 'react';
import { FiPlus, FiTrash2 } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { toInputDate } from '../lib/format.js';
import { ErrorBanner, Field, Modal, Segmented, useToast } from './ui.jsx';

const todayKey = () => new Date().toISOString().slice(0, 10);
const yesterdayKey = () => new Date(Date.now() - 864e5).toISOString().slice(0, 10);

/**
 * Admin data entry for one activity: scope, targets, schedule, current progress and who is responsible.
 * Saved through /api/activities, which validates the figures and records progress history.
 */
export default function ActivityModal({ item = {}, ctx, milestones = [], locations = [], onClose, onSaved }) {
  const toast = useToast();
  const isNew = !item._id;
  const [engineers, setEngineers] = useState([]);
  const [presets, setPresets] = useState([]);
  const [measureTouched, setMeasureTouched] = useState(!isNew);
  const [f, setF] = useState({
    activity: item.activity || '', code: item.code || '', measure: item.measure || 'percent',
    countsAsConcrete: item.countsAsConcrete === true ? 'yes' : item.countsAsConcrete === false ? 'no' : 'auto',
    building: item.building ?? ctx.building ?? '', floor: item.floor ?? ctx.floor ?? '',
    quantity: item.quantity ?? '', unit: item.unit || '', completedQuantity: item.completedQuantity ?? (isNew ? '' : 0), dailyTarget: item.dailyTarget ?? '',
    progress: item.progress ?? 0, plannedStart: toInputDate(item.plannedStart), plannedDate: toInputDate(item.plannedDate),
    responsibleEngineer: item.responsibleEngineer?._id || item.responsibleEngineer || item.engineer?._id || '', responsiblePerson: item.responsiblePerson || '',
    milestone: item.milestone || '', onHold: item.status === 'on_hold', description: item.description || '',
    progressAsOf: isNew ? yesterdayKey() : todayKey(),
    dailyTargets: (item.dailyTargets || []).map((t) => ({ date: t.date, quantity: t.quantity })),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { api.get('/engineers?status=active').then(setEngineers).catch(() => {}); }, []);
  useEffect(() => { api.get('/activities/types').then(setPresets).catch(() => {}); }, []);
  // a new activity gets the engineer assigned to that building / floor / work (until the admin picks one)
  const [engTouched, setEngTouched] = useState(!isNew || Boolean(item.responsibleEngineer));
  const [suggested, setSuggested] = useState(null);
  useEffect(() => {
    if (engTouched || !ctx.project || !f.building) return undefined;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ building: f.building, floor: f.floor || '', activity: f.activity || '' });
      api.get(`/projects/${ctx.project}/assignee?${q}`).then((r) => {
        setSuggested(r.engineer);
        setF((x) => ({ ...x, responsibleEngineer: r.engineer?._id || '' }));
      }).catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [f.building, f.floor, f.activity, engTouched, ctx.project]); // eslint-disable-line react-hooks/exhaustive-deps
  const allPresets = presets.flatMap((g) => g.items);
  // picking a common activity sets its usual way of measuring (unless the admin already chose)
  const onActivity = (e) => {
    const v = e.target.value;
    const p = allPresets.find((x) => x.name.toLowerCase() === v.trim().toLowerCase());
    setF((x) => ({ ...x, activity: v, ...(p && !measureTouched ? { measure: p.measure, unit: x.unit || (p.measure === 'quantity' ? p.unit || '' : x.unit) } : {}) }));
  };
  const buildings = [...new Set(locations.map((l) => l.building))];
  const floorsOf = (b) => locations.filter((l) => l.building === b).map((l) => l.floor);

  const set = (k) => (e) => { const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value; setF((x) => ({ ...x, [k]: v })); };
  const qty = f.measure === 'quantity';
  const progressChanged = isNew || (qty ? Number(f.completedQuantity) !== Number(item.completedQuantity || 0) : Number(f.progress) !== Number(item.progress || 0));
  const pct = qty && Number(f.quantity) > 0 ? Math.min(100, Math.round((Number(f.completedQuantity || 0) / Number(f.quantity)) * 1000) / 10) : null;
  const setTarget = (i, k, v) => setF((x) => ({ ...x, dailyTargets: x.dailyTargets.map((t, j) => (j === i ? { ...t, [k]: v } : t)) }));

  const save = async (e) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      activity: f.activity.trim(), code: f.code.trim(), measure: f.measure,
      plannedStart: f.plannedStart || null, plannedDate: f.plannedDate || null,
      responsibleEngineer: f.responsibleEngineer || null, responsiblePerson: f.responsiblePerson.trim(), milestone: f.milestone || null,
      description: f.description.trim(),
      countsAsConcrete: f.countsAsConcrete === 'yes' ? true : f.countsAsConcrete === 'no' ? false : null,
    };
    if (qty) Object.assign(body, { quantity: f.quantity, unit: f.unit.trim(), completedQuantity: f.completedQuantity === '' ? 0 : f.completedQuantity, dailyTarget: f.dailyTarget, dailyTargets: f.dailyTargets.filter((t) => t.date && t.quantity !== '') });
    else body.progress = f.progress;
    if (f.onHold) body.status = 'on_hold';
    else if (item.status === 'on_hold') body.status = (qty ? Number(f.completedQuantity) : Number(f.progress)) > 0 ? 'in_progress' : 'not_started';
    if (progressChanged) body.progressAsOf = f.progressAsOf;
    try {
      if (isNew) await api.post('/activities', { ...body, project: ctx.project, building: f.building || '', floor: f.floor || '' });
      else await api.patch(`/activities/${item._id}`, body);
      toast(isNew ? 'Activity added' : 'Activity updated');
      onSaved();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <Modal open width={680} title={isNew ? `Add activity${f.building ? ` · ${f.building}${f.floor ? `, ${f.floor}` : ''}` : ''}` : `Edit ${item.activity}`} onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={busy || !f.activity.trim()}>{busy ? 'Saving…' : 'Save activity'}</button></>}>
      <p className="muted modal-intro">The AI only asks about what is entered here: it compares the engineer's answer with these targets and the last recorded progress.</p>
      <ErrorBanner error={error} />
      <form className="form-grid" onSubmit={save}>
        <Field label="Activity" hint="Pick a common activity or type your own"><input required list="activity-presets" value={f.activity} onChange={onActivity} placeholder="e.g. HVAC ducting, Plastering, Pile installation" />
          <datalist id="activity-presets">{allPresets.map((p) => <option key={p.name} value={p.name} />)}</datalist>
        </Field>
        <Field label="Code (optional)"><input value={f.code} onChange={set('code')} placeholder="PIL-01" /></Field>
        {isNew && buildings.length > 0 && (
          <>
            <Field label="Building"><select value={f.building} onChange={(e) => setF((x) => ({ ...x, building: e.target.value, floor: floorsOf(e.target.value)[0] || '' }))}><option value="">No specific building</option>{buildings.map((b) => <option key={b} value={b}>{b}</option>)}</select></Field>
            <Field label="Floor / area"><select value={f.floor} onChange={set('floor')} disabled={!f.building}><option value="">—</option>{floorsOf(f.building).map((fl) => <option key={fl} value={fl}>{fl}</option>)}</select></Field>
          </>
        )}
        <div className="field field-full">
          <span className="field-label">How is progress measured?</span>
          <Segmented value={f.measure} onChange={(v) => { setMeasureTouched(true); setF((x) => ({ ...x, measure: v })); }} options={[{ value: 'percent', label: '% complete (HVAC, plumbing, wiring, plaster…)' }, { value: 'quantity', label: 'Quantity (piles, cum, sqm…)' }]} />
          <span className="field-hint">{f.measure === 'percent'
            ? 'No quantities needed. The AI asks "what % is complete now?" — answers like "34%", "34 percent", "half done" or "complete" all work.'
            : 'The AI compares each day\'s quantity with the daily target and asks the reason for any shortfall.'}</span>
        </div>
        {qty ? (
          <>
            <Field label="Total quantity"><input type="number" min="0" step="any" value={f.quantity} onChange={set('quantity')} placeholder="1216" /></Field>
            <Field label="Unit" hint={/^(cum|m3|m³|cu\.? ?m|cmt|cbm)$/i.test(f.unit.trim()) ? 'm³: counted in the building\'s concrete (all floors added)' : 'e.g. piles, cum, sqm, MT'}><input value={f.unit} onChange={set('unit')} placeholder="piles / cum / sqm" /></Field>
            <Field label="Building concrete (construction dashboards)" hint="Auto = counted when the unit is m³ and it isn't excavation, brickwork, etc.">
              <select value={f.countsAsConcrete} onChange={set('countsAsConcrete')}>
                <option value="auto">Auto</option><option value="yes">Yes, this is concrete</option><option value="no">No, not concrete</option>
              </select>
            </Field>
            <Field label="Completed so far" hint={pct !== null ? `${pct}% of total` : undefined}><input type="number" min="0" step="any" value={f.completedQuantity} onChange={set('completedQuantity')} placeholder="450" /></Field>
            <Field label="Daily target" hint="Planned output per working day"><input type="number" min="0" step="any" value={f.dailyTarget} onChange={set('dailyTarget')} placeholder="20" /></Field>
          </>
        ) : (
          <Field label="Current progress (%)" hint="0 if not started yet"><input type="number" min="0" max="100" value={f.progress} onChange={set('progress')} /></Field>
        )}
        {progressChanged && (
          <Field label="Progress figure is as of" hint="The AI's next question starts from this date (e.g. &quot;Yesterday… 450 of 1,216&quot;).">
            <input type="date" value={f.progressAsOf} max={todayKey()} onChange={set('progressAsOf')} />
          </Field>
        )}
        <Field label="Planned start"><input type="date" value={f.plannedStart} onChange={set('plannedStart')} /></Field>
        <Field label="Planned completion"><input type="date" value={f.plannedDate} onChange={set('plannedDate')} /></Field>
        <Field label="Responsible site engineer" hint={!engineers.length ? 'Add engineers first.' : !engTouched && suggested ? `${suggested.name} is assigned to this floor / work on the project page.` : 'The AI contacts this engineer for updates.'}>
          <select value={f.responsibleEngineer} onChange={(e) => { setEngTouched(true); set('responsibleEngineer')(e); }}>
            <option value="">Not assigned</option>
            {engineers.map((e) => <option key={e._id} value={e._id}>{e.name}{e.phone ? ` · ${e.phone}` : ''}</option>)}
          </select>
        </Field>
        <Field label="Responsible person / agency"><input value={f.responsiblePerson} onChange={set('responsiblePerson')} placeholder="Subcontractor or foreman" /></Field>
        {milestones.length > 0 && (
          <Field label="Feeds milestone">
            <select value={f.milestone} onChange={set('milestone')}>
              <option value="">None</option>
              {milestones.map((m) => <option key={m._id} value={m._id}>{m.name}</option>)}
            </select>
          </Field>
        )}
        <label className="check-row field-full"><input type="checkbox" checked={f.onHold} onChange={set('onHold')} /> On hold (the AI will not ask about it)</label>
        {qty && (
          <div className="field field-full">
            <span className="field-label">Date-specific targets <span className="muted small">(optional, override the daily target)</span></span>
            {f.dailyTargets.map((t, i) => (
              <div key={i} className="inline-row">
                <input type="date" value={t.date} onChange={(e) => setTarget(i, 'date', e.target.value)} aria-label="Date" />
                <input type="number" min="0" step="any" value={t.quantity} onChange={(e) => setTarget(i, 'quantity', e.target.value)} placeholder={`Target ${f.unit || ''}`} aria-label="Target" />
                <button type="button" className="icon-btn danger" aria-label="Remove target" onClick={() => setF((x) => ({ ...x, dailyTargets: x.dailyTargets.filter((_, j) => j !== i) }))}><FiTrash2 /></button>
              </div>
            ))}
            <button type="button" className="btn btn-ghost btn-sm fit" onClick={() => setF((x) => ({ ...x, dailyTargets: [...x.dailyTargets, { date: todayKey(), quantity: '' }] }))}><FiPlus /> Add date target</button>
          </div>
        )}
        <Field label="Notes" full><textarea rows={2} value={f.description} onChange={set('description')} placeholder="Scope notes, method, constraints" /></Field>
      </form>
    </Modal>
  );
}
