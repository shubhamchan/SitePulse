import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiCheck, FiCheckSquare, FiRotateCcw } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { fmtShort, fmtDT, cap } from '../lib/format.js';
import { CATEGORY_LABEL } from '../lib/progress.js';
import { Badge, Card, EmptyState, ErrorBanner, PageHeader, SearchInput, Segmented, Spinner, useToast } from '../components/ui.jsx';
import HoverText from '../components/HoverText.jsx';

/** Pending and closed action items agreed in AI conversations (machinery, manpower, material…). */
export default function ActionItems() {
  const toast = useToast();
  const [status, setStatus] = useState('open');
  const [project, setProject] = useState('');
  const [q, setQ] = useState('');
  const [building, setBuilding] = useState('');
  const projects = useAsync(() => api.get('/projects'), []);
  const query = new URLSearchParams(Object.entries({ status: status === 'all' ? '' : status, project }).filter(([, v]) => v)).toString();
  const { data, error, loading, reload } = useAsync(() => api.get(`/analytics/actions${query ? `?${query}` : ''}`), [query]);
  useRealtime('call:update', () => reload({ silent: true }));

  const placeText = (o) => [o.place?.building, o.place?.floor].filter(Boolean).join(' · ');
  // the buildings of the items listed (to show one building's items)
  const buildings = useMemo(() => [...new Set((data || []).map((o) => o.place?.building).filter(Boolean))].sort(), [data]);
  const shown = useMemo(() => (data || [])
    .filter((o) => !building || o.place?.building === building)
    .filter((o) => `${o.description} ${o.responsible} ${o.workItem?.activity} ${o.engineer?.name} ${placeText(o)}`.toLowerCase().includes(q.toLowerCase())), [data, q, building]);
  const setItem = (o, patch, msg) => api.patch(`/openitems/${o._id}`, patch).then(() => { toast(msg); reload({ silent: true }); }).catch((e) => toast(e.message, { type: 'error' }));

  return (
    <>
      <PageHeader title="Action items" subtitle="Recovery actions and follow-ups agreed with engineers. Open items are asked about again in the next AI conversation." />
      <ErrorBanner error={error} onRetry={reload} />
      <Card padded={false}>
        <div className="toolbar">
          <Segmented value={status} onChange={setStatus} options={[{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }, { value: 'all', label: 'All' }]} />
          <select className="select-compact" value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {(projects.data || []).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
          </select>
          {buildings.length > 1 && (
            <select className="select-compact" value={building} onChange={(e) => setBuilding(e.target.value)} aria-label="Building">
              <option value="">All buildings</option>
              {buildings.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          )}
          <SearchInput value={q} onChange={setQ} placeholder="Search action, building, activity or person" />
        </div>
        {loading && !data ? <Spinner /> : shown.length === 0 ? <EmptyState icon={FiCheckSquare} title={status === 'open' ? 'No open action items' : 'Nothing found'} /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Action</th><th>Building</th><th>Reported by</th><th>Responsible</th><th>Due</th><th>Status</th><th /></tr></thead>
              <tbody>
                {shown.map((o) => (
                  <tr key={o._id} className={o.status === 'closed' ? 'is-closed' : ''}>
                    <td className="action-desc"><span className="action-desc-line"><span className={`cat-dot cat-${o.category}`} /><HoverText text={o.description} /></span><div className="cell-sub">{CATEGORY_LABEL[o.category] || cap(o.category)}{o.workItem ? <> · <Link to={`/activities/${o.workItem._id}`}>{o.workItem.activity}</Link></> : null}</div></td>
                    <td>{o.place?.building || '—'}<div className="cell-sub">{[o.place?.floor, o.project?.name].filter(Boolean).join(' · ')}</div></td>
                    <td className="nowrap">{o.engineer?.name || <span className="muted">Project office</span>}<div className="cell-sub">{fmtDT(o.createdAt)}</div></td>
                    <td className="action-resp">{o.responsible ? <HoverText text={o.responsible} /> : <span className="danger-text">Not assigned</span>}</td>
                    <td className={`nowrap ${o.overdue ? 'danger-text' : ''}`}>{fmtShort(o.dueDate)}</td>
                    <td>{o.status === 'closed' ? <Badge value="closed" /> : o.escalate ? <Badge value="escalate" /> : o.overdue ? <Badge value="overdue" /> : <Badge value="open" />}</td>
                    <td className="row-actions">
                      {o.status === 'open'
                        ? <button className="btn btn-ghost btn-sm" onClick={() => setItem(o, { status: 'closed', closedAt: new Date() }, 'Action item closed')}><FiCheck /> Close</button>
                        : <button className="btn btn-ghost btn-sm" onClick={() => setItem(o, { status: 'open', closedAt: null }, 'Action item reopened')}><FiRotateCcw /> Reopen</button>}
                    </td>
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
