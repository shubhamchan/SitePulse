/* Building master data (admin): entered once per building; feeds the formulas behind the dashboards. */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useLocation } from 'react-router-dom';
import { FiPlus, FiTrash2, FiArrowLeft, FiRefreshCw } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { useAsync } from '../lib/useAsync.js';
import { PageHeader, Card, Field, Spinner, ErrorBanner, EmptyState, ConfirmDialog, useToast } from '../components/ui.jsx';
import { dlong, dshort } from '../lib/dash.js';

export function BuildingsList() {
  const list = useAsync(() => api.get('/buildings'), []);
  return (
    <div>
      <PageHeader eyebrow="Dashboards" title="Buildings" subtitle="Master data entered once per building: program, quantities, monthly targets, CSR norms, planned P&M and procurement plan."
        actions={<Link className="btn btn-primary" to="/buildings/new"><FiPlus /> Add building</Link>} />
      {list.error && <ErrorBanner error={list.error} onRetry={list.reload} />}
      <CombineFloors onDone={list.reload} />
      {list.loading && !list.data ? <Spinner /> : !list.data?.length ? (
        <EmptyState title="No buildings yet" text="Add a building, assign its site engineer, and the daily chat checklist and dashboards start working." action={<Link className="btn btn-primary" to="/buildings/new">Add building</Link>} />
      ) : (
        <Card padded={false}>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Building</th><th>Project</th><th>Site engineer</th><th>Start</th><th>Planned finish</th><th className="right">Piles</th><th className="right">Concrete m³</th><th className="right">Slabs</th><th>Last daily report</th></tr></thead>
              <tbody>{list.data.map((b) => (
                <tr key={b._id}>
                  <td><Link to={`/buildings/${b._id}`}><strong>{b.name}</strong></Link></td>
                  <td>{b.project?.name}</td>
                  <td>{b.engineer?.name || <span className="warning-text">Not assigned</span>}</td>
                  <td className="nowrap">{dlong(b.startDate)}</td><td className="nowrap">{dlong(b.plannedFinish)}</td>
                  <td className="right">{b.totals?.piles ?? '—'}</td><td className="right">{b.totals?.concreteM3?.toLocaleString('en-IN') ?? '—'}</td>
                  <td className="right">{b.totals?.slabs ? `${b.totals.slabs} × ${b.totals.slabAreaM2 || '?'} m²` : '—'}</td>
                  <td>{b.lastReport ? dlong(b.lastReport) : <span className="muted">None yet</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

/** Buildings entered once per floor ("Hospital 1A - 1st Floor", "Hospital 1A - 2nd Floor") → one building. */
function CombineFloors({ onDone }) {
  const toast = useToast();
  const sug = useAsync(() => api.get('/buildings/tools/combine-suggestions'), []);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (!sug.data?.length) return null;
  const combine = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api.post('/buildings/combine', { ids: ask.buildings.map((b) => b._id), name: ask.name });
      toast(`${r.building.name} is now one building · ${r.recordsMoved + r.recordsAddedTogether} daily report${r.recordsMoved + r.recordsAddedTogether === 1 ? '' : 's'} moved`);
      setAsk(null); sug.reload(); onDone?.();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <>
      {error && <ErrorBanner error={error} />}
      {sug.data.map((g) => (
        <div key={`${g.project}|${g.name}`} className="team-merge">
          <FiRefreshCw />
          <div><strong>{g.name} is entered {g.buildings.length} times</strong> ({g.buildings.map((b) => b.floor || b.name).join(', ')}). Combine them into one building — the dashboards then show {g.name} once with all its floors, and each floor's engineer keeps giving the daily report for their floor.</div>
          <button className="btn btn-primary btn-sm" onClick={() => setAsk(g)}>Combine into one building</button>
        </div>
      ))}
      <ConfirmDialog open={!!ask} title={`Combine into ${ask?.name}?`} confirmLabel="Combine" busy={busy} onClose={() => setAsk(null)} onConfirm={combine}
        message={ask && `${ask.buildings.map((b) => b.name).join(', ')} become one building "${ask.name}". Daily reports, observations, hindrances and conversations move to it; scope (piles, concrete, slabs) and monthly targets are added up. The old entries are archived, not deleted.`} />
    </>
  );
}

const EMPTY = { name: '', projectBuilding: '', concreteSource: 'auto', project: '', engineer: '', startDate: '', plannedFinish: '', phases: [], totals: {}, scopeItems: [], baseline: { slabsCompleted: [] }, actualStart: {}, monthlyTargets: [], csrNorms: [], plannedPM: [], procurementPlan: [], holidays: [] };
const numOrEmpty = (v) => (v === undefined || v === null ? '' : v);

export function BuildingEdit() {
  const { id } = useParams();
  const isNew = id === 'new';
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const defaults = useAsync(() => api.get('/buildings/defaults'), []);
  const projects = useAsync(() => api.get('/projects'), []);
  const engineers = useAsync(() => api.get('/engineers?status=active'), []);
  const existing = useAsync(() => (isNew ? Promise.resolve(null) : api.get(`/buildings/${id}`)), [id]);
  const [f, setF] = useState(null);
  const [errors, setErrors] = useState(null);
  const [saving, setSaving] = useState(false);
  const [archive, setArchive] = useState(false);

  useEffect(() => {
    if (!defaults.data || (!isNew && !existing.data)) return;
    if (isNew) {
      const D = defaults.data;
      const qp = new URLSearchParams(location.search || '');
      setF({ ...EMPTY, name: qp.get('name') || '', projectBuilding: qp.get('name') || '', project: qp.get('project') || '', csrNorms: D.csrNorms.map((n) => ({ ...n })), plannedPM: D.pmTypes.map((t) => ({ type: t, planned: '' })), procurementPlan: D.materials.map((m) => ({ material: m.key, label: m.label, unit: m.unit, perConcreteM3: m.perConcreteM3, leadTimeDays: m.leadTimeDays, openingStock: '' })) });
    } else {
      const b = existing.data;
      setF({ ...EMPTY, ...b, projectBuilding: b.projectBuilding || '', concreteSource: b.concreteSource || 'auto', project: b.project?._id || b.project, engineer: b.engineer?._id || '', baseline: { slabsCompleted: [], ...(b.baseline || {}) }, actualStart: b.actualStart || {}, totals: b.totals || {},
        csrNorms: b.csrNorms?.length ? b.csrNorms : defaults.data.csrNorms.map((n) => ({ ...n })),
        plannedPM: [...(b.plannedPM || []), ...defaults.data.pmTypes.filter((t) => !(b.plannedPM || []).some((p) => p.type === t)).map((t) => ({ type: t, planned: '' }))],
        procurementPlan: b.procurementPlan?.length ? b.procurementPlan : defaults.data.materials.map((m) => ({ material: m.key, label: m.label, unit: m.unit, perConcreteM3: m.perConcreteM3, leadTimeDays: m.leadTimeDays, openingStock: '' })) });
    }
  }, [defaults.data, existing.data, isNew]);

  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setIn = (k, sub, v) => setF((x) => ({ ...x, [k]: { ...(x[k] || {}), [sub]: v } }));
  const setRow = (k, i, sub, v) => setF((x) => ({ ...x, [k]: x[k].map((r, j) => (j === i ? { ...r, [sub]: v } : r)) }));
  const addRow = (k, row) => setF((x) => ({ ...x, [k]: [...x[k], row] }));
  const delRow = (k, i) => setF((x) => ({ ...x, [k]: x[k].filter((_, j) => j !== i) }));

  const defaultProgram = async () => {
    if (!f.startDate) { toast('Enter the start date first', { type: 'error' }); return; }
    const prog = await api.get(`/buildings/program?start=${f.startDate}`);
    // a phase already marked finished keeps its date
    setF((x) => ({ ...x, phases: prog.map(({ phase, name, work, start, finish }) => ({ phase, name, work, start, finish, finishedOn: x.phases.find((o) => Number(o.phase) === phase)?.finishedOn || '' })), plannedFinish: prog[3].finish }));
  };
  const fillMonths = () => {
    const start = f.startDate;
    const end = f.plannedFinish || (f.phases.length ? f.phases[f.phases.length - 1].finish : null);
    if (!start || !end) { toast('Enter the start date and program first', { type: 'error' }); return; }
    const have = new Set(f.monthlyTargets.map((t) => t.month));
    const rows = [...f.monthlyTargets];
    for (let d = new Date(`${start.slice(0, 7)}-01T00:00:00Z`); d.toISOString().slice(0, 7) <= end.slice(0, 7); d.setUTCMonth(d.getUTCMonth() + 1)) {
      const m = d.toISOString().slice(0, 7);
      if (!have.has(m)) rows.push({ month: m });
    }
    set('monthlyTargets', rows.sort((a, z) => (a.month < z.month ? -1 : 1)));
  };

  const save = async () => {
    setSaving(true);
    setErrors(null);
    const body = {
      ...f,
      holidays: typeof f.holidays === 'string' ? f.holidays.split(/[\s,]+/).filter(Boolean) : f.holidays,
      plannedPM: f.plannedPM.filter((p) => p.type && p.planned !== '' && p.planned !== null && p.planned !== undefined),
      monthlyTargets: f.monthlyTargets.filter((t) => t.month),
      scopeItems: (f.scopeItems || []).filter((s) => String(s.name || '').trim()),
      csrNorms: f.csrNorms.filter((n) => n.trade && n.manDaysPerUnit !== '' && n.manDaysPerUnit !== null && n.manDaysPerUnit !== undefined),
      procurementPlan: f.procurementPlan.filter((m) => m.material || m.label),
      engineer: f.engineer || null,
    };
    delete body._id; delete body.createdAt; delete body.updatedAt; delete body.program; delete body.__v; delete body.active;
    try {
      const saved = isNew ? await api.post('/buildings', body) : await api.patch(`/buildings/${id}`, body);
      toast(`${saved.name} saved`, { type: 'success' });
      navigate('/buildings');
    } catch (e) { setErrors(e.message); } finally { setSaving(false); }
  };
  const doArchive = async () => { await api.del(`/buildings/${id}`); toast('Building archived (its records are kept)', { type: 'success' }); navigate('/buildings'); };

  const engineerOptions = useMemo(() => (engineers.data?.items || engineers.data || []), [engineers.data]);
  if (!f) return <Spinner label="Loading…" />;
  const holidaysText = Array.isArray(f.holidays) ? f.holidays.join(', ') : f.holidays;
  return (
    <div className="building-edit">
      <PageHeader eyebrow={<Link to="/buildings"><FiArrowLeft className="inline-icon" /> Buildings</Link>} title={isNew ? 'Add building' : `Edit ${f.name}`}
        subtitle="Empty values fall back to the defaults in server/src/config/formulas.js."
        actions={<>{!isNew && <button className="btn btn-ghost" onClick={() => setArchive(true)}><FiTrash2 /> Archive</button>}<button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save building'}</button></>} />
      {errors && <div className="alert alert-danger">{errors}</div>}

      <Card title="Building">
        <div className="form-grid">
          <Field label="Building name"><input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Hospital" /></Field>
          <Field label="Project"><select value={f.project} onChange={(e) => set('project', e.target.value)}><option value="">Select project</option>{(projects.data || []).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</select></Field>
          <Field label="Building in the project (activities)" hint="Its activities on every floor feed this building's dashboards">
            <select value={f.projectBuilding || ''} onChange={(e) => set('projectBuilding', e.target.value)}>
              <option value="">Same as the building name</option>
              {((projects.data || []).find((p) => p._id === f.project)?.buildings || []).map((pb) => <option key={pb.name} value={pb.name}>{pb.name}{pb.floors?.length ? ` (${pb.floors.length} floors)` : ''}</option>)}
            </select>
          </Field>
          <Field label="Concrete (m³) comes from" hint="Auto: the building's concrete activities in m³ (all floors added) when it has them, else the daily site report">
            <select value={f.concreteSource || 'auto'} onChange={(e) => set('concreteSource', e.target.value)}>
              <option value="auto">Auto</option>
              <option value="activities">Activity updates (all floors added)</option>
              <option value="checklist">Daily site report</option>
            </select>
          </Field>
          <Field label="Site engineer" hint="Their daily chat becomes this building's checklist. One building per engineer."><select value={f.engineer || ''} onChange={(e) => set('engineer', e.target.value)}><option value="">Not assigned</option>{engineerOptions.map((u) => <option key={u._id} value={u._id}>{u.name}</option>)}</select></Field>
          <Field label="Start date"><input type="date" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} /></Field>
          <Field label="Planned finish" hint="Filled from the program if empty"><input type="date" value={f.plannedFinish || ''} onChange={(e) => set('plannedFinish', e.target.value)} /></Field>
          <Field label="Holidays" hint="Sundays are off by default. Dates YYYY-MM-DD, comma separated."><input value={holidaysText} onChange={(e) => set('holidays', e.target.value)} placeholder="2026-10-02, 2026-11-09" /></Field>
        </div>
      </Card>

      <Card title="Program phases" actions={<button className="btn btn-ghost" onClick={defaultProgram}><FiRefreshCw /> Use default 24-month program</button>}>
        {!f.phases.length ? <p className="muted">Not set — the default program (phase 1 months 1–6 piling/foundation, 2 months 7–12 structure, 3 months 13–18 PHE/MEP, 4 months 19–24 finishing) is used from the start date.</p> : (
          <div className="table-wrap"><table className="table compact edit-table">
            <thead><tr><th>Phase</th><th>Name</th><th>Start (baseline)</th><th>Finish (baseline)</th><th>Finished on (actual)</th></tr></thead>
            <tbody>{f.phases.map((p, i) => (
              <tr key={p.phase}><td>{p.phase}</td><td><input value={p.name || ''} onChange={(e) => setRow('phases', i, 'name', e.target.value)} /></td><td><input type="date" value={p.start} onChange={(e) => setRow('phases', i, 'start', e.target.value)} /></td><td><input type="date" value={p.finish} onChange={(e) => setRow('phases', i, 'finish', e.target.value)} /></td>
                <td><input type="date" value={p.finishedOn || ''} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setRow('phases', i, 'finishedOn', e.target.value)} aria-label={`Phase ${p.phase} finished on`} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
        {f.phases.length > 0 && <p className="muted small">Enter "Finished on" when a phase is complete. Until then, a phase past its baseline finish is shown as late on the dashboard, one more day each day. Piling and structure are also closed on their own when all piles / all slabs are reported.</p>}
      </Card>

      <div className="grid-2">
        <Card title="Total quantities">
          <div className="form-grid">
            <Field label="Total piles"><input type="number" min="0" value={numOrEmpty(f.totals.piles)} onChange={(e) => setIn('totals', 'piles', e.target.value)} /></Field>
            <Field label="Total planned concrete (m³)"><input type="number" min="0" value={numOrEmpty(f.totals.concreteM3)} onChange={(e) => setIn('totals', 'concreteM3', e.target.value)} /></Field>
            <Field label="Number of slabs"><input type="number" min="0" value={numOrEmpty(f.totals.slabs)} onChange={(e) => setIn('totals', 'slabs', e.target.value)} /></Field>
            <Field label="Area per slab (m²)"><input type="number" min="0" value={numOrEmpty(f.totals.slabAreaM2)} onChange={(e) => setIn('totals', 'slabAreaM2', e.target.value)} /></Field>
          </div>
        </Card>
        <Card title="Progress before the daily chats (baseline)">
          <div className="form-grid">
            <Field label="As of date"><input type="date" value={f.baseline.asOf || ''} onChange={(e) => setIn('baseline', 'asOf', e.target.value)} /></Field>
            <Field label="Piles done"><input type="number" min="0" value={numOrEmpty(f.baseline.piles)} onChange={(e) => setIn('baseline', 'piles', e.target.value)} /></Field>
            <Field label="Concrete done (m³)"><input type="number" min="0" value={numOrEmpty(f.baseline.concreteM3)} onChange={(e) => setIn('baseline', 'concreteM3', e.target.value)} /></Field>
            <Field label="Invoiced till then (₹)"><input type="number" min="0" value={numOrEmpty(f.baseline.invoiceInr)} onChange={(e) => setIn('baseline', 'invoiceInr', e.target.value)} /></Field>
          </div>
          <div className="sub-head">Slabs completed before the chats <button className="link" onClick={() => setIn('baseline', 'slabsCompleted', [...(f.baseline.slabsCompleted || []), { slab_no: (f.baseline.slabsCompleted || []).length + 1, completed_on: '', area_m2: f.totals.slabAreaM2 || '' }])}><FiPlus className="inline-icon" /> Add slab</button></div>
          {(f.baseline.slabsCompleted || []).map((s, i) => (
            <div key={i} className="repeat-row">
              <input type="number" value={numOrEmpty(s.slab_no)} onChange={(e) => setIn('baseline', 'slabsCompleted', f.baseline.slabsCompleted.map((r, j) => (j === i ? { ...r, slab_no: e.target.value } : r)))} aria-label="Slab number" placeholder="Slab" />
              <input type="date" value={s.completed_on || ''} onChange={(e) => setIn('baseline', 'slabsCompleted', f.baseline.slabsCompleted.map((r, j) => (j === i ? { ...r, completed_on: e.target.value } : r)))} aria-label="Completed on" />
              <input type="number" value={numOrEmpty(s.area_m2)} onChange={(e) => setIn('baseline', 'slabsCompleted', f.baseline.slabsCompleted.map((r, j) => (j === i ? { ...r, area_m2: e.target.value } : r)))} aria-label="Area m²" placeholder="m²" />
              <button className="icon-btn" onClick={() => setIn('baseline', 'slabsCompleted', f.baseline.slabsCompleted.filter((_, j) => j !== i))} aria-label="Remove"><FiTrash2 /></button>
            </div>
          ))}
        </Card>
      </div>

      <WorkQuantities rows={f.scopeItems || []} onChange={(rows) => set('scopeItems', rows)} buildingId={isNew ? null : id} />

      <Card title="Monthly targets" actions={<><button className="btn btn-ghost" onClick={fillMonths}>Add all program months</button><button className="btn btn-ghost" onClick={() => addRow('monthlyTargets', { month: '' })}><FiPlus /> Month</button></>}>
        <p className="muted small">When monthly targets are entered they replace the even spread over working days. Invoice is planned only through these targets. Each month's plan — with the other work quantities — can also be entered on <Link to={isNew ? '/dashboards/monthly-plan' : `/dashboards/monthly-plan?building=${id}`}>Dashboards → Monthly plan</Link>.</p>
        {f.monthlyTargets.length ? (
          <div className="table-wrap"><table className="table compact edit-table">
            <thead><tr><th>Month</th><th>Piles</th><th>Concrete m³</th><th>Slab area m²</th><th>Invoice ₹</th><th /></tr></thead>
            <tbody>{f.monthlyTargets.map((t, i) => (
              <tr key={i}><td><input type="month" value={t.month} onChange={(e) => setRow('monthlyTargets', i, 'month', e.target.value)} /></td>
                {['piles', 'concreteM3', 'slabAreaM2', 'invoiceInr'].map((k) => <td key={k}><input type="number" min="0" value={numOrEmpty(t[k])} onChange={(e) => setRow('monthlyTargets', i, k, e.target.value)} /></td>)}
                <td><button className="icon-btn" onClick={() => delRow('monthlyTargets', i)} aria-label="Remove"><FiTrash2 /></button></td></tr>
            ))}</tbody>
          </table></div>
        ) : <p className="muted">No monthly targets — planned quantities are spread evenly over working days.</p>}
      </Card>

      <div className="grid-2">
        <Card title="CSR labour norms" actions={<button className="btn btn-ghost" onClick={() => addRow('csrNorms', { trade: 'helper', metric: 'concrete', manDaysPerUnit: '' })}><FiPlus /> Norm</button>}>
          <p className="muted small">Man-days per unit of work. Required = planned qty × norm ÷ working days.</p>
          <div className="table-wrap"><table className="table compact edit-table">
            <thead><tr><th>Trade</th><th>Work</th><th>Man-days / unit</th><th /></tr></thead>
            <tbody>{f.csrNorms.map((n, i) => (
              <tr key={i}>
                <td><select value={n.trade} onChange={(e) => setRow('csrNorms', i, 'trade', e.target.value)}>{(defaults.data?.trades || []).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></td>
                <td><select value={n.metric} onChange={(e) => setRow('csrNorms', i, 'metric', e.target.value)}><option value="piles">per pile</option><option value="concrete">per m³ concrete</option><option value="slab">per m² slab</option></select></td>
                <td><input type="number" min="0" step="0.01" value={numOrEmpty(n.manDaysPerUnit)} onChange={(e) => setRow('csrNorms', i, 'manDaysPerUnit', e.target.value)} /></td>
                <td><button className="icon-btn" onClick={() => delRow('csrNorms', i)} aria-label="Remove"><FiTrash2 /></button></td>
              </tr>
            ))}</tbody>
          </table></div>
        </Card>
        <Card title="Planned plant & machinery" actions={<button className="btn btn-ghost" onClick={() => addRow('plannedPM', { type: '', planned: '' })}><FiPlus /> Equipment type</button>}>
          <div className="table-wrap"><table className="table compact edit-table">
            <thead><tr><th>Equipment</th><th>Planned (nos)</th><th /></tr></thead>
            <tbody>{f.plannedPM.map((p, i) => (
              <tr key={i}><td><input value={p.type} onChange={(e) => setRow('plannedPM', i, 'type', e.target.value)} /></td><td><input type="number" min="0" value={numOrEmpty(p.planned)} onChange={(e) => setRow('plannedPM', i, 'planned', e.target.value)} /></td><td><button className="icon-btn" onClick={() => delRow('plannedPM', i)} aria-label="Remove"><FiTrash2 /></button></td></tr>
            ))}</tbody>
          </table></div>
        </Card>
      </div>

      <Card title="Procurement plan (critical materials)" actions={<button className="btn btn-ghost" onClick={() => addRow('procurementPlan', { material: '', label: '', unit: '', perConcreteM3: '', leadTimeDays: '', openingStock: '' })}><FiPlus /> Material</button>}>
        <p className="muted small">Requirement for the next 3 months = 3-month concrete forecast × quantity per m³. Stock comes from the weekly stock check in the chat (opening stock until then).</p>
        <div className="table-wrap"><table className="table compact edit-table">
          <thead><tr><th>Material</th><th>Unit</th><th>Qty per m³ concrete</th><th>Lead time (days)</th><th>Opening stock</th><th /></tr></thead>
          <tbody>{f.procurementPlan.map((m, i) => (
            <tr key={i}><td><input value={m.label || m.material} onChange={(e) => { setRow('procurementPlan', i, 'label', e.target.value); if (!m.material || m.material === (m.label || '').toLowerCase()) setRow('procurementPlan', i, 'material', e.target.value.toLowerCase()); }} /></td>
              <td><input value={m.unit || ''} onChange={(e) => setRow('procurementPlan', i, 'unit', e.target.value)} /></td>
              {['perConcreteM3', 'leadTimeDays', 'openingStock'].map((k) => <td key={k}><input type="number" min="0" step="any" value={numOrEmpty(m[k])} onChange={(e) => setRow('procurementPlan', i, k, e.target.value)} /></td>)}
              <td><button className="icon-btn" onClick={() => delRow('procurementPlan', i)} aria-label="Remove"><FiTrash2 /></button></td></tr>
          ))}</tbody>
        </table></div>
      </Card>

      <Card title="Actual start dates (optional)">
        <p className="muted small">Strike rate counts working days from the start of the activity's program phase. Enter a real start date to count from it instead.</p>
        <div className="form-grid">
          <Field label="Piling started"><input type="date" value={f.actualStart.piles || ''} onChange={(e) => setIn('actualStart', 'piles', e.target.value)} /></Field>
          <Field label="Concrete started"><input type="date" value={f.actualStart.concrete || ''} onChange={(e) => setIn('actualStart', 'concrete', e.target.value)} /></Field>
          <Field label="Structure (slabs) started"><input type="date" value={f.actualStart.slab || ''} onChange={(e) => setIn('actualStart', 'slab', e.target.value)} /></Field>
        </div>
      </Card>
      <div className="form-actions"><button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save building'}</button></div>
      <ConfirmDialog open={archive} title="Archive building?" message="The building disappears from the dashboards and its engineer is unassigned. Its daily records are kept." confirmLabel="Archive" danger onConfirm={doArchive} onClose={() => setArchive(false)} />
    </div>
  );
}

const UNITS = ['m²', 'm³', 'nos', 'rmt', 'MT', 'kg'];
const capital = (x) => String(x || '').replace(/^./, (c) => c.toUpperCase());

/**
 * The building's other work quantities (raft area, raft concrete, brickwork, plaster …) for the monthly plan: the total,
 * and where the work done comes from — an activity of the building (every floor added up), or a concrete element.
 */
function WorkQuantities({ rows, onChange, buildingId }) {
  const opts = useAsync(() => (buildingId ? api.get(`/buildings/${buildingId}/activity-names`) : Promise.resolve(null)), [buildingId]);
  const acts = opts.data?.activities || [];
  const elements = opts.data?.elements || ['pile cap', 'raft', 'footing', 'column', 'beam', 'slab', 'wall', 'staircase', 'lintel'];
  const setRow = (i, patch) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const fromOf = (r) => (r.activity ? `a:${r.activity}` : r.element ? `e:${r.element}` : '');
  const setFrom = (i, val) => {
    const r = rows[i];
    if (val.startsWith('a:')) {
      const a = acts.find((x) => x.name === val.slice(2));
      setRow(i, { activity: val.slice(2), element: '', name: r.name || val.slice(2), unit: a?.measure === 'quantity' && a.unit ? a.unit : r.unit, total: r.total === '' || r.total == null ? a?.quantity ?? '' : r.total });
    } else if (val.startsWith('e:')) setRow(i, { element: val.slice(2), activity: '', name: r.name || `${capital(val.slice(2))} concrete`, unit: 'm³' });
    else setRow(i, { activity: '', element: '' });
  };
  return (
    <Card title="Other work quantities (monthly plan)" actions={<button className="btn btn-ghost" onClick={() => onChange([...rows, { name: '', unit: 'm²', total: '', activity: '', element: '' }])}><FiPlus /> Work</button>}>
      <p className="muted small">Piles, concrete and slab area come from the totals above. Add the building's other work — raft area, raft concrete, brickwork, plaster … — with its total, and link it to the activity the engineers update: every floor is added up, day and night shift. Work updated in % is turned into the unit with the total. Each month's plan is entered on Dashboards → Monthly plan.</p>
      {!buildingId && <p className="muted small">Save the building first to link work to its activities.</p>}
      {rows.length ? (
        <div className="table-wrap"><table className="table compact edit-table">
          <thead><tr><th>Work</th><th>Unit</th><th>Total</th><th>Work done comes from</th><th /></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={r.key || i}>
              <td><input value={r.name || ''} onChange={(e) => setRow(i, { name: e.target.value })} placeholder="e.g. Raft area" aria-label="Work" /></td>
              <td><input list="work-units" value={r.unit || ''} onChange={(e) => setRow(i, { unit: e.target.value })} className="input-unit" aria-label="Unit" /></td>
              <td><input type="number" min="0" step="any" value={numOrEmpty(r.total)} onChange={(e) => setRow(i, { total: e.target.value })} aria-label="Total" /></td>
              <td>
                <select value={fromOf(r)} onChange={(e) => setFrom(i, e.target.value)} aria-label="Work done comes from">
                  <option value="">Choose…</option>
                  {(acts.length > 0 || r.activity) && (
                    <optgroup label="Activity (all floors)">
                      {acts.map((a) => <option key={a.name} value={`a:${a.name}`}>{a.name} · {a.floors} floor{a.floors === 1 ? '' : 's'}{a.measure === 'quantity' ? (a.unit ? ` · ${a.unit}` : '') : ' · in %'}</option>)}
                      {r.activity && !acts.some((a) => a.name === r.activity) && <option value={`a:${r.activity}`}>{r.activity}{opts.data ? ' (not found)' : ''}</option>}
                    </optgroup>
                  )}
                  <optgroup label="Concrete element">{elements.map((x) => <option key={x} value={`e:${x}`}>{capital(x)} concrete (m³)</option>)}</optgroup>
                </select>
              </td>
              <td><button className="icon-btn" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label="Remove"><FiTrash2 /></button></td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="muted">None yet — only piles, concrete and slab area are planned.</p>}
      <datalist id="work-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
    </Card>
  );
}
