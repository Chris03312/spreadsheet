// Spreadsheet-level routes: list, create, upload, rename, delete, duplicate,
// activity log, the caller's access level and effective dropdowns.
// Mounted behind `authenticate` in index.js.
//
// Who sees what (see lib/access.js):
//   admins – everything, including every agent's own files
//   agents – their own files (private) + admin spreadsheets in campaigns they're assigned to
const { can, DENIED, requirePrivilege } = require('../lib/privileges');
// Admins without Manage sheets can't upload, delete, restore or move files (owners keep their own).
const sheetsPriv = (req, res, next) => (req.user.role !== 'admin' || can(req.user, 'manage_sheets') ? next() : res.status(403).json({ error: DENIED.manage_sheets }));
const express = require('express');
const pool = require('../db/pool');
const { requireSpreadsheetAccess, requireRole } = require('../middleware/auth');
const { getAccess } = require('../lib/access');
const { logActivity } = require('../lib/cells');
const { createWithSheets } = require('../lib/createSpreadsheet');
const { getSetting } = require('../lib/settings');
const { startJob, publicJob } = require('../lib/jobs');
const { runImport } = require('../lib/importJob');

const router = express.Router();
const isAdmin = (user) => user.role === 'admin';

// Spreadsheet rows with creator and campaign names.
const WITH_NAMES = `SELECT s.*, u.username AS creator_name, u.full_name AS creator_full_name,
         u.role AS creator_role, c.name AS campaign_name
       FROM spreadsheets s
       LEFT JOIN users u ON s.created_by = u.id
       LEFT JOIN campaigns c ON s.campaign_id = c.id`;

const byId = async (id) => (await pool.query(`${WITH_NAMES} WHERE s.id = $1`, [id])).rows[0];

// Campaign for a new spreadsheet, from ?campaign_id= (uploads: body is
// pre-serialized in the browser) or the body. Admins must pick one; agents may
// leave it empty (a private file) or pick one of their own campaigns. A blank
// "Untitled" file made with New Spreadsheet is allowed without one (admins can
// assign it to a campaign later in Admin → Spreadsheets).
// Returns { ok, id } — on !ok a 400 has been sent.
async function campaignFor(req, res, { allowAdminWithoutCampaign = false } = {}) {
  const raw = req.query.campaign_id ?? req.body.campaign_id;
  if (raw === undefined || raw === null || raw === '') {
    if (!isAdmin(req.user) || allowAdminWithoutCampaign) return { ok: true, id: null };
    res.status(400).json({ error: 'Choose a campaign for this spreadsheet.' });
    return { ok: false };
  }
  const id = Number(raw);
  const { rows } = await pool.query(
    `SELECT c.id FROM campaigns c
     WHERE c.id = $1 AND ($2 OR EXISTS (SELECT 1 FROM campaign_agents ca WHERE ca.campaign_id = c.id AND ca.user_id = $3))`,
    [Number.isInteger(id) ? id : -1, isAdmin(req.user), req.user.id]
  );
  if (!rows.length) {
    res.status(400).json({ error: 'Choose one of your campaigns.' });
    return { ok: false };
  }
  return { ok: true, id: rows[0].id };
}

// Runs `fn(client)` in a transaction; resolves with what it returns.
async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Runs `fn(client)` in a transaction and responds with the new spreadsheet (with names).
async function createInTransaction(res, label, fn) {
  try {
    const id = await inTransaction(fn);
    res.status(201).json(await byId(id));
  } catch (err) {
    console.error(`${label} error:`, err);
    res.status(500).json({ error: 'Server error.' });
  }
}

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `${WITH_NAMES}
       WHERE s.deleted_at IS NULL AND ($1
          OR s.created_by = $2
          OR ((s.created_by IS NULL OR u.role = 'admin')
              AND EXISTS (SELECT 1 FROM campaign_agents ca WHERE ca.campaign_id = s.campaign_id AND ca.user_id = $2)))
       ORDER BY s.updated_at DESC`,
      [isAdmin(req.user), req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('List spreadsheets error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// New empty spreadsheet (admins: in a campaign; agents: their own file).
router.post('/', async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 255);
  if (!name) return res.status(400).json({ error: 'Spreadsheet name is required.' });
  const campaign = await campaignFor(req, res, { allowAdminWithoutCampaign: true });
  if (!campaign.ok) return;
  createInTransaction(res, 'Create spreadsheet', async (client) => {
    const id = await createWithSheets(
      client,
      { name, description: req.body.description || '', createdBy: req.user.id, campaignId: campaign.id },
      [{ name: 'Sheet1', cells: [] }]
    );
    await logActivity(id, req.user.id, 'create', 'Created spreadsheet', client);
    return id;
  });
});

// Upload an Excel/CSV file: every worksheet becomes a tab. The browser parses
// the file and gzips the import JSON before sending it; express.raw inflates
// it, and the limit below applies to the decompressed size. It is NOT parsed
// here: a background job hands it to a worker thread (lib/importJob.js), so a
// big import never stalls anyone else's editing. Responds 202 with the job; the
// browser polls GET /api/jobs/:id. ?campaign_id= picks the campaign and
// ?file= labels the job.
// A 100k-row sheet is ~40 MB of JSON per 20 columns, so allow plenty of room
// for the larger row cap the client now allows (500k rows).
const UPLOAD_BODY_LIMIT = process.env.UPLOAD_BODY_LIMIT || '600mb';
router.post('/upload', requireRole('admin'), sheetsPriv, express.raw({ type: () => true, limit: UPLOAD_BODY_LIMIT }), async (req, res) => {
  try {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'The file must contain at least one worksheet.' });
    }
    const campaign = await campaignFor(req, res);
    if (!campaign.ok) return;
    // Phone columns are normalized and checked for duplicates during import.
    const callColumns = await getSetting('call_columns', {}).catch(() => ({}));
    const phoneFragments = (callColumns.phone && callColumns.phone.length)
      ? callColumns.phone
      : ['phone', 'mobile', 'cell', 'number'];
    const upload = req.body;
    const fileName = String(req.query.file || 'spreadsheet').slice(0, 120);
    const job = startJob(req.user.id, 'import', `Import "${fileName}"`, async (self) => {
      const result = await runImport(upload, { userId: req.user.id, campaignId: campaign.id, phoneFragments }, self);
      return { spreadsheet: await byId(result.id), report: result.report, sheetCount: result.sheetCount };
    });
    res.status(202).json({ job: publicJob(job) });
  } catch (err) {
    console.error('Upload error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Spreadsheets in the Trash: admins see every one, agents see their own.
router.get('/trash', async (req, res) => {
  try {
    const result = await pool.query(
      `${WITH_NAMES}
       WHERE s.deleted_at IS NOT NULL AND ($1 OR s.created_by = $2)
       ORDER BY s.deleted_at DESC`,
      [isAdmin(req.user), req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Trash list error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.get('/:id', requireSpreadsheetAccess('view'), async (req, res) => {
  try {
    res.json({ ...(await byId(req.params.id)), access: req.spreadsheetAccess });
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Effective dropdown options for this spreadsheet: its campaign's list for a
// column replaces the universal list for that column; other universal
// columns still apply. Returns [{ column_header, options }].
router.get('/:id/dropdowns', requireSpreadsheetAccess('view'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT d.campaign_id, d.column_header, d.option_value
       FROM column_dropdowns d, spreadsheets s
       WHERE s.id = $1 AND (d.campaign_id IS NULL OR d.campaign_id = s.campaign_id)
       ORDER BY d.column_header, d.position, d.id`,
      [req.params.id]
    );
    // Keyed by lowercase header: "Call Result" and "call result" are the same column.
    const universal = {};
    const campaign = {};
    rows.forEach((r) => {
      const target = r.campaign_id === null ? universal : campaign;
      const key = r.column_header.toLowerCase();
      if (!target[key]) target[key] = { column_header: r.column_header, options: [] };
      target[key].options.push(r.option_value);
    });
    res.json(Object.values({ ...universal, ...campaign }));
  } catch (err) {
    console.error('Spreadsheet dropdowns error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Rename / describe (admin or owner). Only admins can move a spreadsheet to
// another campaign.
router.put('/:id', requireSpreadsheetAccess('manage'), async (req, res) => {
  try {
    const { description, campaign_id } = req.body;
    // Owners (agents' own files) and admins may rename; a blank name is refused.
    const name = req.body.name === undefined ? null : String(req.body.name).trim().slice(0, 255);
    if (name === '') return res.status(400).json({ error: 'The name cannot be empty.' });
    if (campaign_id !== undefined && isAdmin(req.user) && !can(req.user, 'manage_sheets')) {
      return res.status(403).json({ error: DENIED.manage_sheets });
    }
    if (campaign_id !== undefined && !isAdmin(req.user)) {
      return res.status(403).json({ error: 'Only an admin can change a spreadsheet\'s campaign.' });
    }
    await pool.query(
      `UPDATE spreadsheets
       SET name = COALESCE($1, name), description = COALESCE($2, description),
           campaign_id = CASE WHEN $4 THEN $5 ELSE campaign_id END,
           updated_at = NOW()
       WHERE id = $3`,
      [name, description, req.params.id, campaign_id !== undefined, campaign_id || null]
    );
    res.json(await byId(req.params.id));
  } catch (err) {
    if (err.code === '23503') return res.status(400).json({ error: 'Campaign not found.' });
    res.status(500).json({ error: 'Server error.' });
  }
});

// Move to Trash (agents: only their own files; admins: any). Restore from
// /trash instead of deleting data permanently.
router.delete('/:id', requireSpreadsheetAccess('manage'), sheetsPriv, async (req, res) => {
  try {
    if (!isAdmin(req.user) && req.spreadsheetAccess !== 'owner') {
      return res.status(403).json({ error: 'You can only move your own spreadsheets to Trash.' });
    }
    await pool.query('UPDATE spreadsheets SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1', [req.params.id]);
    // Everyone who has it open is sent back to their spreadsheets.
    const io = req.app.get('io');
    if (io) io.to(`spreadsheet:${req.params.id}`).emit('spreadsheet-trashed', { spreadsheetId: Number(req.params.id), by: req.user.full_name || req.user.username });
    res.json({ message: 'Spreadsheet moved to Trash.' });
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Restore a spreadsheet from the Trash.
router.post('/:id/restore', requireSpreadsheetAccess('manage'), sheetsPriv, async (req, res) => {
  try {
    if (!isAdmin(req.user) && req.spreadsheetAccess !== 'owner') {
      return res.status(403).json({ error: 'You can only restore your own spreadsheets.' });
    }
    const { rows } = await pool.query(
      'UPDATE spreadsheets SET deleted_at = NULL, updated_at = NOW() WHERE id = $1 AND deleted_at IS NOT NULL RETURNING id',
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'That spreadsheet is not in the Trash.' });
    res.json(await byId(req.params.id));
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Delete a trashed spreadsheet permanently (agents: only their own).
router.delete('/:id/permanent', requireSpreadsheetAccess('manage'), sheetsPriv, async (req, res) => {
  try {
    if (!isAdmin(req.user) && req.spreadsheetAccess !== 'owner') {
      return res.status(403).json({ error: 'You can only delete your own spreadsheets permanently.' });
    }
    const { rows } = await pool.query(
      'DELETE FROM spreadsheets WHERE id = $1 AND deleted_at IS NOT NULL RETURNING id',
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'That spreadsheet is not in the Trash.' });
    res.json({ message: 'Spreadsheet deleted permanently.' });
  } catch (err) {
    console.error('Permanent delete error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The caller's own access level, so the UI knows what to allow without
// depending on the websocket.
router.get('/:id/my-access', async (req, res) => {
  try {
    const access = await getAccess(req.user, req.params.id);
    if (!access) return res.status(404).json({ error: 'Spreadsheet not found.' });
    res.json({ access });
  } catch (err) {
    console.error('My-access error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Duplicate into the caller's own file: all sheets, cells, styles and column
// widths.
// Runs as a background job (a big spreadsheet takes a while to copy); responds
// 202 with the job, the browser polls GET /api/jobs/:id.
router.post('/:id/duplicate', requireSpreadsheetAccess('view'), async (req, res) => {
  let orig;
  try {
    orig = (await pool.query('SELECT name, description, campaign_id FROM spreadsheets WHERE id = $1', [req.params.id])).rows[0];
  } catch (err) {
    console.error('Duplicate error:', err);
    return res.status(500).json({ error: 'Server error.' });
  }
  const job = startJob(req.user.id, 'duplicate', `Duplicate "${orig.name}"`, async () => {
    const id = await inTransaction(async (client) => {
    const copyName = `${orig.name} (copy)`.slice(0, 255);
    const sp = await client.query(
      'INSERT INTO spreadsheets (name, description, created_by, campaign_id) VALUES ($1, $2, $3, $4) RETURNING id',
      [copyName, orig.description, req.user.id, orig.campaign_id]
    );
    const newId = sp.rows[0].id;

    const sheets = await client.query(
      'SELECT id, name, position FROM sheets WHERE spreadsheet_id = $1 ORDER BY position, id',
      [req.params.id]
    );
    for (const sheet of sheets.rows) {
      const ns = await client.query(
        'INSERT INTO sheets (spreadsheet_id, name, position) VALUES ($1, $2, $3) RETURNING id',
        [newId, sheet.name, sheet.position]
      );
      const params = [newId, ns.rows[0].id, req.params.id, sheet.id];
      await client.query(
        `INSERT INTO cells (spreadsheet_id, sheet_id, row_index, col_index, value, updated_by, updated_at)
         SELECT $1, $2, row_index, col_index, value, $5, NOW()
         FROM cells WHERE spreadsheet_id = $3 AND sheet_id = $4`,
        [...params, req.user.id]
      );
      // Row order (lib/rowOrder.js): the copy keeps the same row ids and order.
      await client.query('INSERT INTO sheet_rows (sheet_id, rid, ord) SELECT $1, rid, ord FROM sheet_rows WHERE sheet_id = $2', [ns.rows[0].id, sheet.id]);
      await client.query(
        `INSERT INTO cell_styles (spreadsheet_id, sheet_id, row_index, col_index, bold, italic, color, background, highlighted, highlight_color, extra)
         SELECT $1, $2, row_index, col_index, bold, italic, color, background, highlighted, highlight_color, extra
         FROM cell_styles WHERE spreadsheet_id = $3 AND sheet_id = $4`,
        params
      );
      await client.query(
        `INSERT INTO sheet_config (sheet_id, spreadsheet_id, config, updated_by, updated_at)
         SELECT $2, $1, config, updated_by, NOW() FROM sheet_config WHERE spreadsheet_id = $3 AND sheet_id = $4`,
        params
      );
      await client.query(
        `INSERT INTO spreadsheet_layouts (spreadsheet_id, sheet_id, layout_type, index, size)
         SELECT $1, $2, layout_type, index, size
         FROM spreadsheet_layouts WHERE spreadsheet_id = $3 AND sheet_id = $4 AND layout_type = 'col_width'`,
        params
      );
    }
    await logActivity(req.params.id, req.user.id, 'duplicate', `Duplicated as "${copyName}"`, client);
    return newId;
    });
    return { spreadsheet: await byId(id) };
  });
  res.status(202).json({ job: publicJob(job) });
});

router.get('/:id/activity', requireRole('admin'), requirePrivilege('view_reports'), requireSpreadsheetAccess('view'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.*, u.username
       FROM activity_log a
       LEFT JOIN users u ON a.user_id = u.id
       WHERE a.spreadsheet_id = $1
       ORDER BY a.created_at DESC
       LIMIT 100`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Activity log error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
