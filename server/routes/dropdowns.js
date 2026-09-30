// Admin-configured dropdown columns: any spreadsheet column whose header
// matches a configured name becomes a strict dropdown. Options are universal
// (no campaign) or per campaign; a campaign's list for a column replaces the
// universal one (see GET /api/spreadsheets/:id/dropdowns for the merged view).
// Mounted at /api/spreadsheets/dropdowns behind `authenticate`.
const express = require('express');
const pool = require('../db/pool');
const { requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(requireRole('admin'));

// ?campaign_id= → that campaign's own lists; omitted/empty → universal lists.
function scope(value) {
  const id = Number(value);
  return value !== undefined && value !== '' && value !== null && Number.isInteger(id) ? id : null;
}

// GET /?campaign_id= — the raw lists of one scope (for editing).
router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT column_header, option_value FROM column_dropdowns
       WHERE campaign_id IS NOT DISTINCT FROM $1
       ORDER BY column_header, position, id`,
      [scope(req.query.campaign_id)]
    );
    const byHeader = {};
    result.rows.forEach((r) => {
      (byHeader[r.column_header] = byHeader[r.column_header] || []).push(r.option_value);
    });
    res.json(Object.entries(byHeader).map(([column_header, options]) => ({ column_header, options })));
  } catch (err) {
    console.error('List dropdowns error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// PUT / { campaign_id?, column_header, options } — sets/replaces one column's
// list in that scope. An empty options array removes it from the scope.
router.put('/', async (req, res) => {
  const { column_header, options } = req.body;
  if (!column_header || !String(column_header).trim()) {
    return res.status(400).json({ error: 'column_header is required.' });
  }
  if (!Array.isArray(options)) {
    return res.status(400).json({ error: 'options array is required.' });
  }
  const campaignId = scope(req.body.campaign_id);
  const header = String(column_header).trim().slice(0, 255);
  const cleaned = [...new Set(options.map((o) => String(o).trim()).filter(Boolean))];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'DELETE FROM column_dropdowns WHERE column_header = $1 AND campaign_id IS NOT DISTINCT FROM $2',
      [header, campaignId]
    );
    if (cleaned.length > 0) {
      await client.query(
        `INSERT INTO column_dropdowns (campaign_id, column_header, option_value, position)
         SELECT $1, $2, v, ord - 1 FROM unnest($3::text[]) WITH ORDINALITY AS t(v, ord)`,
        [campaignId, header, cleaned]
      );
    }
    await client.query('COMMIT');
    res.json({ campaign_id: campaignId, column_header: header, options: cleaned });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23503') return res.status(400).json({ error: 'Campaign not found.' });
    console.error('Update dropdowns error:', err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    client.release();
  }
});

module.exports = router;
