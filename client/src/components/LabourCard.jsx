/**
 * Labour present on site today for one building: the site engineer's OWN crew, by trade, from their home page.
 * Only this engineer sees these figures; the admin's building report adds up all engineers of the building per trade.
 * Saved to the engineer's record of the day (the one their daily chat report also writes), so nothing counts twice.
 */
import { useEffect, useState } from 'react';
import { FiPlus, FiUsers } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { fmtShort, fmtTime, fmtClock } from '../lib/format.js';
import { Card, ErrorBanner, Spinner, useToast } from './ui.jsx';

const keyOf = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, '_');
/** When the AI asks what the crew got done ("today at 6:00 pm", "tomorrow at 9:00 am"). */
function followUpText(f) {
  if (!f) return null;
  if (f.status === 'asked') return 'The AI has asked what your crew got done — please answer in your conversation.';
  if (f.status !== 'waiting' || !f.askAt) return null;
  const at = new Date(f.askAt);
  const today = new Date().toDateString() === at.toDateString();
  return f.shift === 'night'
    ? `Night shift: the AI will ask what your crew got done ${today ? 'this morning' : 'tomorrow morning'} at ${fmtClock(at)}.`
    : `The AI will ask what your crew got done today at ${fmtClock(at)}.`;
}
const total = (rows) => rows.reduce((s, r) => s + (r.value === '' || Number.isNaN(Number(r.value)) ? 0 : Number(r.value)), 0);

export default function LabourCard({ building }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [rows, setRows] = useState([]);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState('');
  const [dirty, setDirty] = useState(false);

  const fill = (trades, labour) => trades.map((t) => ({ key: t.key, label: t.label, value: labour?.[t.key] ?? '' }));
  const load = () => api.get(`/labour/${building._id}`).then((d) => {
    setData(d);
    setRows(fill(d.trades, d.mine));
    setDirty(false);
  }).catch(setError);
  useEffect(() => { load(); }, [building._id]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (i, v) => { setRows((r) => r.map((x, j) => (j === i ? { ...x, value: v } : x))); setDirty(true); };
  const copyLast = () => {
    const last = data?.last?.labour || {};
    setRows((r) => r.map((x) => ({ ...x, value: last[x.key] ?? '' })));
    setDirty(true);
  };
  const add = (name) => {
    const t = String(name || '').trim();
    if (!t) return;
    const same = (k) => k.label.toLowerCase() === t.toLowerCase() || k.key === keyOf(t);
    // an MEP engineer's crew is the building's MEP labour: civil trades are the civil engineers' to give
    const civil = (data?.civilTrades || []).find(same);
    if (civil) { toast(`${civil.label} is civil labour — your labour counts as the building's MEP labour, so enter only your MEP crew.`, { type: 'info' }); return; }
    const known = (data?.known || []).find(same);
    const key = known ? known.key : keyOf(t);
    if (rows.some((x) => x.key === key)) { toast(`${known ? known.label : t} is already in the list.`, { type: 'info' }); return; }
    setRows((r) => [...r, { key, label: known ? known.label : t, value: '' }]);
    setAdding('');
    setDirty(true);
  };

  const save = async () => {
    setError(null);
    const bad = rows.find((x) => x.value !== '' && (!Number.isInteger(Number(x.value)) || Number(x.value) < 0));
    if (bad) { setError(new Error(`${bad.label}: please enter a whole number of workers (0 or more).`)); return; }
    setSaving(true);
    try {
      const labour = Object.fromEntries(rows.filter((x) => x.value !== '').map((x) => [x.key, Number(x.value)]));
      const r = await api.put(`/labour/${building._id}`, { labour });
      setData((d) => ({ ...d, mine: r.mine, at: r.at, followUp: r.followUp || d.followUp }));
      setRows((list) => list.map((x) => ({ ...x, value: r.mine?.[x.key] ?? '' })));
      setDirty(false);
      toast(`Your ${r.group === 'mep' ? 'MEP ' : ''}labour of today saved (${r.total} workers).`, { type: 'success' });
    } catch (err) { setError(err); } finally { setSaving(false); }
  };

  const unused = (data?.known || []).filter((t) => !rows.some((x) => x.key === t.key));
  const last = data?.last;
  const entered = rows.some((x) => x.value !== '');
  const mep = data?.group === 'mep';
  return (
    <Card title={<><FiUsers className="inline-icon" /> {mep ? 'MEP labour' : 'Labour'} on site today · {building.name}</>}>
      {!data && !error ? <Spinner /> : (
        <div className="pm-card">
          {mep && <p className="labour-mep small"><strong>MEP engineer{data.work ? ` · ${data.work}` : ''}:</strong> your crew is counted in the building's <strong>MEP labour</strong> apart from the civil labour. Enter only your MEP trades.</p>}
          <p className="muted small">
            {data?.mine
              ? <>Your labour of today is saved{data.at ? ` (${fmtTime(data.at)})` : ''}. Change a number and save again — it replaces your earlier figure.</>
              : 'Not given today yet. Enter the workers of your crew present on site, trade by trade, and save.'}
            {' '}Please add your labour Present on site today({mep ? 'MEP engineers added up by trade' : 'all engineers added up by trade'}).
          </p>
          {followUpText(data?.followUp) && <p className="labour-follow small">{followUpText(data.followUp)}</p>}
          <ErrorBanner error={error} />
          <div className="table-wrap">
            <table className="table compact pm-edit">
              <thead><tr><th>Trade</th><th className="right">Workers today</th>{last && <th className="right muted">{fmtShort(last.date)}</th>}</tr></thead>
              <tbody>
                {rows.map((x, i) => (
                  <tr key={x.key}>
                    <td>{x.label}</td>
                    <td className="right"><input type="number" min="0" step="1" inputMode="numeric" aria-label={`${x.label} workers today`} value={x.value} onChange={(e) => change(i, e.target.value)} placeholder="0" /></td>
                    {last && <td className="right muted">{last.labour?.[x.key] ?? '—'}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th>Total</th><th className="right">{total(rows)}</th>{last && <th className="right muted">{Object.values(last.labour || {}).reduce((s, n) => s + (Number(n) || 0), 0)}</th>}</tr></tfoot>
            </table>
          </div>
          <div className="pm-add">
            <input list={`labour-trades-${building._id}`} value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add a trade (choose or type a new one)"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(adding); } }} aria-label="Trade to add" />
            <datalist id={`labour-trades-${building._id}`}>{unused.map((t) => <option key={t.key} value={t.label} />)}</datalist>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => add(adding)} disabled={!adding.trim()}><FiPlus /> Add</button>
            {last && !data?.mine && <button type="button" className="btn btn-secondary btn-sm" onClick={copyLast}>Same as {fmtShort(last.date)}</button>}
            <span className="pm-spacer" />
            <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving || !entered || (!dirty && !!data?.mine)}>{saving ? 'Saving…' : 'Save my labour'}</button>
          </div>
          <p className="muted small">A trade left empty means none of that trade from your crew today.</p>
        </div>
      )}
    </Card>
  );
}
