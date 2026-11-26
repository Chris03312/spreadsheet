// Scheduled callbacks and batch ("power") dialing. Calls always go out through
// the requesting agent's own CallGate phone. Agents see and change only their
// own entries; admins see everyone's.
const express = require('express');
const pool = require('../db/pool');
const { authenticate } = require('../middleware/auth');
const { getAccess } = require('../lib/access');
const rowOrder = require('../lib/rowOrder');

const router = express.Router();
router.use(authenticate);
const isAdmin = (req) => req.user.role === 'admin';

// 404 unless the caller can open the spreadsheet. Returns true if allowed.
async function allowed(req, res, spreadsheetId) {
  if (await getAccess(req.user, spreadsheetId)) return true;
  res.status(404).json({ error: 'Spreadsheet not found' });
  return false;
}

// Loads a scheduled call the caller may change (their own, or any for admins).
async function ownEntry(req, res) {
  const { rows } = await pool.query('SELECT * FROM scheduled_calls WHERE id = $1', [req.params.id]);
  if (rows.length === 0 || (!isAdmin(req) && rows[0].user_id !== req.user.id)) {
    res.status(404).json({ error: 'Entry not found' });
    return null;
  }
  return rows[0];
}

async function insertCalls(req, spreadsheetId, sheetId, items) {
  const valid = items.filter((i) => i.phone_number && i.call_at && !isNaN(new Date(i.call_at).getTime()));
  if (valid.length === 0) return [];
  // rowIndex is a position on screen; scheduled_calls store the row id (lib/rowOrder.js).
  const positions = valid.map((i) => (Number.isInteger(i.rowIndex) && i.rowIndex >= 0 ? i.rowIndex : null));
  const rids = sheetId ? await rowOrder.ridsForRead(sheetId, positions.map((p) => (p === null ? -1 : p))) : positions.map(() => null);
  const result = await pool.query(
    `INSERT INTO scheduled_calls
       (spreadsheet_id, sheet_id, row_index, phone_number, user_id, call_at, notes)
     SELECT $1, $2, r, p, $3, t, n
     FROM unnest($4::int[], $5::text[], $6::timestamptz[], $7::text[]) AS x(r, p, t, n)
     RETURNING *`,
    [
      spreadsheetId, sheetId, req.user.id,
      positions.map((p, i) => (p === null ? null : rids[i])),
      valid.map((i) => String(i.phone_number).trim().slice(0, 50)),
      valid.map((i) => new Date(i.call_at)),
      valid.map((i) => i.notes || null),
    ]
  );
  return rowOrder.withPositions(result.rows);
}

// GET /api/scheduled-calls?spreadsheetId=&sheetId=
router.get('/', async (req, res) => {
  try {
    const { spreadsheetId, sheetId } = req.query;
    if (!spreadsheetId) return res.status(400).json({ error: 'spreadsheetId is required' });
    if (!(await allowed(req, res, spreadsheetId))) return;
    const params = [Number(spreadsheetId)];
    let where = 'sc.spreadsheet_id = $1';
    if (sheetId) {
      params.push(Number(sheetId));
      where += ` AND sc.sheet_id = $${params.length}`;
    }
    if (!isAdmin(req)) {
      params.push(req.user.id);
      where += ` AND sc.user_id = $${params.length}`;
    }
    const result = await pool.query(
      `SELECT sc.*, u.username
       FROM scheduled_calls sc
       LEFT JOIN users u ON sc.user_id = u.id
       WHERE ${where}
       ORDER BY sc.call_at ASC
       LIMIT 500`,
      params
    );
    res.json(await rowOrder.withPositions(result.rows));
  } catch (err) {
    console.error('Error fetching scheduled calls:', err.message);
    res.status(500).json({ error: 'Failed to fetch scheduled calls' });
  }
});

// POST /api/scheduled-calls — one object or an array, all for one spreadsheet/sheet.
router.post('/', async (req, res) => {
  try {
    const items = Array.isArray(req.body) ? req.body : [req.body];
    if (items.length === 0) return res.status(400).json({ error: 'Nothing to schedule' });
    const { spreadsheetId, sheetId } = items[0];
    if (!(await allowed(req, res, spreadsheetId))) return;
    res.status(201).json(await insertCalls(req, spreadsheetId, sheetId, items));
  } catch (err) {
    console.error('Error scheduling call:', err.message);
    res.status(500).json({ error: 'Failed to schedule call' });
  }
});

// POST /api/scheduled-calls/batch-dial — queue numbers to dial now, one after
// another: the scheduler only rings an agent again once their line is free.
router.post('/batch-dial', async (req, res) => {
  try {
    const { spreadsheetId, sheetId, rows } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'No rows provided' });
    }
    if (!(await allowed(req, res, spreadsheetId))) return;
    // Stagger call_at by a millisecond so they're dialed in list order.
    const now = Date.now();
    const created = await insertCalls(req, spreadsheetId, sheetId,
      rows.map((r, i) => ({ ...r, call_at: new Date(now + i).toISOString() })));
    res.status(201).json({ queued: created.length, items: created });
  } catch (err) {
    console.error('Error starting batch dial:', err.message);
    res.status(500).json({ error: 'Failed to start batch dial' });
  }
});

// PUT /api/scheduled-calls/:id — reschedule / edit notes.
router.put('/:id', async (req, res) => {
  try {
    if (!(await ownEntry(req, res))) return;
    const { call_at, notes } = req.body;
    const result = await pool.query(
      `UPDATE scheduled_calls
       SET call_at = COALESCE($2, call_at),
           notes = COALESCE($3, notes),
           status = CASE WHEN $2::timestamptz IS NOT NULL THEN 'scheduled' ELSE status END
       WHERE id = $1
       RETURNING *`,
      [req.params.id, call_at ? new Date(call_at) : null, notes ?? null]
    );
    res.json((await rowOrder.withPositions(result.rows))[0]);
  } catch (err) {
    console.error('Error updating scheduled call:', err.message);
    res.status(500).json({ error: 'Failed to update scheduled call' });
  }
});

router.post('/:id/cancel', async (req, res) => {
  try {
    if (!(await ownEntry(req, res))) return;
    const result = await pool.query(
      "UPDATE scheduled_calls SET status = 'cancelled' WHERE id = $1 RETURNING *",
      [req.params.id]
    );
    res.json((await rowOrder.withPositions(result.rows))[0]);
  } catch (err) {
    console.error('Error cancelling scheduled call:', err.message);
    res.status(500).json({ error: 'Failed to cancel scheduled call' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    if (!(await ownEntry(req, res))) return;
    await pool.query('DELETE FROM scheduled_calls WHERE id = $1', [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting scheduled call:', err.message);
    res.status(500).json({ error: 'Failed to delete scheduled call' });
  }
});

module.exports = router;
