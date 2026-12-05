/* "Where this data comes from": what feeds each dashboard, per building, and what is still missing. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { FiChevronDown, FiChevronRight, FiInfo, FiCheckCircle, FiAlertCircle } from 'react-icons/fi';
import { dshort } from '../lib/dash.js';
import { useAuth } from '../lib/auth.jsx';

const HOW = {
  portfolio: [
    'Concrete (m³) of a building adds up every floor: either the concrete activities in m³ on any floor of that building (Projects → activities, updated in the AI conversations), or the concrete in the engineer\'s daily site report.',
    'Slab area, slab cycle, program and CSR manpower come from the daily site report and the building\'s master data (Buildings page).',
  ],
  building: [
    'Concrete: all floors of the building added together. The floor-wise chart shows what each floor contributed.',
    'Piles, slabs, labour, P&M, invoice and hindrances come from the engineer\'s daily site report; targets and program from the Buildings page.',
  ],
  safety: [
    'STS approval % and incidents / near misses come only from the engineer\'s daily site report (the AI asks: "how many STS were raised and how many approved?", "any incidents or near misses?").',
    'Observations (open, closed, overdue, on-time %) come from the daily site report and from safety issues raised in activity conversations. On-time % needs a target date on the observation.',
    'To start: Buildings → add the building and assign its site engineer → the engineer taps "Start today\'s site report" (or run an AI update round / the automatic daily round). The graphs fill in the same day.',
  ],
  procurement: [
    'Requests, POs, deliveries, shortages and stock come from the daily site report (stock is asked on Mondays and whenever something is short).',
    'The 3-month requirement uses the building\'s concrete forecast; materials, lead times and opening stock are set on the Buildings page.',
  ],
};

export default function DataSources({ kind, sources = [], defaultOpen = false }) {
  const { isAdmin } = useAuth();
  const [open, setOpen] = useState(defaultOpen);
  const missing = sources.filter((s) => (kind === 'safety' ? !s.safetyReports : !s.dailyReports && !(s.concreteFrom === 'activities' && s.concreteActivities)));
  return (
    <section className="card data-sources no-print">
      <button type="button" className="ds-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <FiInfo className="inline-icon" /> <strong>Where this data comes from</strong>
        {missing.length > 0 && <span className="ds-warn">{missing.length} building{missing.length === 1 ? '' : 's'} without {kind === 'safety' ? 'safety reports' : 'data'} yet</span>}
        <span className="ds-toggle">{open ? <FiChevronDown /> : <FiChevronRight />}</span>
      </button>
      {open && (
        <div className="ds-body">
          <ul className="ds-how">{HOW[kind].map((t) => <li key={t}>{t}</li>)}</ul>
          {sources.length > 0 && (
            <div className="table-wrap">
              <table className="table compact">
                <thead><tr><th>Building</th><th>Set up</th><th>Site engineer</th><th>Daily site reports</th>{kind === 'safety' ? <><th>With safety figures</th><th>Observations</th></> : <th>Concrete comes from</th>}</tr></thead>
                <tbody>{sources.map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.building}</strong>{s.project && <div className="muted small">{s.project}</div>}</td>
                    <td>{s.auto
                      ? <span className="warning-text small"><FiAlertCircle className="inline-icon" /> From project activities only{isAdmin && <> · <Link to={`/buildings/new?name=${encodeURIComponent(s.building)}`}>add on Buildings page</Link></>}</span>
                      : <span className="success-text small"><FiCheckCircle className="inline-icon" /> Buildings page</span>}</td>
                    <td>{s.engineer || <span className="warning-text small">Not assigned</span>}</td>
                    <td>{s.dailyReports ? `${s.dailyReports} · last ${dshort(s.lastDailyReport)}` : <span className="warning-text small">None yet</span>}</td>
                    {kind === 'safety' ? (
                      <>
                        <td>{s.safetyReports ? s.safetyReports : <span className="warning-text small">None yet — STS % needs the daily site report</span>}</td>
                        <td>{s.safetyItems ?? 0}</td>
                      </>
                    ) : (
                      <td className="small">
                        {s.concreteFrom === 'activities'
                          ? <>Activities in m³ on {s.concreteFloors.length ? `${s.concreteFloors.length} floor${s.concreteFloors.length === 1 ? '' : 's'} (${s.concreteFloors.join(', ')})` : 'the building'} — all added together{s.lastActivityUpdate ? ` · last update ${dshort(s.lastActivityUpdate)}` : ''}</>
                          : s.dailyReports ? 'Daily site report' : <span className="warning-text">No concrete data yet</span>}
                        {s.planIncomplete && <div className="warning-text">Some concrete activities have no planned dates, so "planned" is partial.</div>}
                        {s.concreteByPercent?.length > 0 && <div className="warning-text">Tracked in % only, not counted in m³: {s.concreteByPercent.join(', ')}. Edit the activity and switch it to Quantity in cum to count it.</div>}
                      </td>
                    )}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <p className="muted small">Formulas and defaults: <code>server/src/config/formulas.js</code> · worked examples in <code>docs/FORMULAS.md</code>.</p>
        </div>
      )}
    </section>
  );
}
