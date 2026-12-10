/**
 * The project office fills in figures the engineer did not report for a day (shown as "—" on the dashboards).
 *
 * POST /api/daily-records/fill   (admin)
 *   { building, date: 'YYYY-MM-DD', values: { piles_today, piles_cumulative, rigs_working, invoice_inr,
 *     labour: { mason: 12, … }, pm: [{ type, on_site, working, breakdown }], concrete: [{ element, qty_m3 }] } }
 *
 *  - only what is missing is filled: a figure the engineer already gave for that day is never overwritten or
 *    added to (the day's records are added up on the dashboards, so a second figure would count twice);
 *  - the figures go into that day's record (a new one, source "admin", when there is none), and every one is
 *    noted in its confirmations as entered by the admin, so the dashboards and reports can tell them apart;
 *  - labour is the civil labour, kept in the office's own record of the day: it counts until an engineer gives
 *    theirs (an MEP engineer's crew is the building's MEP labour, counted apart, and does not fill this gap).
 */
const router = require('express').Router();
const { DailyRecord, Building } = require('../models');
const wrap = require('../utils/wrap');
const P = require('../services/planning');
const { requireRole } = require('../middleware/auth');

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NUMS = ['piles_today', 'piles_cumulative', 'rigs_working', 'invoice_inr'];
const PM_FIELDS = ['on_site', 'working', 'breakdown'];

/** A count or amount: a number from 0 up, or undefined when left empty. Throws on anything else. */
function figure(v, what) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw Object.assign(new Error(`${what}: please enter a number (0 or more).`), { status: 400 });
  return n;
}

router.post('/fill', requireRole('admin'), wrap(async (req, res) => {
  const { building: buildingId, date, values = {} } = req.body || {};
  if (!DAY.test(String(date || ''))) return res.status(400).json({ error: 'Please give the date as YYYY-MM-DD.' });
  const today = P.dayKey(); // the site's day (its time zone), not UTC
  if (date > today) return res.status(400).json({ error: 'Figures can only be entered for today or an earlier day.' });
  const building = await Building.findById(buildingId).lean().catch(() => null);
  if (!building) return res.status(404).json({ error: 'Building not found' });

  let wanted;
  try {
    wanted = {
      nums: Object.fromEntries(NUMS.map((k) => [k, figure(values[k], k.replace(/_/g, ' '))]).filter(([, v]) => v !== undefined)),
      labour: Object.fromEntries(Object.entries(values.labour || {}).map(([k, v]) => [String(k).trim().toLowerCase().replace(/\s+/g, '_'), figure(v, `labour ${k}`)]).filter(([k, v]) => k && v !== undefined)),
      pm: (Array.isArray(values.pm) ? values.pm : []).map((p) => ({
        type: String(p.type || '').trim(), ...Object.fromEntries(PM_FIELDS.map((f) => [f, figure(p[f], `${p.type} ${f.replace('_', ' ')}`)]).filter(([, v]) => v !== undefined)),
      })).filter((p) => p.type && PM_FIELDS.some((f) => p[f] !== undefined)),
      concrete: (Array.isArray(values.concrete) ? values.concrete : [])
        .map((c) => ({ element: String(c.element || '').trim() || 'Not specified', qty_m3: figure(c.qty_m3, 'concrete m³') }))
        .filter((c) => c.qty_m3 !== undefined),
    };
  } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  for (const p of wanted.pm) {
    if (p.working !== undefined && p.on_site !== undefined && p.working > p.on_site) return res.status(400).json({ error: `${p.type}: working (${p.working}) cannot be more than on site (${p.on_site}).` });
  }
  if (!Object.keys(wanted.nums).length && !Object.keys(wanted.labour).length && !wanted.pm.length && !wanted.concrete.length) return res.status(400).json({ error: 'Please enter at least one figure.' });

  // what the day already has (all records of the building for that day): only the gaps are filled
  const dayRecs = await DailyRecord.find({ building: building._id, date }).sort({ createdAt: 1 });
  const has = (get) => dayRecs.some((r) => { const v = get(r); return v !== undefined && v !== null; });
  // the office fills the civil labour: an MEP engineer's crew is the building's MEP labour, counted apart
  const hasLabour = dayRecs.some((r) => r.labourGroup !== 'mep' && r.labour && typeof r.labour === 'object' && Object.keys(r.labour).length);
  const hasPm = dayRecs.some((r) => Array.isArray(r.pm) && r.pm.length);
  const skipped = [];
  const filled = [];

  // what is filled in, then written into the day's first record (or a new one from the office)
  const patch = {};
  const confirmations = [];
  const note = `Entered by ${req.user.name} (project office) — not reported by the engineer`;
  const put = (field, value) => { patch[field] = value; confirmations.push({ field, previous: null, value, note }); filled.push(field); };

  for (const [k, v] of Object.entries(wanted.nums)) {
    if (has((r) => r[k])) skipped.push(k);
    else put(k, v);
  }
  if (Object.keys(wanted.labour).length) {
    if (hasLabour) skipped.push('labour');
    else {
      put('labour', { ...wanted.labour });
      // the office's figure stands in for the engineers': it counts only until an engineer gives their labour
      Object.assign(patch, { labourAt: new Date(), labourByOffice: true });
    }
  }
  if (wanted.pm.length) {
    if (hasPm) skipped.push('pm');
    else {
      put('pm', wanted.pm.map((p) => ({ type: p.type, on_site: p.on_site ?? 0, working: p.working ?? 0, breakdown: p.breakdown ?? Math.max(0, (p.on_site ?? 0) - (p.working ?? 0)) })));
      Object.assign(patch, { pmAt: new Date(), pmBy: req.user.name, pmShared: true }); // the building's list of the day (the latest counts)
    }
  }
  if (wanted.concrete.length) {
    if (has((r) => r.concrete)) skipped.push('concrete');
    else put('concrete', wanted.concrete);
  }
  if (!filled.length) return res.status(409).json({ error: 'These figures were already reported for that day, so nothing was changed.', skipped });

  // the figures go into the day's first record — labour into the office's own record of the day (no engineer):
  // an engineer's record holds only their own crew, which they can still give or change
  const into = patch.labour ? dayRecs.find((r) => !r.engineer) : dayRecs[0];
  let record;
  if (into) {
    const rec = into;
    Object.assign(rec, patch);
    for (const k of Object.keys(patch)) rec.markModified(k);
    rec.confirmations = [...(rec.confirmations || []), ...confirmations];
    await rec.save();
    record = rec.toObject ? rec.toObject() : rec;
  } else {
    record = await DailyRecord.create({ project: building.project, building: building._id, buildingName: building.name, date, source: 'admin', ...patch, confirmations });
    record = record.toObject ? record.toObject() : record;
  }
  res.json({ ok: true, record, filled, skipped });
}));

module.exports = router;
