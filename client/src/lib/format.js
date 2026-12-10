const LOCALE = 'en-IN';

export const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const fmtShort = (d) => (d ? new Date(d).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }) : '—');
export const fmtTime = (d) => (d ? new Date(d).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }) : '');
/** "6:00 pm" (no leading zero) */
export const fmtClock = (d) => (d ? new Date(d).toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' }) : '');
export const fmtDT = (d) => (d ? `${fmtShort(d)}, ${fmtTime(d)}` : '—');
export const toInputDate = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

export function relTime(d) {
  if (!d) return '';
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d ago`;
  return fmtShort(d);
}

export function dayLabel(d) {
  const x = new Date(d); x.setHours(0, 0, 0, 0);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const diff = Math.round((t - x) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return fmtDate(d);
}

export const isOverdue = (d) => d && new Date(d).getTime() < new Date().setHours(0, 0, 0, 0);
export const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
export const cap = (s = '') => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');

export function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** Sort key for a floor: basements, ground, 1st, 2nd …, terrace on top (as the server orders them). */
export function floorLevel(floor) {
  const x = String(floor || '').toLowerCase();
  if (/foundation|footing|raft|pile|plinth/.test(x)) return -0.5;
  if (/basement|cellar|^b\s*\d|lower ground/.test(x)) { const n = x.match(/\d+/); return -(n ? Number(n[0]) : 1); }
  if (/ground|^gf$|stilt|podium/.test(x)) return 0;
  if (/terrace|roof|top/.test(x)) return 999;
  const n = x.match(/\d+/);
  return n ? Number(n[0]) : 500;
}

/**
 * The activities floor by floor (building first when there are several): [{ place, activities: [names] }].
 * An activity with no floor goes under "Floor not given".
 */
export function activitiesByFloor(acts) {
  const list = (acts || []).filter((a) => a && a.activity);
  const multi = new Set(list.map((a) => String(a.building || '').trim()).filter(Boolean)).size > 1;
  const sorted = list.map((a, i) => ({ a, i })).sort((x, y) => (multi ? String(x.a.building || '').localeCompare(String(y.a.building || ''), undefined, { numeric: true }) : 0)
    || (x.a.floor ? floorLevel(x.a.floor) : 1e4) - (y.a.floor ? floorLevel(y.a.floor) : 1e4) || x.i - y.i);
  const groups = [];
  for (const { a } of sorted) {
    const place = [multi ? String(a.building || '').trim() : '', a.floor || ''].filter(Boolean).join(' · ') || (multi ? 'Floor not given' : a.floor ? '' : 'Floor not given');
    let g = groups[groups.length - 1];
    if (!g || g.place !== place) { g = { place, activities: [] }; groups.push(g); }
    g.activities.push(a.activity);
  }
  return groups;
}

/**
 * What an AI update is about, in a few words. One or two activities are named with their floor; more become
 * "8 activities · Hospital 1A (5 floors)". `full` names every activity, `groups` lists them floor by floor.
 */
export function aboutActivities(acts) {
  const list = (acts || []).filter((a) => a && a.activity);
  const named = (a) => `${a.activity}${a.floor ? ` (${a.floor})` : ''}`;
  const full = list.map(named).join(', ');
  const groups = activitiesByFloor(list);
  if (list.length <= 2) return { short: full, full, groups, count: list.length };
  const byBuilding = new Map();
  for (const a of list) {
    const b = String(a.building || '').trim();
    if (!byBuilding.has(b)) byBuilding.set(b, new Set());
    if (a.floor) byBuilding.get(b).add(a.floor);
  }
  const where = byBuilding.size > 2 ? `${byBuilding.size} buildings` : [...byBuilding].map(([b, fl]) => {
    const floors = [...fl].sort((x, y) => floorLevel(x) - floorLevel(y));
    const f = floors.length > 2 ? `${floors.length} floors` : floors.join(', ');
    return b && f ? `${b} (${f})` : b || f;
  }).filter(Boolean).join(' · ');
  return { short: `${list.length} activities${where ? ` · ${where}` : ''}`, full, groups, count: list.length };
}
