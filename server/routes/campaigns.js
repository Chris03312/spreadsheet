// Campaigns group uploaded spreadsheets and scope dropdown options.
// Mounted at /api/campaigns behind `authenticate`.
const express = require('express');
const pool = require('../db/pool');
const { TODAY, dayStart } = require('../lib/timezone');
const { requireRole } = require('../middleware/auth');

const router = express.Router();
const adminOnly = requireRole('admin');
const { requirePrivilege } = require('../lib/privileges');
const canManageCampaigns = requirePrivilege('manage_campaigns');

const cleanName = (name) => String(name ?? '').trim().slice(0, 100);

function nameTaken(err, res) {
  if (err.code !== '23505') return false;
  res.status(409).json({ error: 'A campaign with that name already exists.' });
  return true;
}

// Admins get every campaign; agents only the campaigns they're assigned to.
router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT c.id, c.name, c.created_at, c.auto_cleanup,
              (SELECT COUNT(*) FROM spreadsheets s WHERE s.campaign_id = c.id)::int AS spreadsheet_count,
              (SELECT COUNT(*) FROM campaign_agents ca WHERE ca.campaign_id = c.id)::int AS agent_count
       FROM campaigns c
       WHERE $1 OR EXISTS (SELECT 1 FROM campaign_agents ca WHERE ca.campaign_id = c.id AND ca.user_id = $2)
       -- Client (first word) then DPD bucket start (first number): MEC 61+ before MEC 121+.
       ORDER BY lower(split_part(trim(c.name), ' ', 1)), substring(c.name from '[0-9]+')::numeric NULLS FIRST, c.name`,
      [req.user.role === 'admin', req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('List campaigns error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The agents assigned to a campaign (admin).
router.get('/:id/agents', adminOnly, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.username, u.full_name
       FROM campaign_agents ca JOIN users u ON u.id = ca.user_id
       WHERE ca.campaign_id = $1
       ORDER BY COALESCE(u.full_name, u.username)`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('List campaign agents error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The campaign panel (admin): its spreadsheets (not in Trash) and today's calls.
router.get('/:id/summary', adminOnly, async (req, res) => {
  try {
    const [sheets, calls] = await Promise.all([
      pool.query(
        `SELECT s.id, s.name, (SELECT COUNT(*) FROM sheets t WHERE t.spreadsheet_id = s.id)::int AS tab_count
         FROM spreadsheets s WHERE s.campaign_id = $1 AND s.deleted_at IS NULL ORDER BY s.name`,
        [req.params.id]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE l.talk_duration > 0)::int AS answered
         FROM call_logs l JOIN spreadsheets s ON s.id = l.spreadsheet_id
         WHERE s.campaign_id = $1 AND l.created_at >= ${dayStart(TODAY)} -- started_at is UTC`,
        [req.params.id]
      ),
    ]);
    res.json({ spreadsheets: sheets.rows, callsToday: calls.rows[0].calls, answeredToday: calls.rows[0].answered });
  } catch (err) {
    console.error('Campaign summary error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Replace a campaign's agent list (admin). Body: { user_ids: [..] }
router.put('/:id/agents', adminOnly, canManageCampaigns, async (req, res) => {
  const ids = Array.isArray(req.body.user_ids) ? [...new Set(req.body.user_ids.map(Number).filter(Number.isInteger))] : null;
  if (!ids) return res.status(400).json({ error: 'user_ids array is required.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM campaign_agents WHERE campaign_id = $1', [req.params.id]);
    await client.query(
      `INSERT INTO campaign_agents (campaign_id, user_id)
       SELECT $1, u.id FROM users u WHERE u.id = ANY($2::int[]) AND u.role = 'agent'`,
      [req.params.id, ids]
    );
    await client.query('COMMIT');
    res.json({ campaign_id: Number(req.params.id), user_ids: ids });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23503') return res.status(404).json({ error: 'Campaign not found.' });
    console.error('Set campaign agents error:', err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    client.release();
  }
});

router.post('/', adminOnly, canManageCampaigns, async (req, res) => {
  const name = cleanName(req.body.name);
  if (!name) return res.status(400).json({ error: 'Campaign name is required.' });
  try {
    const result = await pool.query(
      'INSERT INTO campaigns (name) VALUES ($1) RETURNING id, name, created_at',
      [name]
    );
    res.status(201).json({ ...result.rows[0], spreadsheet_count: 0 });
  } catch (err) {
    if (nameTaken(err, res)) return;
    console.error('Create campaign error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Rename and/or turn the nightly cleanup on or off ({ name, auto_cleanup });
// the campaign's compiled sheet is renamed to match.
router.put('/:id', adminOnly, canManageCampaigns, async (req, res) => {
  const name = cleanName(req.body.name);
  if (!name) return res.status(400).json({ error: 'Campaign name is required.' });
  const autoCleanup = typeof req.body.auto_cleanup === 'boolean' ? req.body.auto_cleanup : null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      'UPDATE campaigns SET name = $1, auto_cleanup = COALESCE($3, auto_cleanup) WHERE id = $2 RETURNING id, name, created_at, auto_cleanup',
      [name, req.params.id, autoCleanup]
    );
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Campaign not found.' });
    }
    await client.query(
      'UPDATE spreadsheets SET name = $1 WHERE is_compiled AND campaign_id = $2',
      [`${name} — All Uploads`, req.params.id]
    );
    await client.query('COMMIT');
    res.json(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    if (nameTaken(err, res)) return;
    console.error('Rename campaign error:', err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    client.release();
  }
});

// Only campaigns no spreadsheet uses can be deleted (the FK is ON DELETE RESTRICT);
// its dropdown options go with it.
router.delete('/:id', adminOnly, canManageCampaigns, async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM campaigns WHERE id = $1', [req.params.id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Campaign not found.' });
    res.json({ message: 'Campaign deleted.' });
  } catch (err) {
    if (err.code === '23503') {
      const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM spreadsheets WHERE campaign_id = $1', [req.params.id]);
      return res.status(409).json({
        error: `This campaign is used by ${rows[0].n} spreadsheet${rows[0].n === 1 ? '' : 's'}. Move or delete them first.`,
      });
    }
    console.error('Delete campaign error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
