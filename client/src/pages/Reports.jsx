import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiDownload, FiFileText } from 'react-icons/fi';
import { api, downloadReportFile } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { fmtDT, fmtDate } from '../lib/format.js';
import { num } from '../lib/progress.js';
import { Card, EmptyState, ErrorBanner, PageHeader, SearchInput, Spinner, useToast } from '../components/ui.jsx';
import ActivitiesAbout from '../components/ActivitiesAbout.jsx';

/** The report's activities with their floors (an activity deleted since: its name only). */
const actsOf = (r) => { const a = (r.activities || []).filter((x) => x && x.activity); return a.length ? a : (r.activityNames || []).map((activity) => ({ activity })); };

/** Historical PowerPoint reports, one per completed AI conversation. */
export default function Reports() {
  const { isAdmin } = useAuth();
  const toast = useToast();
  const [project, setProject] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const projects = useAsync(() => api.get('/projects'), []);
  const query = new URLSearchParams(Object.entries({ project, from, to }).filter(([, v]) => v)).toString();
  const { data, error, loading, reload } = useAsync(() => api.get(`/reports${query ? `?${query}` : ''}`), [query]);
  useRealtime('report:ready', () => reload({ silent: true }));
  const [busyId, setBusyId] = useState(null);

  const shown = useMemo(() => (data || []).filter((r) => `${r.fileName} ${r.engineer?.name} ${r.project?.name} ${(r.activityNames || []).join(' ')} ${actsOf(r).map((a) => a.floor || '').join(' ')}`.toLowerCase().includes(q.toLowerCase())), [data, q]);
  const download = (r) => { setBusyId(r._id); downloadReportFile(r._id, r.fileName).then((n) => toast(`Downloaded ${n}`)).catch((e) => toast(e.message, { type: 'error' })).finally(() => setBusyId(null)); };

  return (
    <>
      <PageHeader title="Reports" subtitle="A PowerPoint report is generated and stored automatically after every completed AI conversation." />
      <ErrorBanner error={error} onRetry={reload} />
      <Card padded={false}>
        <div className="toolbar">
          <select className="select-compact" value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {(projects.data || []).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
          </select>
          <label className="date-filter">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="date-filter">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <SearchInput value={q} onChange={setQ} placeholder="Search activity, engineer or file" />
        </div>
        {loading && !data ? <Spinner /> : shown.length === 0 ? (
          <EmptyState icon={FiFileText} title="No reports found" text={(data || []).length ? 'Try another filter.' : 'Reports appear here when AI conversations are completed.'} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Report date</th><th>Activities</th>{isAdmin && <th>Engineer</th>}<th>Summary</th><th>File</th><th /></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r._id}>
                    <td className="nowrap"><strong>{fmtDate(`${r.reportDate}T12:00:00Z`)}</strong><div className="cell-sub">Generated {fmtDT(r.generatedAt)}</div></td>
                    <td><ActivitiesAbout activities={actsOf(r)} /><div className="cell-sub">{r.project?.name}</div></td>
                    {isAdmin && <td>{r.engineer?.name || '—'}</td>}
                    <td className="small">
                      {r.summary?.sameUnit && r.summary.actual != null && <div>Today {num(r.summary.actual)} / target {num(r.summary.target)} {r.summary.unit || ''}{r.summary.shortfall > 0 && <span className="danger-text"> · short {num(r.summary.shortfall)}</span>}</div>}
                      {r.summary?.overallPercent != null && <div className="muted">Overall {num(r.summary.overallPercent)}% complete</div>}
                      {r.summary?.delayed > 0 && <div className="danger-text">{r.summary.delayed} delayed activit{r.summary.delayed === 1 ? 'y' : 'ies'}</div>}
                      {r.summary?.actionItems > 0 && <div className="muted">{r.summary.actionItems} action item{r.summary.actionItems === 1 ? '' : 's'}</div>}
                      {r.conversation && <Link to={`/calls/${r.conversation._id || r.conversation}`}>Transcript</Link>}
                    </td>
                    <td className="file-cell"><span className="file-icon">PPT</span><span><span className="file-name">{r.fileName}</span><span className="cell-sub">{r.sizeBytes ? `${Math.round(r.sizeBytes / 1024)} KB` : ''}{r.version > 1 ? ` · version ${r.version}` : ''}</span></span></td>
                    <td className="row-actions"><button className="btn btn-secondary btn-sm" disabled={busyId === r._id} onClick={() => download(r)}><FiDownload /> {busyId === r._id ? 'Downloading…' : 'Download'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
