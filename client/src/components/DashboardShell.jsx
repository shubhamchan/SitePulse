/* Frame shared by the four dashboards: filters, export to PPT / PDF, "Data as of". */
import { useState } from 'react';
import { FiDownload, FiPrinter, FiRefreshCw } from 'react-icons/fi';
import { useAuth } from '../lib/auth.jsx';
import { downloadFile } from '../lib/api.js';
import { dlong } from '../lib/dash.js';
import { PageHeader, Spinner, ErrorBanner, useToast } from './ui.jsx';

export const toQuery = (f) => new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])).toString();

/** Date range + project + buildings filters. single: one building (Building progress). */
export function DashFilters({ meta, value, onChange, single = false, range = true }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  const buildings = (meta?.buildings || []).filter((b) => !value.project || String(b.project) === String(value.project));
  const toggle = (id) => {
    const cur = value.buildings || [];
    set('buildings', cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  };
  return (
    <div className="dash-filters no-print">
      {range && <label className="dash-filter"><span>From</span><input type="date" value={value.from || ''} max={value.to || undefined} onChange={(e) => set('from', e.target.value)} /></label>}
      <label className="dash-filter"><span>{range ? 'To (as of)' : 'As of'}</span><input type="date" value={value.to || ''} onChange={(e) => set('to', e.target.value)} /></label>
      {!single && (meta?.projects || []).length > 1 && (
        <label className="dash-filter"><span>Project</span>
          <select value={value.project || ''} onChange={(e) => onChange({ ...value, project: e.target.value, buildings: [] })}>
            <option value="">All projects</option>
            {meta.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      {single && (meta?.buildings || []).length > 1 && (
        <label className="dash-filter"><span>Building</span>
          <select value={value.building || ''} onChange={(e) => set('building', e.target.value)}>
            {meta.buildings.map((b) => <option key={b.id} value={b.id}>{b.name}{b.projectName ? ` · ${b.projectName}` : ''}</option>)}
          </select>
        </label>
      )}
      {!single && buildings.length > 1 && (
        <div className="dash-filter dash-chips" role="group" aria-label="Buildings">
          <span>Buildings</span>
          <div>
            {buildings.map((b) => (
              <button key={b.id} type="button" className={`chip ${!(value.buildings || []).length || (value.buildings || []).includes(b.id) ? 'chip-on' : ''}`} onClick={() => toggle(b.id)}>{b.name}</button>
            ))}
          </div>
        </div>
      )}
      {(value.from || value.to || value.project || (value.buildings || []).length) ? <button type="button" className="link" onClick={() => onChange(single ? { building: value.building } : {})}>Reset</button> : null}
    </div>
  );
}

export default function DashboardShell({ kind, title, subtitle, data, loading, error, reload, filters, query, children, exportUrl, noPpt = false }) {
  const { isAdmin } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const exportPpt = async () => {
    setBusy(true);
    try {
      const name = await downloadFile(`${exportUrl || `/dashboards/${kind}/export.pptx`}?${query}`, `Site-${kind}-dashboard.pptx`);
      toast(`Downloaded ${name}`, { type: 'success' });
    } catch (e) { toast(e.message, { type: 'error' }); } finally { setBusy(false); }
  };
  const exportPdf = () => {
    const old = document.title;
    document.title = `Site ${title} ${data?.asOf || ''}`.trim();
    setTimeout(() => { window.print(); document.title = old; }, 50);
  };
  return (
    <div className={`dashboard dash-${kind}`}>
      <PageHeader
        eyebrow="Dashboards"
        title={title}
        subtitle={[subtitle, data?.asOf ? `Data as of ${dlong(data.asOf)}` : null].filter(Boolean).join(' · ')}
        actions={(
          <>
            <button className="btn btn-ghost no-print" onClick={() => reload()} title="Refresh"><FiRefreshCw /> Refresh</button>
            {isAdmin && <button className="btn btn-ghost no-print" onClick={exportPdf} disabled={!data}><FiPrinter /> Export to PDF</button>}
            {isAdmin && !noPpt && <button className="btn btn-primary no-print" onClick={exportPpt} disabled={!data || busy}><FiDownload /> {busy ? 'Preparing…' : 'Export to PPT'}</button>}
          </>
        )}
      />
      {filters}
      {error && <ErrorBanner error={error} onRetry={reload} />}
      {loading && !data ? <Spinner label="Loading dashboard…" /> : data ? <div className={`dash-body ${loading ? 'is-loading' : ''}`}>{children}</div> : null}
      <div className="print-only print-foot">Site · {title} · Data as of {dlong(data?.asOf)}</div>
    </div>
  );
}

/** KPI tile. tone: success | warning | danger | neutral */
export function Kpi({ label, value, sub, tone = 'neutral' }) {
  return (
    <div className={`dkpi dkpi-${tone}`}>
      <span className="dkpi-label">{label}</span>
      <strong className="dkpi-value">{value}</strong>
      {sub && <small className="dkpi-sub">{sub}</small>}
    </div>
  );
}
