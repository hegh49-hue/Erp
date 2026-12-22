const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getDefs, createDef, updateDef } = require('../services/customFields');
const { CUSTOM_FIELD_ENTITY_TYPES } = require('../config/customFieldEntities');
const recovery = require('../services/recovery');

const router = express.Router();
const adminOnly = requireRole('admin');

router.get('/entity-types', (req, res) => res.json(CUSTOM_FIELD_ENTITY_TYPES));

router.get('/:entityType', asyncHandler(async (req, res) => {
  res.json(await getDefs(pool, req.params.entityType, req.query.bizType));
}));

router.post('/:entityType', adminOnly, asyncHandler(async (req, res) => {
  const { fieldKey, label, fieldType, selectOptions, isRequired, isSearchable, displayOrder, applicableBizTypes } = req.body;
  if (!fieldKey || !label) throw new ApiError(400, 'مفتاح الحقل واسمه مطلوبان');
  const result = await withTransaction(async (client) => {
    const def = await createDef(client, {
      entityType: req.params.entityType, fieldKey, label, fieldType, selectOptions, isRequired, isSearchable, displayOrder, applicableBizTypes,
    });
    await recovery.logSecurityEvent(client, { eventType: 'custom_field_created', userId: req.user.id, email: req.user.username, detail: `إضافة حقل مخصص "${label}" على ${req.params.entityType}` });
    return def;
  });
  res.status(201).json(result);
}));

router.put('/:entityType/:id', adminOnly, asyncHandler(async (req, res) => {
  const { label, selectOptions, isRequired, isSearchable, displayOrder, applicableBizTypes, isActive } = req.body;
  const result = await withTransaction(async (client) => {
    const def = await updateDef(client, req.params.id, { label, selectOptions, isRequired, isSearchable, displayOrder, applicableBizTypes, isActive });
    await recovery.logSecurityEvent(client, { eventType: 'custom_field_updated', userId: req.user.id, email: req.user.username, detail: `تعديل الحقل المخصص "${label}"` });
    return def;
  });
  res.json(result);
}));

module.exports = router;
