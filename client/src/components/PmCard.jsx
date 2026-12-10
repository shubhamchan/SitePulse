/**
 * Plant & machinery of today for one building, kept up to date by the site engineer from their home page:
 * change the numbers (on site / working / breakdown), add equipment that is not in the list, remove a row.
 * Saved to the engineer's record of the day, so the building dashboard shows it at once.
 */
import { useEffect, useState } from 'react';
import { FiPlus, FiTrash2, FiTruck } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { fmtShort, fmtTime } from '../lib/format.js';
import { Card, ErrorBanner, Spinner, useToast } from './ui.jsx';

const blank = (type = '') => ({ type, on_site: '', working: '', breakdown: '' });
const asRows = (items) => (items || []).map((x) => ({ type: x.type, on_site: x.on_site ?? '', working: x.working ?? '', breakdown: x.breakdown ?? '' }));

export default function PmCard({ building }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [rows, setRows] = useState([]);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState('');
  const [dirty, setDirty] = useState(false);

  const load = () => api.get(`/pm/${building._id}`).then((d) => {
    setData(d);
    // today's list; else start from the last one reported (to change what moved), else empty
    setRows(asRows(d.items.length ? d.items : d.last?.items || []));
    setDirty(false);
  }).catch(setError);
  useEffect(() => { load(); }, [building._id]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (i, k, v) => { setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x))); setDirty(true); };
  const remove = (i) => { setRows((r) => r.filter((_, j) => j !== i)); setDirty(true); };
  const add = (type) => {
    const t = String(type || '').trim();
    if (!t) return;
    if (rows.some((x) => x.type.toLowerCase() === t.toLowerCase())) { toast(`${t} is already in the list.`, { type: 'info' }); return; }
    setRows((r) => [...r, blank(t)]);
    setAdding('');
    setDirty(true);
  };

  const save = async () => {
    setError(null);
    setSaving(true);
    try {
      const items = rows.filter((x) => x.type && x.on_site !== '').map((x) => ({ type: x.type, on_site: Number(x.on_site), working: x.working === '' ? undefined : Number(x.working), breakdown: x.breakdown === '' ? undefined : Number(x.breakdown) }));
      const r = await api.put(`/pm/${building._id}`, { items });
      setData((d) => ({ ...d, items: r.items, by: r.by, at: r.at }));
      setRows(asRows(r.items));
      setDirty(false);
      toast("Today's plant & machinery saved.", { type: 'success' });
    } catch (err) { setError(err); } finally { setSaving(false); }
  };

  const unused = (data?.types || []).filter((t) => !rows.some((x) => x.type.toLowerCase() === t.toLowerCase()));
  const fromLast = data && !data.items.length && data.last;
  return (
    <Card title={<><FiTruck className="inline-icon" /> Plant &amp; machinery today · {building.name}</>}>
      {!data && !error ? <Spinner /> : (
        <div className="pm-card">
          <p className="muted small">
            {data?.items.length
              ? <>Recorded for the building today{data.by ? <> by <strong>{data.by}</strong></> : ''}{data.at ? ` at ${fmtTime(data.at)}` : ''}. Change a number or add equipment, then save — this is the building's one list, so nothing is counted twice.</>
              : fromLast ? `Not given today yet — the list below is from ${fmtShort(data.last.date)}. Change what is different and save.` : 'Not given today yet. Add the equipment on site and save.'}
            {' '}Rows without "on site" are left out.
          </p>
          <ErrorBanner error={error} />
          <div className="table-wrap">
            <table className="table compact pm-edit">
              <thead><tr><th>Equipment</th><th className="right">On site</th><th className="right">Working</th><th className="right">Breakdown</th><th aria-label="Remove" /></tr></thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={5} className="muted">No equipment yet — add it below.</td></tr>}
                {rows.map((x, i) => (
                  <tr key={`${x.type}-${i}`}>
                    <td>{x.type}</td>
                    {['on_site', 'working', 'breakdown'].map((k) => (
                      <td key={k} className="right"><input type="number" min="0" step="1" inputMode="numeric" aria-label={`${x.type} ${k.replace('_', ' ')}`} value={x[k]} onChange={(e) => change(i, k, e.target.value)} placeholder={k === 'on_site' ? '0' : 'auto'} /></td>
                    ))}
                    <td><button type="button" className="icon-btn" aria-label={`Remove ${x.type}`} title="Remove" onClick={() => remove(i)}><FiTrash2 /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pm-add">
            <input list={`pm-types-${building._id}`} value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add equipment (choose or type a new one)"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(adding); } }} aria-label="Equipment to add" />
            <datalist id={`pm-types-${building._id}`}>{unused.map((t) => <option key={t} value={t} />)}</datalist>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => add(adding)} disabled={!adding.trim()}><FiPlus /> Add</button>
            <span className="pm-spacer" />
            <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving || (!dirty && data?.items.length > 0)}>{saving ? 'Saving…' : "Save today's P&M"}</button>
          </div>
          <p className="muted small">Working and breakdown can be left empty: working = on site, breakdown = on site - working.</p>
        </div>
      )}
    </Card>
  );
}
