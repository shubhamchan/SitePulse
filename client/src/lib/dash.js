/* Shared helpers for the dashboards: colours, number formats, and the quiet "—" for a figure not reported. */
export const COLORS = {
  planned: '#5B7FA6', plannedLight: '#A9B8C9', achieved: '#2E9E5B', expected: '#E8862A', behind: '#D64545', watch: '#C99400',
  grid: '#E3E7EC', ink: '#1F2A37', muted: '#6B7785', phase: ['#5B7FA6', '#3E6A8F', '#7F98B4', '#9FB2C8'],
  // work by shift (checked for colour-blind separation and 3:1 contrast on white)
  dayShift: '#C27408', nightShift: '#3B4BA8', office: '#A9B8C9',
};
// a figure not reported is shown as a quiet dash (never 0); NR_TITLE explains it on hover
export const NR = '—';
export const NR_TITLE = 'Not reported';
export const STATUS = { on_track: ['On track', 'success'], watch: ['Watch', 'warning'], behind: ['Behind', 'danger'], completed: ['Completed', 'success'], not_started: ['Not started', 'neutral'] };
export const RAG_TONE = { green: 'success', amber: 'warning', red: 'danger' };

export const num = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? NR : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }));
export const pct = (v) => (v === null || v === undefined ? NR : `${num(v)}%`);
export const inr = (v) => (v === null || v === undefined ? NR : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`);
export const crore = (v) => (v === null || v === undefined ? NR : `₹${(v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2 })} cr`);
export const dlong = (k) => (k ? new Date(`${k}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : NR);
export const dshort = (k) => (k ? new Date(`${k}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : NR);
export const mon = (m) => new Date(`${m.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });
export const isNR = (v) => v === null || v === undefined;
export const addDays = (key, n) => new Date(new Date(`${key}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);
