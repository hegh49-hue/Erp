// Mirrors services/purchasingAttachments.js exactly, pointed at sales_attachments (migration
// 034) instead — a separate table because purchasing_attachments' doc_type CHECK is hardcoded
// to the six purchasing document types and SQLite can't ALTER a CHECK constraint in place.
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const recovery = require('./recovery');

async function getAttachments(client, docType, docId) {
  const { rows } = await client.query(
    'SELECT id, file_name, uploaded_at FROM sales_attachments WHERE doc_type = $1 AND doc_id = $2 ORDER BY uploaded_at DESC',
    [docType, docId]
  );
  return rows;
}

function mountAttachmentRoutes(router, basePath, docType, roleMiddleware) {
  router.post(`${basePath}/:id/attachments`, roleMiddleware, asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { fileName, fileDataBase64 } = req.body;
    if (!fileName || !fileDataBase64) throw new ApiError(400, 'اسم الملف ومحتواه مطلوبان');
    const { rows } = await pool.query(
      `INSERT INTO sales_attachments (doc_type, doc_id, file_name, file_data, uploaded_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING id, file_name, uploaded_at`,
      [docType, id, fileName, fileDataBase64, req.user.id]
    );
    await recovery.logSecurityEvent(pool, { eventType: 'sales_attachment_added', userId: req.user.id, email: req.user.username, detail: `إضافة مرفق "${fileName}" (${docType})` });
    res.status(201).json(rows[0]);
  }));

  router.delete(`${basePath}/:id/attachments/:attachmentId`, roleMiddleware, asyncHandler(async (req, res) => {
    const { id, attachmentId } = req.params;
    await pool.query('DELETE FROM sales_attachments WHERE id = $1 AND doc_type = $2 AND doc_id = $3', [attachmentId, docType, id]);
    await recovery.logSecurityEvent(pool, { eventType: 'sales_attachment_removed', userId: req.user.id, email: req.user.username, detail: `حذف مرفق (${docType})` });
    res.status(204).end();
  }));
}

module.exports = { getAttachments, mountAttachmentRoutes };
