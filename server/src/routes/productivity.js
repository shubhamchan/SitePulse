/**
 * Labour against productivity: per engineer and day, the workers they had and the work their crew got done in that
 * working time (day shift, or the night until the next morning). See services/productivity.js.
 *
 * GET /api/productivity?from=YYYY-MM-DD&to=YYYY-MM-DD&project=&engineer=
 *   admin: everyone (or one engineer / project); an engineer: their own days only
 *   → { from, to, rows: [{ date, engineer, shift, labourAt, workers, trades, buildings, work, output, followUp }],
 *       engineers: [{ engineer, days, manDays, avgWorkers, output: [{ unit, qty, perManDay }], followUps }] }
 */
const router = require('express').Router();
const wrap = require('../utils/wrap');
const P = require('../services/planning');
const prod = require('../services/productivity');

const DAY = /^\d{4}-\d{2}-\d{2}$/;

router.get('/', wrap(async (req, res) => {
  const to = DAY.test(req.query.to || '') ? req.query.to : P.dayKey();
  const from = DAY.test(req.query.from || '') ? req.query.from : P.addDaysKey(to, -13);
  if (from > to) return res.status(400).json({ error: '"From" must be on or before "To".' });
  if (P.daysApart(from, to) > 92) return res.status(400).json({ error: 'Please choose at most three months.' });
  const engineer = req.user.role === 'admin' ? req.query.engineer || undefined : String(req.user._id);
  res.json(await prod.rows({ from, to, project: req.query.project || undefined, engineer }));
}));

module.exports = router;
