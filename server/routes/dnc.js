// Admin-managed do-not-call list. Numbers are stored normalized (09XXXXXXXXX)
// and checked by the call engine before every dial.
const express = require('express');
const pool = require('../db/pool');
const { normalizePhone, INVALID_PHONE } = require('../lib/phone');
const { changesNeedSystemAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(changesNeedSystemAdmin);

router.get('/', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT d.*, u.username AS added_by
       FROM do_not_call d LEFT JOIN users u ON u.id = d.created_by
       ORDER BY d.created_at DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error('List DNC error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: INVALID_PHONE });
  try {
    const { rows } = await pool.query(
      `INSERT INTO do_not_call (phone, reason, created_by) VALUES ($1, $2, $3)
       ON CONFLICT (phone) DO UPDATE SET reason = COALESCE(EXCLUDED.reason, do_not_call.reason)
       RETURNING *`,
      [phone, String(req.body.reason ?? '').trim().slice(0, 500) || null, req.user.id]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error('Add DNC error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM do_not_call WHERE id = $1 RETURNING id', [req.params.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Entry not found.' });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete DNC error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
