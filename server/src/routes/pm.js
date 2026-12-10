/**
 * Plant & machinery of today, kept up to date by the site engineers from their home page (and by the admin).
 *
 * The building has ONE list of equipment per day: whoever updates it sees what is recorded for the building today
 * (all reports together) and changes it — so two engineers never count the same machines twice. The latest
 * update of the day is the building's P&M (a daily report that gives P&M after it takes over again).
 *
 * GET /api/pm/mine           → the buildings this engineer keeps P&M for: the ones they report for, and the ones
 *                               where they have activities  [{ _id, name, project }]
 * GET /api/pm/:buildingId    → { building, date, items, by, at, last, types }
 *   items: the building's P&M recorded today (empty when none yet); by / at: who gave it and when
 *   last: the latest earlier day's list (to start from); types: the equipment to choose from
 * PUT /api/pm/:buildingId    { items: [{ type, on_site, working, breakdown }] }
 *   the building's P&M for today, as edited (a new equipment type is added just by naming it)
 */
const router = require('express').Router();
const { DailyRecord, Building, Project } = require('../models');
const wrap = require('../utils/wrap');
const P = require('../services/planning');
const F = require('../config/formulas');
const daily = require('../services/dailyRecords');

const FIELDS = ['on_site', 'working', 'breakdown'];
const uniq = (list) => { const seen = new Set(); return list.filter((t) => { const k = String(t || '').toLowerCase(); if (!t || seen.has(k)) return false; seen.add(k); return true; }); };

/** The building, when this user may keep its P&M: the admin, or an engineer who reports for it or works in it. */
async function allowed(req) {
  const building = await Building.findById(req.params.buildingId).lean().catch(() => null);
  if (!building) return { status: 404, error: 'Building not found' };
  if (req.user.role === 'admin') return { building };
  const mine = await daily.pmBuildingsOf(req.user._id);
  if (!mine.some((b) => String(b._id) === String(building._id))) return { status: 403, error: 'You can only update the plant & machinery of a building you work in.' };
  return { building };
}

router.get('/mine', wrap(async (req, res) => {
  const list = req.user.role === 'admin' ? [] : await daily.pmBuildingsOf(req.user._id);
  const projects = new Map((await Project.find({ _id: { $in: list.map((b) => b.project) } }).select('name').lean()).map((p) => [String(p._id), p.name]));
  res.json(list.map((b) => ({ _id: b._id, name: b.name, project: { _id: b.project, name: projects.get(String(b.project)) || null } })));
}));

router.get('/:buildingId', wrap(async (req, res) => {
  const a = await allowed(req);
  if (a.error) return res.status(a.status).json({ error: a.error });
  const { building } = a;
  const date = P.dayKey();
  // today: every record of the building for the day, as the dashboard counts them
  const today = daily.combineDay(await DailyRecord.find({ building: building._id, date }).lean());
  // the latest earlier day with P&M (to start from)
  const prevPm = await DailyRecord.find({ building: building._id, date: { $lt: date }, pm: { $ne: null } }).sort({ date: -1 }).limit(40).lean();
  const lastDate = prevPm.find((r) => Array.isArray(r.pm) && r.pm.length)?.date || null;
  const last = lastDate ? daily.combineDay(prevPm.filter((r) => r.date === lastDate)) : null;
  const types = uniq([
    ...F.DEFAULTS.pmTypes.filter((t) => !t.extra).map((t) => t.type),
    ...(building.plannedPM || []).map((x) => x.type),
    ...(last?.pm || []).map((x) => x.type),
    ...(today?.pm || []).map((x) => x.type),
  ]);
  res.json({
    building: { id: String(building._id), name: building.name }, date,
    items: Array.isArray(today?.pm) ? today.pm : [], by: today?.pmBy || (Array.isArray(today?.pm) ? today.engineerName || null : null), at: today?.pmAt || null,
    last: last && Array.isArray(last.pm) ? { date: lastDate, items: last.pm } : null, types,
  });
}));

router.put('/:buildingId', wrap(async (req, res) => {
  const a = await allowed(req);
  if (a.error) return res.status(a.status).json({ error: a.error });
  const { building } = a;
  const raw = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!raw) return res.status(400).json({ error: 'Please send the list of equipment.' });
  const items = [];
  for (const it of raw) {
    const type = String(it.type || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!type) return res.status(400).json({ error: 'Every row needs the equipment name.' });
    const row = { type };
    for (const f of FIELDS) {
      const v = it[f] === '' || it[f] == null ? null : Number(it[f]);
      if (v !== null && (!Number.isInteger(v) || v < 0)) return res.status(400).json({ error: `${type}: ${f.replace('_', ' ')} must be a whole number (0 or more).` });
      row[f] = v;
    }
    if (row.on_site == null) return res.status(400).json({ error: `${type}: please enter how many are on site.` });
    if (row.working == null) row.working = Math.max(0, row.on_site - (row.breakdown || 0));
    if (row.working > row.on_site) return res.status(400).json({ error: `${type}: working (${row.working}) cannot be more than on site (${row.on_site}).` });
    if (row.breakdown == null) row.breakdown = row.on_site - row.working;
    if (row.working + row.breakdown > row.on_site) return res.status(400).json({ error: `${type}: working + breakdown cannot be more than on site.` });
    if (items.some((x) => x.type.toLowerCase() === type.toLowerCase())) return res.status(400).json({ error: `${type} is listed twice.` });
    items.push(row);
  }

  const date = P.dayKey();
  const now = new Date();
  const conf = { field: 'pm', previous: null, value: items, note: `P&M updated from the ${req.user.role === 'admin' ? 'dashboard' : 'home page'} by ${req.user.name}` };
  // the building's one P&M list of the day, kept in the day's office record (no engineer: one per building per
  // day, shared with figures the office filled in). It is not an engineer's report: the daily report is still due.
  const rec = await DailyRecord.findOneAndUpdate(
    { building: building._id, date, engineer: null },
    { $set: { pm: items, pmAt: now, pmBy: req.user.name, pmShared: true, buildingName: building.name, project: building.project }, $setOnInsert: { building: building._id, date, source: 'app' }, $push: { confirmations: conf } },
    { upsert: true, new: true },
  );
  res.json({ ok: true, date, items: rec.pm, by: req.user.name, at: now });
}));

module.exports = router;
