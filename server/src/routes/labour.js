/**
 * Labour present on site today, entered by each site engineer from their home page.
 *
 * Every engineer keeps their OWN figures (their crew, by trade) in their own record of the day — the record their
 * daily chat report also writes to, so giving labour again in the chat replaces it, never adds to it. The building
 * dashboard adds up all engineers of the building per trade. An engineer sees only their own figures; the admin
 * sees the building's total on the dashboard. (P&M is different: one shared list per building — see routes/pm.js.)
 *
 * MEP engineers (all their work in the building is HVAC, fire fighting, PHE or electrical) give the building's MEP
 * labour: shown and counted apart from the civil labour, and only MEP trades (electrician, plumber, duct fitter …).
 *
 * GET /api/labour/:buildingId  → { building, date, group, work, mine, at, last, trades, known, civilTrades }
 *   group: 'mep' | 'civil'; work: their kind of work ("Electrical"); mine: this engineer's labour today
 *   ({ mason: 12, … }; null = not given yet); last: their latest earlier entry; trades: the trades of their work
 *   (to start from); known: the trades they can add; civilTrades: (MEP engineers) trades that are not theirs to give
 *   the admin: { building, date, total, by, mep, mepBy } — the building's civil and MEP labour of today
 * PUT /api/labour/:buildingId  { labour: { mason: 12, helper: 20, … } }   (engineers)
 *   the engineer's labour today, as entered (a trade left out or 0 = none; a new trade can be named)
 */
const router = require('express').Router();
const { DailyRecord, Building, ProductivityCheck } = require('../models');
const wrap = require('../utils/wrap');
const P = require('../services/planning');
const F = require('../config/formulas');
const T = require('../services/team');
const daily = require('../services/dailyRecords');

const D = F.DEFAULTS;
// the trades everyone starts from when their kind of work is not known
const BASE = ['mason', 'carpenter', 'bar_bender', 'helper', 'electrician', 'plumber', 'welder', 'painter', 'operator'];
const labelOf = (k) => D.trades.find((t) => t.key === k)?.label || String(k).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const isKnown = (k) => D.trades.some((t) => t.key === k);
/** A trade as typed ("Bar bender", "bar_bender", "Scaffolder") → its key. */
function tradeKey(name) {
  const x = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!x) return null;
  const known = D.trades.find((t) => t.key === x.replace(/ /g, '_') || t.label.toLowerCase() === x || (t.words || []).includes(x));
  return known ? known.key : x.replace(/[^a-z0-9 ]/g, '').trim().replace(/ /g, '_').slice(0, 40) || null;
}

/** The building, when this engineer works in it (reports for it, or has activities there); the admin: any. */
async function allowed(req) {
  const building = await Building.findById(req.params.buildingId).lean().catch(() => null);
  if (!building) return { status: 404, error: 'Building not found' };
  if (req.user.role === 'admin') return { building };
  const mine = await daily.pmBuildingsOf(req.user._id);
  if (!mine.some((b) => String(b._id) === String(building._id))) return { status: 403, error: 'You can only enter the labour of a building you work in.' };
  return { building };
}

/** This engineer's work in the building: civil or MEP, and the trades to start from. */
async function workOf(building, engineerId) {
  const kinds = await daily.workKindsIn(engineerId, building);
  const group = daily.labourGroupOf(kinds);
  const profile = T.makeProfile(kinds);
  const trades = profile.all || !profile.trades?.length ? BASE : profile.trades;
  return { kinds: kinds || [], group, work: kinds ? kinds.map(daily.kindLabel).join(' + ') : null, trades };
}

router.get('/:buildingId', wrap(async (req, res) => {
  const a = await allowed(req);
  if (a.error) return res.status(a.status).json({ error: a.error });
  const { building } = a;
  const date = P.dayKey();
  if (req.user.role === 'admin') {
    // the admin: the building's labour of today (all engineers added up), civil and MEP apart
    const today = daily.combineDay(await DailyRecord.find({ building: building._id, date }).lean());
    return res.json({
      building: { id: String(building._id), name: building.name }, date,
      total: today?.labour ?? null, by: today?.labourBy || [], mep: today?.labourMep ?? null, mepBy: today?.labourMepBy || [],
    });
  }
  // the engineer: only their own figures
  const w = await workOf(building, req.user._id);
  const mep = w.group === 'mep';
  const counts = (k) => !mep || daily.isMepTrade(k); // an MEP engineer's crew counts its MEP trades only
  const own = await DailyRecord.find({ building: building._id, engineer: req.user._id, date: { $lte: date } }).sort({ date: -1 }).limit(60).lean();
  const today = own.find((r) => r.date === date && r.labour && typeof r.labour === 'object');
  const last = own.find((r) => r.date < date && r.labour && typeof r.labour === 'object' && Object.keys(r.labour).some(counts));
  const keys = [...new Set([...w.trades, ...Object.keys(today?.labour || {}), ...Object.keys(last?.labour || {})])].filter(counts);
  const only = (l) => (l ? Object.fromEntries(Object.entries(l).filter(([k]) => counts(k))) : l);
  // when the AI asks what this crew got done (planned when the labour was given)
  const followUp = await ProductivityCheck.findOne({ engineer: req.user._id, date }).select('shift askAt status').lean();
  res.json({
    building: { id: String(building._id), name: building.name }, date, group: mep ? 'mep' : 'civil', work: w.work,
    mine: today ? only(today.labour) : null, at: today ? today.labourAt || today.updatedAt || null : null,
    last: last ? { date: last.date, labour: only(last.labour) } : null,
    trades: keys.map((k) => ({ key: k, label: labelOf(k) })),
    known: D.trades.filter((t) => counts(t.key)).map((t) => ({ key: t.key, label: t.label })),
    civilTrades: mep ? D.trades.filter((t) => !counts(t.key)).map((t) => ({ key: t.key, label: t.label })) : [],
    followUp: followUp ? { shift: followUp.shift, askAt: followUp.askAt, status: followUp.status } : null,
  });
}));

router.put('/:buildingId', wrap(async (req, res) => {
  if (req.user.role === 'admin') return res.status(403).json({ error: 'Engineers enter their own labour here; the project office fills missing labour in on the building dashboard.' });
  const a = await allowed(req);
  if (a.error) return res.status(a.status).json({ error: a.error });
  const { building } = a;
  const raw = req.body?.labour;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return res.status(400).json({ error: 'Please send the workers by trade, for example { "mason": 12 }.' });
  const w = await workOf(building, req.user._id);
  const mep = w.group === 'mep';
  const labour = {};
  for (const [name, v] of Object.entries(raw)) {
    const key = tradeKey(name);
    if (!key) return res.status(400).json({ error: 'Every row needs the trade name.' });
    if (v === '' || v == null) continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) return res.status(400).json({ error: `${labelOf(key)}: please enter a whole number of workers (0 or more).` });
    if (n > 5000) return res.status(400).json({ error: `${labelOf(key)}: ${n} workers looks wrong — please check the number.` });
    if (n === 0) continue; // 0 = none of this trade
    // an MEP engineer gives the MEP labour only: a civil trade (mason, carpenter …) is the civil engineers' to give
    if (mep && isKnown(key) && !daily.isMepTrade(key)) return res.status(400).json({ error: `${labelOf(key)} is civil labour. Your labour is counted as the building's MEP labour (${w.work}) — please enter only your MEP crew.` });
    labour[key] = (labour[key] || 0) + n;
  }

  const date = P.dayKey();
  const now = new Date();
  const floors = await daily.reportFloorsOf(req.user._id, building);
  const total = Object.values(labour).reduce((s, n) => s + n, 0);
  const conf = { field: 'labour', previous: null, value: labour, note: `${mep ? 'MEP labour' : 'Labour'} entered from the home page by ${req.user.name} (${total} workers)` };
  // the engineer's own record of the day (the daily chat report writes to the same one: no double count)
  const rec = await DailyRecord.findOneAndUpdate(
    { building: building._id, date, engineer: req.user._id },
    {
      $set: {
        labour, labourAt: now, labourByOffice: false, labourGroup: w.group, labourKinds: mep ? w.kinds : [],
        buildingName: building.name, engineerName: req.user.name, project: building.project, floors,
      },
      $setOnInsert: { building: building._id, date, engineer: req.user._id, source: 'app' },
      $push: { confirmations: conf },
    },
    { upsert: true, new: true },
  );
  // the AI asks later what this crew got done (this evening, or tomorrow morning after a night shift)
  const followUp = await require('../services/productivity').onLabour({ engineer: req.user._id, date, at: now })
    .catch((e) => { require('../utils/log').error('productivity.labour_failed', { engineer: String(req.user._id), error: e.message }); return null; });
  res.json({ ok: true, date, group: mep ? 'mep' : 'civil', mine: rec.labour, at: now, total, followUp });
}));

module.exports = router;
