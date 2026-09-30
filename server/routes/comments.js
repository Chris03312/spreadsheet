// Cell comments. Mounted under /api/spreadsheets behind `authenticate`.
// Agents only see and comment on rows they can see (lib/rows.js).
const express = require('express');
const pool = require('../db/pool');
const { requireSpreadsheetAccess } = require('../middleware/auth');
const { visibleRows, onlyVisible } = require('../lib/rows');
const { cellRef, logActivity, sheetBelongsTo, broadcastToSheet, rowFilters, notifyAdmins } = require('../lib/cells');

const router = express.Router();
const canView = requireSpreadsheetAccess('view');

// GET /:id/comments?sheet_id= (sheet_id required so rows can be filtered).
router.get('/:id/comments', canView, async (req, res) => {
  try {
    const sheetId = Number(req.query.sheet_id);
    if (!Number.isInteger(sheetId)) return res.status(400).json({ error: 'sheet_id is required.' });
    const result = await pool.query(
      `SELECT c.*, u.username
       FROM cell_comments c
       LEFT JOIN users u ON c.user_id = u.id
       WHERE c.spreadsheet_id = $1 AND c.sheet_id = $2
       ORDER BY c.created_at`,
      [req.params.id, sheetId]
    );
    const visible = await visibleRows(req.user, req.spreadsheetAccess, req.params.id, sheetId);
    res.json(onlyVisible(result.rows, visible));
  } catch (err) {
    console.error('List comments error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/:id/comments', canView, async (req, res) => {
  try {
    const { sheet_id, comment } = req.body;
    const row = Number(req.body.row_index);
    const col = Number(req.body.col_index);
    if (!Number.isInteger(row) || row < 0 || !Number.isInteger(col) || col < 0 || !comment || !String(comment).trim()) {
      return res.status(400).json({ error: 'sheet_id, row_index, col_index, and comment are required.' });
    }
    if (!(await sheetBelongsTo(req.params.id, sheet_id))) {
      return res.status(404).json({ error: 'Sheet not found.' });
    }
    const visible = await visibleRows(req.user, req.spreadsheetAccess, req.params.id, sheet_id);
    if (visible && !visible.rows.has(row)) {
      return res.status(403).json({ error: 'You can only comment on your own rows.' });
    }

    const result = await pool.query(
      `INSERT INTO cell_comments (spreadsheet_id, sheet_id, row_index, col_index, user_id, comment)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, spreadsheet_id, sheet_id, row_index, col_index, user_id, comment, created_at`,
      [req.params.id, sheet_id, row, col, req.user.id, String(comment).trim()]
    );
    await logActivity(req.params.id, req.user.id, 'comment', `Commented on ${cellRef(row, col)}`);

    const created = { ...result.rows[0], username: req.user.username };
    res.status(201).json(created);
    broadcastToSheet(req, created.sheet_id, 'comment-added', { comment: created, sheetId: created.sheet_id }, rowFilters.comment);
    notifyAdmins(req, { spreadsheetId: Number(req.params.id), sheetId: created.sheet_id, type: 'comment' });
  } catch (err) {
    console.error('Add comment error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.delete('/:id/comments/:commentId', canView, async (req, res) => {
  try {
    const found = await pool.query(
      'SELECT * FROM cell_comments WHERE id = $1 AND spreadsheet_id = $2',
      [req.params.commentId, req.params.id]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ error: 'Comment not found.' });
    }
    const c = found.rows[0];
    // Only the comment author or an admin can delete it.
    if (req.user.role !== 'admin' && c.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the author or an admin can delete this comment.' });
    }

    await pool.query('DELETE FROM cell_comments WHERE id = $1', [c.id]);
    await logActivity(req.params.id, req.user.id, 'comment_deleted', `Removed comment on ${cellRef(c.row_index, c.col_index)}`);
    res.json({ message: 'Comment deleted.' });
    // Just an id — nothing to leak, so everyone viewing the sheet gets it.
    broadcastToSheet(req, c.sheet_id, 'comment-deleted', { commentId: c.id, sheetId: c.sheet_id });
    notifyAdmins(req, { spreadsheetId: Number(req.params.id), sheetId: c.sheet_id, type: 'comment-deleted' });
  } catch (err) {
    console.error('Delete comment error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
