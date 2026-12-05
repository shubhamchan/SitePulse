const express = require('express');
const wrap = require('../utils/wrap');
const { requireRole } = require('../middleware/auth');

/**
 * Generic CRUD router.
 *  filters:   query params allowed for list filtering
 *  writeRole: roles allowed to create/update/delete (default admin)
 *  updateRole: roles allowed to update (defaults to writeRole)
 *  allowDelete / readOnly: switch off delete or all writes
 */
module.exports = function crud(Model, { filters = [], sort = { createdAt: -1 }, writeRole = ['admin'], updateRole, allowDelete = true, readOnly = false } = {}) {
  const router = express.Router();
  const canWrite = requireRole(...writeRole);
  const canUpdate = requireRole(...(updateRole || writeRole));

  router.get('/', wrap(async (req, res) => {
    const where = {};
    filters.forEach((f) => { if (req.query[f] !== undefined && req.query[f] !== '') where[f] = req.query[f]; });
    res.json(await Model.find(where).sort(sort).limit(Math.min(+req.query.limit || 1000, 5000)).lean());
  }));

  router.get('/:id', wrap(async (req, res) => {
    const doc = await Model.findById(req.params.id).lean();
    if (!doc) return res.status(404).json({ error: 'Not found' });
    res.json(doc);
  }));

  if (readOnly) return router;

  router.post('/', canWrite, wrap(async (req, res) => res.status(201).json(await Model.create(req.body))));

  router.patch('/:id', canUpdate, wrap(async (req, res) => {
    const { _id, createdAt, updatedAt, ...body } = req.body; // eslint-disable-line no-unused-vars
    const doc = await Model.findByIdAndUpdate(req.params.id, { $set: body }, { new: true, runValidators: true });
    if (!doc) return res.status(404).json({ error: 'Not found' });
    res.json(doc);
  }));

  if (allowDelete) {
    router.delete('/:id', canWrite, wrap(async (req, res) => {
      await Model.findByIdAndDelete(req.params.id);
      res.status(204).end();
    }));
  }
  return router;
};
