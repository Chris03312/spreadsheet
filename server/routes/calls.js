// Call logs + per-sheet call analytics. Mounted under /api/spreadsheets
// behind `authenticate`. Agents only see logs for rows they can see.
const express = require('express');
const pool = require('../db/pool');
const { requireSpreadsheetAccess } = require('../middleware/auth');
const { visibleRows } = require('../lib/rows');

const router = express.Router();
const canView = requireSpreadsheetAccess('view');

// WHERE clause for call_logs (alias cl) of this spreadsheet, narrowed to a
// sheet and — for agents in a sheet with an Agent column — their rows.
// Agents must name the sheet, since visibility is per sheet.
async function logScope(req, { sheetId, rowIndex } = {}) {
  const params = [req.params.id];
  const where = ['cl.spreadsheet_id = $1'];
  if (sheetId) {
    params.push(Number(sheetId));
    where.push(`cl.sheet_id = $${params.length}`);
    const visible = await visibleRows(req.user, req.spreadsheetAccess, req.params.id, sheetId);
    if (visible) {
      params.push([...visible.rows]);
      where.push(`cl.row_index = ANY($${params.length}::int[])`);
    }
  } else if (req.spreadsheetAccess === 'agent') {
    return null;
  }
  if (rowIndex !== undefined && rowIndex !== '') {
    params.push(Number(rowIndex));
    where.push(`cl.row_index = $${params.length}`);
  }
  return { where: where.join(' AND '), params };
}

// GET /api/spreadsheets/:id/call-logs?sheet_id=&row_index=
router.get('/:id/call-logs', canView, async (req, res) => {
  try {
    const scope = await logScope(req, { sheetId: req.query.sheet_id, rowIndex: req.query.row_index });
    if (!scope) return res.status(400).json({ error: 'sheet_id is required.' });
    const result = await pool.query(
      `SELECT cl.*, u.username
       FROM call_logs cl
       LEFT JOIN users u ON cl.user_id = u.id
       WHERE ${scope.where}
       ORDER BY cl.created_at DESC
       LIMIT 200`,
      scope.params
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching call logs:', err);
    res.status(500).json({ error: 'Failed to fetch call logs' });
  }
});

// Which rows of a sheet have call history (for the grid's phone badges).
router.get('/:id/call-log-rows', canView, async (req, res) => {
  try {
    const scope = await logScope(req, { sheetId: req.query.sheet_id });
    if (!scope) return res.status(400).json({ error: 'sheet_id is required.' });
    const result = await pool.query(
      `SELECT DISTINCT cl.row_index FROM call_logs cl WHERE ${scope.where} AND cl.row_index >= 0`,
      scope.params
    );
    res.json(result.rows.map((r) => r.row_index));
  } catch (err) {
    console.error('Error fetching call log rows:', err);
    res.status(500).json({ error: 'Failed to fetch call log rows' });
  }
});

// Loads a log of this spreadsheet the caller may see (404 otherwise).
async function visibleLog(req, res) {
  const { rows } = await pool.query(
    'SELECT * FROM call_logs WHERE id = $1 AND spreadsheet_id = $2',
    [req.params.logId, req.params.id]
  );
  const log = rows[0];
  if (log && req.spreadsheetAccess === 'agent') {
    const visible = await visibleRows(req.user, 'agent', req.params.id, log.sheet_id);
    if (visible && !visible.rows.has(log.row_index)) {
      res.status(404).json({ error: 'Call log not found' });
      return null;
    }
  }
  if (!log) res.status(404).json({ error: 'Call log not found' });
  return log || null;
}

// Update notes / outcome on a call log.
router.put('/:id/call-logs/:logId', canView, async (req, res) => {
  try {
    if (!(await visibleLog(req, res))) return;
    const { notes, call_state } = req.body;
    const result = await pool.query(
      `UPDATE call_logs
       SET notes = COALESCE($1, notes), call_state = COALESCE($2, call_state)
       WHERE id = $3
       RETURNING *`,
      [notes, call_state, req.params.logId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating call log:', err);
    res.status(500).json({ error: 'Failed to update call log' });
  }
});

// Only the agent who made the call or an admin can delete a log.
router.delete('/:id/call-logs/:logId', canView, async (req, res) => {
  try {
    const log = await visibleLog(req, res);
    if (!log) return;
    if (req.user.role !== 'admin' && log.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the agent who made the call or an admin can delete it.' });
    }
    await pool.query('DELETE FROM call_logs WHERE id = $1', [log.id]);
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting call log:', err.message);
    res.status(500).json({ error: 'Failed to delete call log' });
  }
});

// GET /api/spreadsheets/:id/analytics?sheet_id=
// Per-row and overall call statistics + recent calls.
router.get('/:id/analytics', canView, async (req, res) => {
  try {
    const scope = await logScope(req, { sheetId: req.query.sheet_id });
    if (!scope) return res.status(400).json({ error: 'sheet_id is required.' });
    const { where, params } = scope;
    const stats = `
      COUNT(*)::int AS total_calls,
      COALESCE(SUM(CASE WHEN cl.call_state = 'completed' THEN 1 ELSE 0 END), 0)::int AS completed,
      COALESCE(SUM(CASE WHEN cl.call_state IN ('no_answer','failed') THEN 1 ELSE 0 END), 0)::int AS missed,
      COALESCE(SUM(cl.talk_duration), 0)::int AS talk_time`;

    const [rows, overall, recent] = await Promise.all([
      pool.query(
        `SELECT cl.sheet_id, cl.row_index, ${stats}, MAX(cl.ended_at) AS last_call_at
         FROM call_logs cl WHERE ${where}
         GROUP BY cl.sheet_id, cl.row_index`,
        params
      ),
      pool.query(`SELECT ${stats} FROM call_logs cl WHERE ${where}`, params),
      pool.query(
        `SELECT cl.id, cl.sheet_id, cl.row_index, cl.phone_number, cl.call_state, cl.ended_at, u.username
         FROM call_logs cl
         LEFT JOIN users u ON cl.user_id = u.id
         WHERE ${where}
         ORDER BY cl.ended_at DESC
         LIMIT 50`,
        params
      ),
    ]);
    res.json({ perRow: rows.rows, overall: overall.rows[0], recent: recent.rows });
  } catch (err) {
    console.error('Error computing analytics:', err.message);
    res.status(500).json({ error: 'Failed to compute analytics' });
  }
});

module.exports = router;
