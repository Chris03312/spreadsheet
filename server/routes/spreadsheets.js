// Spreadsheet-level routes: list, create, upload, rename, delete, duplicate,
// activity log, the caller's access level and effective dropdowns.
// Mounted behind `authenticate` in index.js.
//
// Who sees what (see lib/access.js):
//   admins – everything, including every agent's own files
//   agents – their own files (private) + admin spreadsheets in campaigns they're assigned to
const express = require('express');
const pool = require('../db/pool');
const { requireSpreadsheetAccess } = require('../middleware/auth');
const { getAccess } = require('../lib/access');
const { visibleRows } = require('../lib/rows');
const { logActivity, upsertCells } = require('../lib/cells');

const router = express.Router();
const isAdmin = (user) => user.role === 'admin';

// Spreadsheet rows with creator and campaign names.
const WITH_NAMES = `SELECT s.*, u.username AS creator_name, u.full_name AS creator_full_name,
         u.role AS creator_role, c.name AS campaign_name
       FROM spreadsheets s
       LEFT JOIN users u ON s.created_by = u.id
       LEFT JOIN campaigns c ON s.campaign_id = c.id`;

const byId = async (id) => (await pool.query(`${WITH_NAMES} WHERE s.id = $1`, [id])).rows[0];

// Creates a spreadsheet with its sheets (tabs) and cells inside `client`'s transaction.
async function createWithSheets(client, { name, description, createdBy, campaignId }, sheets) {
  const sp = await client.query(
    'INSERT INTO spreadsheets (name, description, created_by, campaign_id) VALUES ($1, $2, $3, $4) RETURNING id',
    [name, description, createdBy, campaignId]
  );
  const spreadsheetId = sp.rows[0].id;
  for (let i = 0; i < sheets.length; i++) {
    const sheetName = String(sheets[i].name || '').trim().slice(0, 255) || `Sheet ${i + 1}`;
    const s = await client.query(
      'INSERT INTO sheets (spreadsheet_id, name, position) VALUES ($1, $2, $3) RETURNING id',
      [spreadsheetId, sheetName, i]
    );
    await upsertCells(client, spreadsheetId, s.rows[0].id, Array.isArray(sheets[i].cells) ? sheets[i].cells : [], createdBy);
  }
  return spreadsheetId;
}

// Campaign for a new spreadsheet, from ?campaign_id= (uploads: body is
// pre-serialized in the browser) or the body. Admins must pick one; agents may
// leave it empty (a private file) or pick one of their own campaigns.
// Returns { ok, id } — on !ok a 400 has been sent.
async function campaignFor(req, res) {
  const raw = req.query.campaign_id ?? req.body.campaign_id;
  if (raw === undefined || raw === null || raw === '') {
    if (!isAdmin(req.user)) return { ok: true, id: null };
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

// Runs `fn(client)` in a transaction and returns the new spreadsheet (with names).
async function createInTransaction(res, label, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const id = await fn(client);
    await client.query('COMMIT');
    res.status(201).json(await byId(id));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(`${label} error:`, err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    client.release();
  }
}

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `${WITH_NAMES}
       WHERE $1
          OR s.created_by = $2
          OR ((s.created_by IS NULL OR u.role = 'admin')
              AND EXISTS (SELECT 1 FROM campaign_agents ca WHERE ca.campaign_id = s.campaign_id AND ca.user_id = $2))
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
  const campaign = await campaignFor(req, res);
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

// Upload an Excel/CSV file: every worksheet becomes a tab.
router.post('/upload', async (req, res) => {
  const { name, description, sheets } = req.body;
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Spreadsheet name is required.' });
  }
  if (!Array.isArray(sheets) || sheets.length === 0) {
    return res.status(400).json({ error: 'The file must contain at least one worksheet.' });
  }
  const campaign = await campaignFor(req, res);
  if (!campaign.ok) return;
  const displayName = String(name).trim().slice(0, 255);
  createInTransaction(res, 'Upload spreadsheet', async (client) => {
    const id = await createWithSheets(
      client,
      {
        name: displayName,
        description: description ? String(description).slice(0, 1000) : '',
        createdBy: req.user.id,
        campaignId: campaign.id,
      },
      sheets
    );
    await logActivity(id, req.user.id, 'upload', `Uploaded "${displayName}"`, client);
    return id;
  });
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
    const { name, description, campaign_id } = req.body;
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

router.delete('/:id', requireSpreadsheetAccess('manage'), async (req, res) => {
  try {
    await pool.query('DELETE FROM spreadsheets WHERE id = $1', [req.params.id]);
    res.json({ message: 'Spreadsheet deleted.' });
  } catch (err) {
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
// widths. Agents only copy the rows they can see (renumbered from the top).
router.post('/:id/duplicate', requireSpreadsheetAccess('view'), (req, res) => {
  createInTransaction(res, 'Duplicate spreadsheet', async (client) => {
    const orig = (await client.query('SELECT name, description, campaign_id FROM spreadsheets WHERE id = $1', [req.params.id])).rows[0];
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
      // Row mapping old -> new: identity for full access, compacted for agents.
      const visible = await visibleRows(req.user, req.spreadsheetAccess, req.params.id, sheet.id);
      const oldRows = visible ? [...visible.rows].sort((a, b) => a - b) : null;
      // SQL join that renumbers rows; `n` is the placeholder number of its first array.
      const remap = (n) => (oldRows ? `JOIN unnest($${n}::int[], $${n + 1}::int[]) AS m(old_row, new_row) ON m.old_row = t.row_index` : '');
      const newRow = oldRows ? 'm.new_row' : 't.row_index';
      const remapArgs = oldRows ? [oldRows, oldRows.map((_, i) => i)] : [];
      const params = [newId, ns.rows[0].id, req.params.id, sheet.id];
      await client.query(
        `INSERT INTO cells (spreadsheet_id, sheet_id, row_index, col_index, value, updated_by, updated_at)
         SELECT $1, $2, ${newRow}, t.col_index, t.value, $5, NOW()
         FROM cells t ${remap(6)} WHERE t.spreadsheet_id = $3 AND t.sheet_id = $4`,
        [...params, req.user.id, ...remapArgs]
      );
      await client.query(
        `INSERT INTO cell_styles (spreadsheet_id, sheet_id, row_index, col_index, bold, italic, color, background, highlighted, highlight_color)
         SELECT $1, $2, ${newRow}, t.col_index, t.bold, t.italic, t.color, t.background, t.highlighted, t.highlight_color
         FROM cell_styles t ${remap(5)} WHERE t.spreadsheet_id = $3 AND t.sheet_id = $4`,
        [...params, ...remapArgs]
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
});

router.get('/:id/activity', requireSpreadsheetAccess('view'), async (req, res) => {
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
