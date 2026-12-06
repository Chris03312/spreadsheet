// Admin-configured dropdown columns: any spreadsheet column whose header
// matches a configured name becomes a strict dropdown. Options are universal
// (no campaign) or per campaign; a campaign's list for a column replaces the
// universal one (see GET /api/spreadsheets/:id/dropdowns for the merged view).
// Mounted at /api/spreadsheets/dropdowns behind `authenticate`.
const express = require('express');
const pool = require('../db/pool');
const { requireRole, changesNeedSystemAdmin } = require('../middleware/auth');
const rowOrder = require('../lib/rowOrder');
const { upsertCells, broadcastToSheet } = require('../lib/cells');
const { headerKey } = require('../lib/leads');
const { invalidateSheet } = require('../lib/sheetCache');

const router = express.Router();
router.use(requireRole('admin'));
router.use(changesNeedSystemAdmin);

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

// Renamed options: cells in this column that hold an old text get the new one,
// in every spreadsheet the list applies to (a campaign's own list: that
// campaign; Universal: campaigns without their own list for the column).
// Saved with the cell history, like an edit by this admin. Returns the changes
// per sheet so they can be sent to open sheets after the commit.
async function renameInCells(client, campaignId, header, renames, userId) {
  const { rows: books } = await client.query(
    campaignId === null
      ? `SELECT s.id FROM spreadsheets s WHERE NOT EXISTS (
           SELECT 1 FROM column_dropdowns d WHERE d.campaign_id = s.campaign_id AND lower(d.column_header) = lower($1))`
      : 'SELECT id FROM spreadsheets WHERE campaign_id = $1',
    [campaignId === null ? header : campaignId]
  );
  if (!books.length) return [];
  const { rows: sheets } = await client.query('SELECT id, spreadsheet_id FROM sheets WHERE spreadsheet_id = ANY($1::int[])', [books.map((b) => b.id)]);
  const want = headerKey(header);
  const toOf = new Map(renames.map((r) => [r.from, r.to]));
  const changed = [];
  for (const sh of sheets) {
    const order = await rowOrder.getOrder(sh.id);
    if (!order.rids.length) continue;
    const headerRid = order.rids[0];
    const { rows: head } = await client.query(
      'SELECT col_index, value FROM cells WHERE spreadsheet_id = $1 AND sheet_id = $2 AND row_index = $3',
      [sh.spreadsheet_id, sh.id, headerRid]
    );
    const cols = head.filter((h) => headerKey(h.value) === want).map((h) => h.col_index);
    if (!cols.length) continue;
    const { rows: hits } = await client.query(
      `SELECT row_index, col_index, value FROM cells
       WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index = ANY($3::int[]) AND row_index <> $4 AND value = ANY($5::text[])`,
      [sh.spreadsheet_id, sh.id, cols, headerRid, [...toOf.keys()]]
    );
    if (!hits.length) continue;
    const cells = hits.map((h) => ({ row: h.row_index, col: h.col_index, value: toOf.get(h.value) }));
    await upsertCells(client, sh.spreadsheet_id, sh.id, cells, userId, { history: true, source: 'dropdown rename' });
    changed.push({ sheetId: sh.id, cells: cells.map((c) => ({ row: order.pos.get(c.row), col: c.col, value: c.value })).filter((c) => c.row !== undefined) });
  }
  return changed;
}

// PUT / { campaign_id?, column_header, options, renames? } — sets/replaces one
// column's list in that scope. An empty options array removes it from the scope.
// renames: [{ from, to }] options renamed since the last save; cells holding
// `from` in that column change to `to` (only for a `to` that is in the list).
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
    const renames = (Array.isArray(req.body.renames) ? req.body.renames : [])
      .map((r) => ({ from: String((r && r.from) ?? '').trim(), to: String((r && r.to) ?? '').trim() }))
      .filter((r) => r.from && r.to && r.from !== r.to && cleaned.includes(r.to));
    const changed = renames.length ? await renameInCells(client, campaignId, header, renames, req.user.id) : [];
    await client.query('COMMIT');
    const updatedCells = changed.reduce((n, c) => n + c.cells.length, 0);
    res.json({ campaign_id: campaignId, column_header: header, options: cleaned, updated_cells: updatedCells });
    changed.forEach(({ sheetId, cells }) => {
      invalidateSheet(sheetId);
      if (cells.length) broadcastToSheet(req, sheetId, 'cells-batch-changed', { cells, updatedBy: req.user.username });
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23503') return res.status(400).json({ error: 'Campaign not found.' });
    console.error('Update dropdowns error:', err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    client.release();
  }
});

// POST /rename { campaign_id?, from, to } — renames a column's list in that
// scope (its options and their order are kept). 409 if `to` already has a list there.
router.post('/rename', async (req, res) => {
  const from = String(req.body.from || '').trim();
  const to = String(req.body.to || '').trim().slice(0, 255);
  if (!from || !to) return res.status(400).json({ error: 'from and to are required.' });
  const campaignId = scope(req.body.campaign_id);
  try {
    if (from.toLowerCase() !== to.toLowerCase()) {
      const { rows } = await pool.query(
        'SELECT 1 FROM column_dropdowns WHERE lower(column_header) = lower($1) AND campaign_id IS NOT DISTINCT FROM $2 LIMIT 1',
        [to, campaignId]
      );
      if (rows.length) return res.status(409).json({ error: `"${to}" already has a list here.` });
    }
    const { rowCount } = await pool.query(
      'UPDATE column_dropdowns SET column_header = $1 WHERE lower(column_header) = lower($2) AND campaign_id IS NOT DISTINCT FROM $3',
      [to, from, campaignId]
    );
    if (!rowCount) return res.status(404).json({ error: `No list named "${from}" here.` });
    res.json({ campaign_id: campaignId, column_header: to });
  } catch (err) {
    console.error('Rename dropdown error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
