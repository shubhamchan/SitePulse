/* Helpers for activity progress figures returned by the API (schedule = planning.scheduleStatus). */
export const num = (v, d = 1) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }));
export const isQty = (a) => a?.measure === 'quantity';
export const unitOf = (a) => (isQty(a) ? a.unit || '' : '%');

export function plannedPercent(a) {
  const planned = a?.schedule?.planned;
  if (planned === null || planned === undefined) return null;
  if (!isQty(a)) return Math.round(planned * 10) / 10;
  return a.quantity ? Math.round((planned / a.quantity) * 1000) / 10 : null;
}

/** "465 / 1,216 piles" or "60%" */
export function actualText(a) {
  return isQty(a) ? `${num(a.completedQuantity)} / ${num(a.quantity)} ${a.unit || ''}`.trim() : `${num(a.progress)}%`;
}

/** "-50 piles (2.5 days)" style variance against plan */
export function varianceText(a) {
  const s = a?.schedule;
  if (!s || s.planned === null || s.planned === undefined || s.variance === null || s.variance === undefined) return 'No plan';
  const v = s.variance;
  const u = isQty(a) ? ` ${a.unit || ''}` : '%';
  const sign = v > 0 ? '+' : '';
  const days = s.daysBehind ? ` (${num(s.daysBehind)} day${s.daysBehind === 1 ? '' : 's'})` : '';
  return `${sign}${num(v)}${u}${v < 0 ? days : ''}`;
}

export const scheduleBadge = (a) => (a.status === 'completed' ? 'completed' : a.schedule?.behind ? 'behind' : a.status === 'not_started' ? 'not_started' : a.schedule?.variance > 0 ? 'ahead' : 'on_track');

export const CATEGORY_LABEL = {
  machinery: 'Machinery / equipment', manpower: 'Manpower', material: 'Material', weather: 'Weather', drawing: 'Drawings', approval: 'Approvals',
  payment: 'Payment', safety: 'Safety', quality: 'Quality', other: 'Other',
};
