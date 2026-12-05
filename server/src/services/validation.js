/**
 * Validation of anything that is about to be saved:
 *  - structured JSON extracted by the LLM (hints for the question engine)
 *  - progress-update records
 *  - activity data entered by the admin
 * Invalid values are dropped (never guessed).
 */
const REASONS = ['machinery', 'manpower', 'material', 'weather', 'drawing', 'approval', 'payment', 'safety', 'quality', 'other'];
const KINDS = ['daily', 'cumulative'];

const finite = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const nonNeg = (v, max = 1e7) => { const x = finite(v); return Number.isFinite(x) && x >= 0 && x <= max ? Math.round(x * 100) / 100 : null; };
const validDate = (v) => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d; };

/** Keeps only fields that match the expected answer type and pass range checks. */
function validateHints(raw, expectation = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  const type = expectation.type;
  if (type === 'quantity') {
    const total = Number(expectation.totalQuantity) || null;
    const max = total ? total * 2 : 1e7;
    const q = nonNeg(raw.quantity, max);
    if (q !== null) {
      out.quantity = q;
      if (KINDS.includes(raw.quantityKind)) out.quantityKind = raw.quantityKind;
    }
    const d = nonNeg(raw.dailyQuantity, max);
    const c = nonNeg(raw.cumulativeQuantity, max);
    if (d !== null) out.dailyQuantity = d;
    if (c !== null) out.cumulativeQuantity = c;
  }
  if (type === 'percent') {
    const p = nonNeg(raw.percent, 100);
    if (p !== null) out.percent = p;
  }
  if (type === 'count') {
    const n = nonNeg(raw.count, 10000);
    if (n !== null && Number.isInteger(n)) out.count = n;
  }
  if (type === 'date') {
    const d = validDate(raw.date);
    if (d) {
      const years = Math.abs(d.getTime() - Date.now()) / (365 * 864e5);
      if (years < 5) out.date = d.toISOString();
    }
  }
  if (type === 'yes_no' && typeof raw.yesNo === 'boolean') out.yesNo = raw.yesNo;
  if (type === 'reason' && REASONS.includes(raw.reasonCategory)) out.reasonCategory = raw.reasonCategory;
  return Object.keys(out).length ? out : null;
}

/** Cleans a progress-update document before it is written. */
function sanitizeProgressUpdate(data) {
  const out = { ...data };
  for (const k of ['totalQuantity', 'previousQuantity', 'todayQuantity', 'cumulativeQuantity', 'remainingQuantity', 'plannedTarget', 'tomorrowTarget', 'plannedToDate', 'previousPercent', 'currentPercent']) {
    if (out[k] === undefined) continue;
    out[k] = out[k] === null ? null : nonNeg(out[k]);
  }
  for (const k of ['shortfall', 'scheduleVariance', 'achievementPct']) {
    if (out[k] === undefined || out[k] === null) continue;
    const x = finite(out[k]);
    out[k] = Number.isFinite(x) ? Math.round(x * 10) / 10 : null;
  }
  for (const k of ['expectedRecoveryDate', 'expectedCompletionDate']) if (out[k] !== undefined) out[k] = validDate(out[k]);
  for (const k of ['equipment', 'manpower', 'material']) {
    if (out[k] && out[k].expectedDate !== undefined) out[k] = { ...out[k], expectedDate: validDate(out[k].expectedDate) };
  }
  if (out.equipment && out.equipment.operational !== undefined) out.equipment.operational = Boolean(out.equipment.operational);
  if (out.manpower && out.manpower.additionalRequired !== undefined) out.manpower.additionalRequired = nonNeg(out.manpower.additionalRequired, 10000);
  if (out.totalQuantity && out.cumulativeQuantity > out.totalQuantity) {
    out.flags = [...new Set([...(out.flags || []), 'conflict'])];
  }
  return out;
}

/** Validates activity data from the admin form. Returns { data, errors }. */
function validateActivity(body, { partial = false } = {}) {
  const errors = [];
  const data = {};
  const str = (k, max = 200) => { if (body[k] !== undefined) data[k] = String(body[k] ?? '').trim().slice(0, max); };
  ['activity', 'code', 'unit', 'building', 'floor', 'category', 'responsiblePerson'].forEach((k) => str(k));
  str('description', 2000);
  if (!partial && !data.activity) errors.push('Activity name is required');
  if (body.measure !== undefined) {
    if (!['quantity', 'percent'].includes(body.measure)) errors.push('Measure must be "quantity" or "percent"');
    else data.measure = body.measure;
  }
  for (const k of ['quantity', 'completedQuantity', 'dailyTarget', 'progress']) {
    if (body[k] === undefined || body[k] === '' || body[k] === null) { if (body[k] === null || body[k] === '') data[k] = undefined; continue; }
    const v = nonNeg(body[k], k === 'progress' ? 100 : 1e7);
    if (v === null) errors.push(`${k} must be a number of 0 or more${k === 'progress' ? ' and at most 100' : ''}`);
    else data[k] = v;
  }
  if (body.countsAsConcrete !== undefined) data.countsAsConcrete = body.countsAsConcrete === null || body.countsAsConcrete === '' ? null : Boolean(body.countsAsConcrete);
  const measure = data.measure || body.measure;
  if (measure === 'quantity') {
    if (!partial && !(data.quantity > 0)) errors.push('Total quantity is required for a quantity activity');
    if (!partial && !data.unit) errors.push('Unit is required for a quantity activity (e.g. piles, cum, sqm)');
    if (data.quantity && data.completedQuantity > data.quantity) errors.push('Completed quantity cannot be more than the total quantity');
    if (data.quantity && data.dailyTarget > data.quantity) errors.push('Daily target cannot be more than the total quantity');
  }
  for (const k of ['plannedStart', 'plannedDate']) {
    if (body[k] === undefined) continue;
    if (body[k] === '' || body[k] === null) { data[k] = null; continue; }
    const d = validDate(body[k]);
    if (!d) errors.push(`${k === 'plannedStart' ? 'Planned start' : 'Planned finish'} is not a valid date`);
    else data[k] = d;
  }
  if (data.plannedStart && data.plannedDate && data.plannedDate < data.plannedStart) errors.push('Planned finish must be after planned start');
  if (body.responsibleEngineer !== undefined) data.responsibleEngineer = body.responsibleEngineer || null;
  if (body.milestone !== undefined) data.milestone = body.milestone || null;
  if (body.status !== undefined) {
    if (!['not_started', 'in_progress', 'completed', 'on_hold'].includes(body.status)) errors.push('Invalid status');
    else data.status = body.status;
  }
  if (body.dailyTargets !== undefined) {
    data.dailyTargets = (Array.isArray(body.dailyTargets) ? body.dailyTargets : [])
      .filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.date) && nonNeg(t.quantity) !== null)
      .map((t) => ({ date: t.date, quantity: nonNeg(t.quantity) }));
  }
  return { data, errors };
}

module.exports = { validateHints, sanitizeProgressUpdate, validateActivity, REASONS };
