// Per-sheet (tab) routes: tabs, cells, row/column insert & delete, formatting
// and layout. Mounted under /api/spreadsheets behind `authenticate`.
//
// Admins and owners manage everything. Agents (assigned to the spreadsheet's
// campaign) read and edit every row's cells, but never the header row, which
// names the columns the softphone uses. Every write is broadcast to other viewers.
const express = require('express');
const pool = require('../db/pool');
const { requireSpreadsheetAccess, requireRole } = require('../middleware/auth');
const {
  cellRef, logActivity, sheetBelongsTo, touchSpreadsheet, upsertCells,
  shiftSheet, broadcastToSheet, notifyAdmins, cleanExtra,
} = require('../lib/cells');

const { cached, invalidateSheet } = require('../lib/sheetCache');
const { canManage: canManageAccess } = require('../lib/access');
const { applyDialingRule } = require('../lib/dialingRule');
const { leadColumns, buildLeads, isMine, softphoneColumns } = require('../lib/leads');
const { can, DENIED } = require('../lib/privileges');
const rowOrder = require('../lib/rowOrder');
const { getSetting } = require('../lib/settings');
const { startJob, publicJob } = require('../lib/jobs');
const { runExport } = require('../lib/exportJob');

const router = express.Router();
const canView = requireSpreadsheetAccess('view');
const canManage = requireSpreadsheetAccess('manage');
// Edit history, versions and the activity log are for admins only (agents
// don't see who changed what).
const adminOnly = requireRole('admin');

// Any change to a sheet (cells, styles, layout, rows/columns, rename, delete)
// drops its cached cells and styles: before the write, and again once it has
// been answered, so no reader can cache the old data in between.
router.use('/:id/sheets/:sheetId', (req, res, next) => {
  if (req.method !== 'GET') {
    const sheetId = req.params.sheetId;
    invalidateSheet(sheetId);
    res.on('finish', () => invalidateSheet(sheetId));
  }
  next();
});

// 404s unless :sheetId belongs to :id.
async function sheetParam(req, res, next) {
  try {
    if (!(await sheetBelongsTo(req.params.id, req.params.sheetId))) {
      return res.status(404).json({ error: 'Sheet not found.' });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
}

// Sheet layout keys and who may change them: formatting-like ones by anyone
// who can edit cells; freeze panes and hidden rows/columns by admins/owners.
const CONFIG_KEYS = {
  merge: 'edit', borderInfo: 'edit', conditionFormat: 'edit',
  frozen: 'manage', rowhidden: 'manage', colhidden: 'manage',
};

// Why an agent may not change these cells, or null if they may.
// Agents can't touch the header row.
function agentEditError(req, cells) {
  if (req.spreadsheetAccess !== 'agent') return null;
  return cells.some((c) => Number(c.row_index) === 0) ? 'The header row can only be changed by an admin.' : null;
}

// Runs handler(req, client) in a transaction. The handler returns
// { status?, body, after? }; the response is sent (and `after`, e.g. a
// broadcast, runs) only once the COMMIT has succeeded.
function withTransaction(label, handler) {
  return async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await handler(req, client);
      await client.query('COMMIT');
      res.status(out.status || 200).json(out.body);
      if (out.after) out.after();
    } catch (err) {
      await client.query('ROLLBACK');
      console.error(`${label} error:`, err);
      if (!res.headersSent) res.status(500).json({ error: 'Server error.' });
    } finally {
      rowOrder.flushOrder(client); // rows added/inserted/deleted: reload the order
      client.release();
    }
  };
}

// Keeps the last entry per cell (upserts can't touch a key twice).
function uniqueCells(list) {
  const byKey = new Map();
  for (const c of list) {
    const r = Number(c.row_index);
    const col = Number(c.col_index);
    if (Number.isInteger(r) && r >= 0 && Number.isInteger(col) && col >= 0) byKey.set(`${r}:${col}`, { ...c, row_index: r, col_index: col });
  }
  return [...byKey.values()];
}

function tabsChanged(req) {
  const io = req.app.get('io');
  if (io) io.to(`spreadsheet:${req.params.id}`).emit('sheets-changed');
}

// ---- Sheets (tabs) ----

router.get('/:id/sheets', canView, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, spreadsheet_id, name, position FROM sheets WHERE spreadsheet_id = $1 ORDER BY position, id',
      [req.params.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('List sheets error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/:id/sheets', canManage, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 255);
    if (!name) return res.status(400).json({ error: 'Sheet name is required.' });
    const result = await pool.query(
      `INSERT INTO sheets (spreadsheet_id, name, position)
       SELECT $1, $2, COALESCE(MAX(position), -1) + 1 FROM sheets WHERE spreadsheet_id = $1
       RETURNING id, spreadsheet_id, name, position`,
      [req.params.id, name]
    );
    await logActivity(req.params.id, req.user.id, 'add_sheet', `Added sheet "${name}"`);
    tabsChanged(req);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Create sheet error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/:id/sheets/:sheetId', canManage, sheetParam, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 255);
    if (!name) return res.status(400).json({ error: 'Sheet name is required.' });
    const result = await pool.query(
      'UPDATE sheets SET name = $1 WHERE id = $2 RETURNING id, spreadsheet_id, name, position',
      [name, req.params.sheetId]
    );
    await logActivity(req.params.id, req.user.id, 'rename_sheet', `Renamed sheet to "${name}"`);
    tabsChanged(req);
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Rename sheet error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.delete('/:id/sheets/:sheetId', canManage, sheetParam, async (req, res) => {
  try {
    const count = await pool.query('SELECT count(*)::int AS n FROM sheets WHERE spreadsheet_id = $1', [req.params.id]);
    if (count.rows[0].n <= 1) {
      return res.status(400).json({ error: 'Cannot delete the only sheet.' });
    }
    await pool.query('DELETE FROM sheets WHERE id = $1', [req.params.sheetId]);
    await logActivity(req.params.id, req.user.id, 'delete_sheet', 'Deleted sheet');
    tabsChanged(req);
    res.json({ message: 'Sheet deleted.' });
  } catch (err) {
    console.error('Delete sheet error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ---- Cells ----

// Sheet layout: merged cells, borders, freeze panes, hidden rows/columns,
// conditional formatting ({} when never saved).
router.get('/:id/sheets/:sheetId/config', canView, sheetParam, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT config FROM sheet_config WHERE sheet_id = $1 AND spreadsheet_id = $2', [req.params.sheetId, req.params.id]);
    const config = rows.length ? rows[0].config : {};
    // Imported merged cells are stored by row id: send them as rows on screen.
    if (Array.isArray(config.merges)) {
      config.merges = (await toPositions(req.params.sheetId, config.merges.map((m) => ({ ...m, row: m.r }))))
        .map(({ row, c, rs, cs }) => ({ r: row, c, rs, cs }));
    }
    res.json(config);
  } catch (err) {
    console.error('Load sheet config error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Body: { config: { merge?, borderInfo?, conditionFormat?, frozen?, rowhidden?, colhidden? } }.
// Only the keys sent are replaced; keys the caller may not change are ignored.
router.put('/:id/sheets/:sheetId/config', canView, sheetParam, async (req, res) => {
  const incoming = req.body && req.body.config;
  if (!incoming || typeof incoming !== 'object') return res.status(400).json({ error: 'config is required.' });
  const manager = canManageAccess(req.spreadsheetAccess);
  const config = {};
  for (const [key, level] of Object.entries(CONFIG_KEYS)) {
    if (!(key in incoming)) continue;
    if (level === 'manage' && !manager) continue;
    config[key] = incoming[key] ?? null;
  }
  if (!Object.keys(config).length) return res.json({ message: 'Nothing to save.' });
  const json = JSON.stringify(config);
  if (json.length > 2 * 1024 * 1024) return res.status(413).json({ error: 'Sheet layout is too large.' });
  try {
    await pool.query(
      `INSERT INTO sheet_config (sheet_id, spreadsheet_id, config, updated_by, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, NOW())
       ON CONFLICT (sheet_id) DO UPDATE
         SET config = sheet_config.config || EXCLUDED.config, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [req.params.sheetId, req.params.id, json, req.user.id]
    );
    res.json({ message: 'Sheet layout saved.' });
  } catch (err) {
    console.error('Save sheet config error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ---- Version history (built from cell_history) ----------------------------
// A "version" is a 10-minute session of edits. The sheet as it was at a time T
// is today's cells with every later change undone: for each cell changed after
// T, its old_value from the first change after T.

// GET versions: newest first, up to 200: { at (end of session), editors, changes }.
router.get('/:id/sheets/:sheetId/versions', adminOnly, canView, sheetParam, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT to_timestamp(floor(extract(epoch FROM h.created_at) / 600) * 600) AS session,
              max(h.created_at) AS at,
              count(*)::int AS changes,
              array_agg(DISTINCT COALESCE(u.full_name, u.username, 'Unknown')) AS editors
       FROM cell_history h
       LEFT JOIN users u ON u.id = h.user_id
       WHERE h.sheet_id = $1 AND h.spreadsheet_id = $2 AND h.note IS NULL
       GROUP BY session
       ORDER BY session DESC
       LIMIT 200`,
      [req.params.sheetId, req.params.id]
    );
    res.json(rows.map((r) => ({ at: r.at, changes: r.changes, editors: r.editors })));
  } catch (err) {
    console.error('Versions error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Cells whose value differs between now and time `at`: [{ row, col, now, then }].
async function changesSince(db, spreadsheetId, sheetId, at) {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (h.row_index, h.col_index)
            h.row_index, h.col_index, h.old_value AS then_value, COALESCE(c.value, '') AS now_value
     FROM cell_history h
     LEFT JOIN cells c ON c.spreadsheet_id = h.spreadsheet_id AND c.sheet_id = h.sheet_id
                      AND c.row_index = h.row_index AND c.col_index = h.col_index
     WHERE h.sheet_id = $1 AND h.spreadsheet_id = $2 AND h.note IS NULL -- refused edits never changed the cell
       -- Version times reach the browser with millisecond precision; Postgres
       -- keeps microseconds. Compare in milliseconds so a version's own last
       -- edit doesn't count as "after" it.
       AND date_trunc('milliseconds', h.created_at) > $3
     ORDER BY h.row_index, h.col_index, h.created_at ASC, h.id ASC`,
    [sheetId, spreadsheetId, at]
  );
  return rows
    .map((r) => ({ row: r.row_index, col: r.col_index, now: r.now_value || '', then: r.then_value || '' }))
    .filter((r) => r.now !== r.then);
}

// [{ row: rid, ... }] -> the same with row = position; rows no longer in the sheet are dropped.
async function toPositions(sheetId, list) {
  const order = await rowOrder.getOrder(sheetId);
  return list
    .map((c) => ({ ...c, row: order.pos.has(c.row) ? order.pos.get(c.row) : -1 }))
    .filter((c) => c.row >= 0);
}

const versionTime = (req) => {
  const at = new Date(String(req.query.at || (req.body && req.body.at) || ''));
  return Number.isNaN(at.getTime()) ? null : at;
};

// GET what the sheet looked like at ?at= (ISO time), as differences from now.
router.get('/:id/sheets/:sheetId/versions/diff', adminOnly, canView, sheetParam, async (req, res) => {
  const at = versionTime(req);
  if (!at) return res.status(400).json({ error: 'at (a time) is required.' });
  try {
    const changes = await toPositions(req.params.sheetId, await changesSince(pool, req.params.id, req.params.sheetId, at));
    res.json({ at, changes: changes.slice(0, 2000), total: changes.length });
  } catch (err) {
    console.error('Version diff error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// POST { at }: put every cell back to its value at that time (admins/owners).
// Saved like normal edits, so the restore shows in each cell's history and
// can itself be undone by restoring an earlier version.
router.post('/:id/sheets/:sheetId/versions/restore', adminOnly, canManage, sheetParam, withTransaction('Restore version', async (req, client) => {
  const at = versionTime(req);
  if (!at) return { status: 400, body: { error: 'at (a time) is required.' } };
  const changes = await changesSince(client, req.params.id, req.params.sheetId, at);
  if (!changes.length) return { body: { restored: 0 } };
  const list = changes.map((c) => ({ row: c.row, col: c.col, value: c.then, formula: null })); // rows are rids
  await upsertCells(client, req.params.id, req.params.sheetId, list, req.user.id, { skipBlank: false, history: true });
  await touchSpreadsheet(req.params.id, client);
  await logActivity(req.params.id, req.user.id, 'restore', `Restored the version from ${at.toISOString()} (${list.length} cells)`, client);
  const shown = await toPositions(req.params.sheetId, list); // others get positions
  return {
    body: { restored: list.length },
    after: () => broadcastToSheet(req, req.params.sheetId, 'cells-batch-changed', { cells: shown, updatedBy: req.user.username }),
  };
}));

// Edit history of one cell, newest first: ?row=&col= (0-based).
router.get('/:id/sheets/:sheetId/cell-history', adminOnly, canView, sheetParam, async (req, res) => {
  const row = Number(req.query.row);
  const col = Number(req.query.col);
  if (!Number.isInteger(row) || row < 0 || !Number.isInteger(col) || col < 0) {
    return res.status(400).json({ error: 'row and col are required.' });
  }
  try {
    const [rid] = await rowOrder.ridsForRead(req.params.sheetId, [row]);
    if (rid === null) return res.json([]);
    const { rows } = await pool.query(
      `SELECT h.id, h.old_value, h.new_value, h.note, h.created_at, u.username, u.full_name
       FROM cell_history h
       LEFT JOIN users u ON u.id = h.user_id
       WHERE h.sheet_id = $1 AND h.row_index = $2 AND h.col_index = $3 AND h.spreadsheet_id = $4
       ORDER BY h.created_at DESC, h.id DESC
       LIMIT 200`,
      [req.params.sheetId, rid, col, req.params.id]
    );
    res.json(rows);
  } catch (err) {
    console.error('Cell history error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// A sheet's cells (cached briefly, see lib/sheetCache.js). ?from_row=&to_row=
// (0-based, to_row exclusive) returns just those rows, so the browser can show
// the top of a big sheet first and load the rest after. `total_rows` is the
// sheet's full row count either way.
router.get('/:id/sheets/:sheetId/cells', canView, sheetParam, async (req, res) => {
  try {
    // Only the requested rows are read (the unique index covers the range), so
    // opening a 100k-row sheet no longer loads every cell into memory first.
    const { id, sheetId } = req.params;
    const from = Number.isInteger(Number(req.query.from_row)) ? Math.max(0, Number(req.query.from_row)) : 0;
    const to = req.query.to_row !== undefined && Number.isInteger(Number(req.query.to_row))
      ? Math.max(from, Number(req.query.to_row))
      : 2147483647;
    // Rows are looked up by id (lib/rowOrder.js) and sent with their position.
    const order = await rowOrder.getOrder(sheetId);
    const cells = await cached(sheetId, `cells:${from}:${to}`, async () => {
      const rids = order.rids.slice(from, Math.min(to, order.rids.length));
      if (!rids.length) return [];
      const { rows } = await pool.query(
        `SELECT row_index, col_index, value, formula FROM cells
         WHERE spreadsheet_id = $1 AND sheet_id = $2 AND row_index = ANY($3::int[])`,
        [id, sheetId, rids]
      );
      return rows
        .map((c) => ({ ...c, row_index: order.pos.get(c.row_index) }))
        .sort((a, b) => a.row_index - b.row_index || a.col_index - b.col_index);
    });
    // The sheet's row count, sent with the first page so the browser knows how
    // many pages to fetch. No column count: the browser works it out from the cells.
    res.json(from === 0 ? { cells, total_rows: order.rids.length } : { cells });
  } catch (err) {
    console.error('Load cells error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The calling queue: one entry per row with a phone, name, outcome or
// assignee, read from those columns only (lib/leads.js). `columns` tells the
// browser which columns play which role, so it can keep the list current from
// live edits instead of re-fetching it.
router.get('/:id/sheets/:sheetId/leads', canView, sheetParam, async (req, res) => {
  try {
    const { id, sheetId } = req.params;
    const data = await cached(sheetId, 'leads', async () => {
      const order = await rowOrder.getOrder(sheetId);
      const header = (await pool.query(
        'SELECT col_index, value FROM cells WHERE spreadsheet_id = $1 AND sheet_id = $2 AND row_index = $3',
        [id, sheetId, order.rids.length ? order.rids[0] : -1]
      )).rows;
      const columns = leadColumns(
        Object.fromEntries(header.map((c) => [c.col_index, c.value])),
        await getSetting('call_columns', {}).catch(() => ({}))
      );
      const wanted = [...new Set([0, ...columns.phone, ...columns.outcome, ...columns.name, ...columns.assignee])];
      const cells = (await pool.query(
        `SELECT row_index, col_index, value FROM cells
         WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index = ANY($3::int[])`,
        [id, sheetId, wanted]
      )).rows
        .map((c) => ({ ...c, row_index: order.pos.has(c.row_index) ? order.pos.get(c.row_index) : -1 }))
        .filter((c) => c.row_index > 0) // not the header, not orphans
        .sort((a, b) => a.row_index - b.row_index || a.col_index - b.col_index);
      return { columns, leads: buildLeads(cells, columns) };
    });
    res.json({
      columns: data.columns,
      leads: data.leads.map(({ owner, ...lead }) => ({ ...lead, mine: isMine(owner, req.user) })),
    });
  } catch (err) {
    console.error('Load leads error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Find across the whole tab (?q=, case-insensitive "contains"), in row then
// column order. At most FIND_LIMIT matches; `more` says there are others.
// ~2 s on a 6.6M-cell tab (every cell is checked).
// shortcut: no trigram index (it would slow imports); add pg_trgm + GIN on value if searches feel slow.
const FIND_LIMIT = 1000;
router.get('/:id/sheets/:sheetId/search', canView, sheetParam, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 200);
    if (!q) return res.json({ matches: [], more: false });
    const pattern = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const { rows } = await pool.query(
      `SELECT c.row_index, c.col_index FROM cells c
       JOIN sheet_rows r ON r.sheet_id = c.sheet_id AND r.rid = c.row_index
       WHERE c.spreadsheet_id = $1 AND c.sheet_id = $2 AND c.value ILIKE $3
       ORDER BY r.ord, c.col_index LIMIT $4`,
      [req.params.id, req.params.sheetId, pattern, FIND_LIMIT + 1]
    );
    const order = await rowOrder.getOrder(req.params.sheetId);
    res.json({
      matches: rows.slice(0, FIND_LIMIT).map((r) => [order.pos.get(r.row_index), r.col_index]),
      more: rows.length > FIND_LIMIT,
    });
  } catch (err) {
    console.error('Search error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Download the tab as .xlsx: built in the background on a worker thread
// (lib/exportJob.js); the browser polls the job and fetches GET /api/jobs/:id/file.
router.post('/:id/sheets/:sheetId/export', canView, sheetParam, async (req, res) => {
  // Agents download campaign files only with the Export privilege (owners and admins can).
  if (req.spreadsheetAccess === 'agent' && !can(req.user, 'export')) return res.status(403).json({ error: DENIED.export });
  try {
    const { rows: [info] } = await pool.query(
      `SELECT s.name AS sheet_name, sp.name AS spreadsheet_name
       FROM sheets s JOIN spreadsheets sp ON sp.id = s.spreadsheet_id WHERE s.id = $1`,
      [req.params.sheetId]
    );
    const safe = (v) => String(v || '').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 100);
    const fileName = `${safe(info.spreadsheet_name) || 'Spreadsheet'} - ${safe(info.sheet_name) || 'Sheet'}.xlsx`;
    const job = startJob(req.user.id, 'export', `Download "${info.sheet_name}"`, () => runExport({
      spreadsheetId: Number(req.params.id),
      sheetId: Number(req.params.sheetId),
      sheetName: info.sheet_name,
      fileName,
    }));
    res.status(202).json({ job: publicJob(job) });
  } catch (err) {
    console.error('Export error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The single save path for cell edits (typing, paste, fill, replace).
router.put('/:id/sheets/:sheetId/cells', canView, sheetParam, withTransaction('Update cells', async (req, client) => {
  const { cells } = req.body;
  if (!Array.isArray(cells) || cells.length === 0) {
    return { status: 400, body: { error: 'cells array is required.' } };
  }
  const denied = agentEditError(req, cells);
  if (denied) return { status: 403, body: { error: denied } };
  // Agents without Edit cells: only the columns the softphone fills.
  if (req.spreadsheetAccess === 'agent' && !can(req.user, 'edit_cells')) {
    const order = await rowOrder.getOrder(req.params.sheetId);
    const header = (await client.query(
      'SELECT col_index, value FROM cells WHERE spreadsheet_id = $1 AND sheet_id = $2 AND row_index = $3',
      [req.params.id, req.params.sheetId, order.rids.length ? order.rids[0] : -1]
    )).rows;
    const allowed = softphoneColumns(Object.fromEntries(header.map((c) => [c.col_index, c.value])), await getSetting('call_columns', {}).catch(() => ({})));
    if (cells.some((c) => !allowed.has(Number(c.col_index)))) return { status: 403, body: { error: DENIED.edit_cells } };
  }

  let list = cells.map((c) => ({
    row: c.row_index,
    col: c.col_index,
    value: c.value ?? '',
    formula: c.formula ?? null,
  }));

  // Agents: a Dialing Time outside the allowed window is refused, put back to
  // its stored value, and the attempt is kept in the cell's history.
  let reverted = [];
  if (req.spreadsheetAccess === 'agent') {
    const { allowed, refused, windowMinutes } = await applyDialingRule(req.params.id, req.params.sheetId, list);
    list = allowed;
    if (refused.length) {
      const refusedRids = await rowOrder.ridsForWrite(client, req.params.sheetId, refused.map((c) => Number(c.row)));
      const { rows: kept } = await client.query(
        `SELECT k.r AS row_index, k.c AS col_index, COALESCE(c.value, '') AS value
         FROM unnest($3::int[], $4::int[]) AS k(r, c)
         LEFT JOIN cells c ON c.spreadsheet_id = $1 AND c.sheet_id = $2 AND c.row_index = k.r AND c.col_index = k.c`,
        [req.params.id, req.params.sheetId, refusedRids, refused.map((c) => c.col)]
      );
      const keptValue = new Map(kept.map((k) => [`${k.row_index}:${k.col_index}`, k.value]));
      // row_index in the reply is the position (what the browser shows); history stores the rid.
      reverted = refused.map((c, i) => ({ row_index: c.row, rid: refusedRids[i], col_index: c.col, value: keptValue.get(`${refusedRids[i]}:${c.col}`) || '', attempted: String(c.value) }));
      await client.query(
        `INSERT INTO cell_history (spreadsheet_id, sheet_id, row_index, col_index, old_value, new_value, user_id, note)
         SELECT $1, $2, x.r, x.c, x.o, x.n, $3, $4
         FROM unnest($5::int[], $6::int[], $7::text[], $8::text[]) AS x(r, c, o, n)`,
        [
          req.params.id, req.params.sheetId, req.user.id, `Reverted: Dialing Time must be within ${windowMinutes} min of the real time`,
          reverted.map((r) => r.rid), reverted.map((r) => r.col_index), reverted.map((r) => r.value), reverted.map((r) => r.attempted),
        ]
      );
      reverted = reverted.map(({ rid, ...r }) => r);
    }
  }
  if (list.length) {
    // Positions -> row ids (typing below the last row adds rows); others still get positions.
    const rids = await rowOrder.ridsForWrite(client, req.params.sheetId, list.map((c) => Number(c.row)));
    await upsertCells(client, req.params.id, req.params.sheetId, list.map((c, i) => ({ ...c, row: rids[i] })), req.user.id, { skipBlank: false, history: true });
    await touchSpreadsheet(req.params.id, client);
  }

  return {
    body: { message: 'Cells updated.', reverted },
    after: () => {
      if (!list.length) return;
      broadcastToSheet(req, req.params.sheetId, 'cells-batch-changed', { cells: list, updatedBy: req.user.username });
      notifyAdmins(req, {
        spreadsheetId: Number(req.params.id),
        sheetId: Number(req.params.sheetId),
        type: list.length === 1 ? 'cell-edit' : 'batch-edit',
        cellCount: list.length,
        cellRef: cellRef(Number(list[0].row) || 0, Number(list[0].col) || 0),
      });
    },
  };
}));

// Insert or delete rows/columns (admin/owner). Body: { axis: 'row' | 'col', index, count }
// with count > 0 to insert and count < 0 to delete. Rows only change the row
// order (lib/rowOrder.js): instant at any size, no cell moves. Columns still
// shift cells, formatting, comments and sizes, so they keep a size limit.
const MAX_SHIFT_CELLS = 50000; // ~a few seconds of renumbering (columns)
router.post('/:id/sheets/:sheetId/structure', canView, sheetParam, withTransaction('Structure change', async (req, client) => {
  const { axis } = req.body;
  // Admins and owners change any structure; agents with Insert & delete rows, rows only.
  if (!canManageAccess(req.spreadsheetAccess)) {
    const agentRows = req.spreadsheetAccess === 'agent' && axis === 'row' && can(req.user, 'insert_delete_rows');
    if (!agentRows) return { status: 403, body: { error: req.spreadsheetAccess === 'agent' && axis === 'row' ? DENIED.insert_delete_rows : 'Only an admin or the file\'s owner can do this.' } };
  }
  const index = Number(req.body.index);
  const count = Number(req.body.count);
  if (!['row', 'col'].includes(axis) || !Number.isInteger(index) || index < 0
      || !Number.isInteger(count) || count === 0 || Math.abs(count) > 10000) {
    return { status: 400, body: { error: 'axis (row|col), index >= 0 and a non-zero count are required.' } };
  }
  if (axis === 'row') {
    if (count > 0) await rowOrder.insertRows(client, req.params.sheetId, index, count);
    else await rowOrder.deleteRows(client, req.params.id, req.params.sheetId, index, -count);
    return structureDone(req, client, axis, index, count);
  }
  // Columns: every cell at or after `index` is renumbered (twice, see shiftSheet),
  // so a change near the left of a 100k-row tab rewrites millions of cells. Refuse those.
  // shortcut: column numbers are stored per cell; an order table like rows' would make this instant too.
  const from = count < 0 ? index - count : index;
  // Counts only up to the limit (stops early), so a huge tab answers fast.
  const { rows: [{ n }] } = await client.query(
    `SELECT count(*)::int AS n FROM (SELECT 1 FROM cells WHERE spreadsheet_id = $1 AND sheet_id = $2
       AND ${axis === 'row' ? 'row_index' : 'col_index'} >= $3 LIMIT $4) t`,
    [req.params.id, req.params.sheetId, from, MAX_SHIFT_CELLS + 1]
  );
  if (n > MAX_SHIFT_CELLS) {
    const what = axis === 'row' ? 'rows' : 'columns';
    return {
      status: 400,
      body: {
        error: `Too much data after this point to ${count > 0 ? 'insert' : 'delete'} ${what} here (more than ${MAX_SHIFT_CELLS.toLocaleString()} cells would move). `
          + 'Add columns after the last one instead.',
      },
    };
  }
  await shiftSheet(client, req.params.id, req.params.sheetId, axis, index, count);
  return structureDone(req, client, axis, index, count);
}));

async function structureDone(req, client, axis, index, count) {
  await touchSpreadsheet(req.params.id, client);
  const what = `${Math.abs(count)} ${axis === 'row' ? 'row' : 'column'}${Math.abs(count) > 1 ? 's' : ''}`;
  const where = axis === 'row' ? `row ${index + 1}` : `column ${cellRef(0, index).replace(/\d+$/, '')}`;
  await logActivity(req.params.id, req.user.id, count > 0 ? 'insert' : 'delete',
    `${count > 0 ? 'Inserted' : 'Deleted'} ${what} at ${where}`, client);
  return {
    body: { message: 'Structure updated.' },
    after: () => broadcastToSheet(req, req.params.sheetId, 'sheet-reload', { reason: 'structure', updatedBy: req.user.username }),
  };
}

// ---- Formatting ----

router.get('/:id/sheets/:sheetId/styles', canView, sheetParam, async (req, res) => {
  try {
    // Optional ?from_row=&to_row= (the new grid loads formatting page by page).
    const ranged = req.query.from_row !== undefined || req.query.to_row !== undefined;
    const from = Number.isInteger(Number(req.query.from_row)) ? Math.max(0, Number(req.query.from_row)) : 0;
    const to = Number.isInteger(Number(req.query.to_row)) ? Math.max(from, Number(req.query.to_row)) : 2147483647;
    // Stored by row id; sent with positions (lib/rowOrder.js).
    const order = await rowOrder.getOrder(req.params.sheetId);
    const rows = await cached(req.params.sheetId, ranged ? `styles:${from}:${to}` : 'styles', async () => {
      const rids = order.rids.slice(from, Math.min(to, order.rids.length));
      if (!rids.length) return [];
      const { rows: found } = await pool.query(
        `SELECT row_index, col_index, bold, italic, color, background, highlighted, highlight_color, extra
         FROM cell_styles WHERE spreadsheet_id = $1 AND sheet_id = $2 AND row_index = ANY($3::int[])`,
        [req.params.id, req.params.sheetId, rids]
      );
      return found.map((st) => ({ ...st, row_index: order.pos.get(st.row_index) }));
    });
    res.json(rows);
  } catch (err) {
    console.error('List styles error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/:id/sheets/:sheetId/styles', canView, sheetParam, async (req, res) => {
  try {
    const styles = Array.isArray(req.body.styles) ? uniqueCells(req.body.styles) : [];
    if (styles.length === 0) return res.status(400).json({ error: 'styles array is required.' });
    const denied = agentEditError(req, styles);
    if (denied) return res.status(403).json({ error: denied });
    const extraOf = (s) => cleanExtra(s.extra);
    const rids = await rowOrder.ridsForWriteNow(req.params.sheetId, styles.map((st) => st.row_index));
    await pool.query(
      `INSERT INTO cell_styles (spreadsheet_id, sheet_id, row_index, col_index, bold, italic, color, background, extra, updated_at)
       SELECT $1, $2, r, c, b, i, fg, bg, x::jsonb, NOW()
       FROM unnest($3::int[], $4::int[], $5::bool[], $6::bool[], $7::text[], $8::text[], $9::text[]) AS t(r, c, b, i, fg, bg, x)
       ON CONFLICT (spreadsheet_id, sheet_id, row_index, col_index)
       DO UPDATE SET bold = EXCLUDED.bold, italic = EXCLUDED.italic, color = EXCLUDED.color,
                     background = EXCLUDED.background, extra = EXCLUDED.extra, updated_at = NOW()`,
      [
        req.params.id, req.params.sheetId,
        rids, styles.map((s) => s.col_index),
        styles.map((s) => !!s.bold), styles.map((s) => !!s.italic),
        styles.map((s) => s.color || null), styles.map((s) => s.background || null),
        styles.map((s) => { const x = extraOf(s); return x ? JSON.stringify(x) : null; }),
      ]
    );
    await logActivity(req.params.id, req.user.id, 'format', `Formatted ${styles.length} cell${styles.length > 1 ? 's' : ''}`);
    res.json({ message: 'Styles updated.' });
    broadcastToSheet(req, req.params.sheetId, 'styles-changed', {
      styles: styles.map(({ row_index, col_index, bold, italic, color, background, extra }) => ({
        row_index, col_index, bold: !!bold, italic: !!italic, color: color || '', background: background || '',
        extra: cleanExtra(extra),
      })),
    });
    notifyAdmins(req, { spreadsheetId: Number(req.params.id), sheetId: Number(req.params.sheetId), type: 'style-change' });
  } catch (err) {
    console.error('Update styles error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Clear formatting from cells.
router.delete('/:id/sheets/:sheetId/styles', canView, sheetParam, async (req, res) => {
  try {
    const cells = Array.isArray(req.body.cells) ? uniqueCells(req.body.cells) : [];
    if (cells.length === 0) return res.status(400).json({ error: 'cells array is required.' });
    const denied = agentEditError(req, cells);
    if (denied) return res.status(403).json({ error: denied });
    const rids = await rowOrder.ridsForRead(req.params.sheetId, cells.map((c) => c.row_index));
    const keep = cells.map((_, i) => rids[i] !== null);
    await pool.query(
      `DELETE FROM cell_styles
       WHERE spreadsheet_id = $1 AND sheet_id = $2
         AND (row_index, col_index) IN (SELECT * FROM unnest($3::int[], $4::int[]))`,
      [req.params.id, req.params.sheetId, rids.filter((_, i) => keep[i]), cells.filter((_, i) => keep[i]).map((c) => c.col_index)]
    );
    res.json({ message: 'Styles cleared.' });
    broadcastToSheet(req, req.params.sheetId, 'styles-changed', {
      styles: cells.map(({ row_index, col_index }) => ({ row_index, col_index, remove: true })),
    });
  } catch (err) {
    console.error('Clear styles error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Set/clear the "done" highlight with a user-picked color. Only touches the
// highlight fields so bold/italic/colors on the same cell are kept.
router.put('/:id/sheets/:sheetId/highlight', canView, sheetParam, async (req, res) => {
  try {
    const { highlighted, color } = req.body;
    const cells = Array.isArray(req.body.cells) ? uniqueCells(req.body.cells) : [];
    if (cells.length === 0 || typeof highlighted !== 'boolean') {
      return res.status(400).json({ error: 'cells array and highlighted boolean are required.' });
    }
    const denied = agentEditError(req, cells);
    if (denied) return res.status(403).json({ error: denied });
    const highlightColor = highlighted ? (color || null) : null;
    const rids = await rowOrder.ridsForWriteNow(req.params.sheetId, cells.map((c) => c.row_index));
    await pool.query(
      `INSERT INTO cell_styles (spreadsheet_id, sheet_id, row_index, col_index, highlighted, highlight_color, updated_at)
       SELECT $1, $2, r, c, $5, $6, NOW() FROM unnest($3::int[], $4::int[]) AS t(r, c)
       ON CONFLICT (spreadsheet_id, sheet_id, row_index, col_index)
       DO UPDATE SET highlighted = EXCLUDED.highlighted, highlight_color = EXCLUDED.highlight_color, updated_at = NOW()`,
      [req.params.id, req.params.sheetId, rids, cells.map((c) => c.col_index), highlighted, highlightColor]
    );
    await logActivity(req.params.id, req.user.id, 'highlight', `${highlighted ? 'Highlighted' : 'Unhighlighted'} ${cells.length} cell${cells.length > 1 ? 's' : ''}`);
    res.json({ message: 'Highlight updated.' });
    broadcastToSheet(req, req.params.sheetId, 'styles-changed', {
      styles: cells.map(({ row_index, col_index }) => ({ row_index, col_index, highlighted, highlightColor: highlightColor || '' })),
    });
    notifyAdmins(req, { spreadsheetId: Number(req.params.id), sheetId: Number(req.params.sheetId), type: 'style-change' });
  } catch (err) {
    console.error('Update highlight error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ---- Whole-column formatting ----

// A format change from the toolbar: { bold?, italic?, color?, background?, extra? }.
// Missing keys are left alone; null color/background or a null extra key removes it.
const HEX = /^#[0-9a-f]{6}$/i;
function cleanPatch(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const k of ['bold', 'italic']) if (typeof p[k] === 'boolean') out[k] = p[k];
  for (const k of ['color', 'background']) {
    if (p[k] === null || p[k] === '') out[k] = null;
    else if (typeof p[k] === 'string' && HEX.test(p[k])) out[k] = p[k].toLowerCase();
  }
  if (p.extra && typeof p.extra === 'object') {
    // cleanExtra reads null as 0, so only the values being set go through it.
    const set = cleanExtra(Object.fromEntries(Object.entries(p.extra).filter(([, v]) => v !== null))) || {};
    const removed = Object.keys(p.extra).filter((k) => p.extra[k] === null && ['ff', 'fs', 'un', 'cl', 'ht', 'vt', 'tb', 'tr', 'ct', 'v'].includes(k));
    out.extra = { ...Object.fromEntries(removed.map((k) => [k, null])), ...set };
  }
  return out;
}
// Same merge as the client's applyPatch (lib/sheetStyles.js).
function mergeStyle(style, patch) {
  const next = { ...(style || {}) };
  for (const k of ['bold', 'italic', 'color', 'background']) if (patch[k] !== undefined) next[k] = patch[k];
  if (patch.extra) {
    const extra = { ...(next.extra || {}) };
    Object.entries(patch.extra).forEach(([k, v]) => { if (v === null) delete extra[k]; else extra[k] = v; });
    next.extra = Object.keys(extra).length ? extra : null;
  }
  return next;
}
const cleanCols = (cols) => [...new Set((Array.isArray(cols) ? cols : []).map(Number).filter((c) => Number.isInteger(c) && c >= 0 && c < 16384))];

router.get('/:id/sheets/:sheetId/column-styles', canView, sheetParam, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT col_index, style FROM column_styles WHERE spreadsheet_id = $1 AND sheet_id = $2',
      [req.params.id, req.params.sheetId]
    );
    res.json(rows);
  } catch (err) {
    console.error('List column styles error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Body: { cols: [0, 3], patch }. Sets the columns' format and applies the same
// change to cells there that have their own format, like Google Sheets. The
// header row is left as it is. Any size of tab: one statement per step.
router.put('/:id/sheets/:sheetId/column-styles', canView, sheetParam, withTransaction('Column format', async (req, client) => {
  const cols = cleanCols(req.body.cols);
  const patch = cleanPatch(req.body.patch);
  if (!cols.length || !Object.keys(patch).length) return { status: 400, body: { error: 'cols and a format change are required.' } };
  const { rows: current } = await client.query(
    'SELECT col_index, style FROM column_styles WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index = ANY($3::int[]) FOR UPDATE',
    [req.params.id, req.params.sheetId, cols]
  );
  const byCol = new Map(current.map((r) => [r.col_index, r.style]));
  const styles = cols.map((c) => mergeStyle(byCol.get(c), patch));
  await client.query(
    `INSERT INTO column_styles (spreadsheet_id, sheet_id, col_index, style)
     SELECT $1, $2, c, s::jsonb FROM unnest($3::int[], $4::text[]) AS t(c, s)
     ON CONFLICT (spreadsheet_id, sheet_id, col_index) DO UPDATE SET style = EXCLUDED.style`,
    [req.params.id, req.params.sheetId, cols, styles.map((s) => JSON.stringify(s))]
  );
  const order = await rowOrder.getOrder(req.params.sheetId);
  const headerRid = order.rids.length ? order.rids[0] : -1;
  await client.query(
    `UPDATE cell_styles SET
       bold = COALESCE($5::bool, bold), italic = COALESCE($6::bool, italic),
       color = CASE WHEN $7 THEN $8 ELSE color END,
       background = CASE WHEN $9 THEN $10 ELSE background END,
       extra = CASE WHEN $11::jsonb IS NULL THEN extra
                    ELSE NULLIF(jsonb_strip_nulls(COALESCE(extra, '{}'::jsonb) || $11::jsonb), '{}'::jsonb) END,
       updated_at = NOW()
     WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index = ANY($3::int[]) AND row_index <> $4`,
    [
      req.params.id, req.params.sheetId, cols, headerRid,
      patch.bold ?? null, patch.italic ?? null,
      patch.color !== undefined, patch.color ?? null,
      patch.background !== undefined, patch.background ?? null,
      patch.extra ? JSON.stringify(patch.extra) : null,
    ]
  );
  await logActivity(req.params.id, req.user.id, 'format', `Formatted column${cols.length > 1 ? 's' : ''} ${cols.map((c) => cellRef(0, c).replace(/\d+$/, '')).join(', ')}`, client);
  return {
    body: { message: 'Column format updated.' },
    after: () => broadcastToSheet(req, req.params.sheetId, 'column-styles-changed', { cols, patch }),
  };
}));

// Clear formatting of whole columns (their own and their cells'), header row kept.
router.delete('/:id/sheets/:sheetId/column-styles', canView, sheetParam, withTransaction('Clear column format', async (req, client) => {
  const cols = cleanCols(req.body.cols);
  if (!cols.length) return { status: 400, body: { error: 'cols is required.' } };
  await client.query('DELETE FROM column_styles WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index = ANY($3::int[])', [req.params.id, req.params.sheetId, cols]);
  const order = await rowOrder.getOrder(req.params.sheetId);
  const headerRid = order.rids.length ? order.rids[0] : -1;
  await client.query(
    'DELETE FROM cell_styles WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index = ANY($3::int[]) AND row_index <> $4',
    [req.params.id, req.params.sheetId, cols, headerRid]
  );
  return {
    body: { message: 'Column format cleared.' },
    after: () => broadcastToSheet(req, req.params.sheetId, 'column-styles-changed', { cols, clear: true }),
  };
}));

// ---- Layout (column widths + row heights) ----

router.get('/:id/sheets/:sheetId/layout', canView, sheetParam, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT layout_type, index, size FROM spreadsheet_layouts WHERE spreadsheet_id = $1 AND sheet_id = $2',
      [req.params.id, req.params.sheetId]
    );
    const colWidths = {};
    const rowHeights = {};
    result.rows.forEach((r) => {
      if (r.layout_type === 'col_width') colWidths[r.index] = r.size;
      // Row heights are by real row number; agents' compact view doesn't use them.
      else if (r.layout_type === 'row_height' && !req.visible) rowHeights[r.index] = r.size;
    });
    res.json({ colWidths, rowHeights });
  } catch (err) {
    console.error('Load layout error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/:id/sheets/:sheetId/layout', canManage, sheetParam, withTransaction('Save layout', async (req, client) => {
  const { colWidths, rowHeights } = req.body;
  await client.query(
    'DELETE FROM spreadsheet_layouts WHERE spreadsheet_id = $1 AND sheet_id = $2',
    [req.params.id, req.params.sheetId]
  );

  const values = [];
  const params = [];
  const add = (sizes, type, min) => {
    if (!sizes || typeof sizes !== 'object') return;
    Object.entries(sizes).forEach(([idx, size]) => {
      const i = Number(idx);
      const s = Number(size);
      if (!Number.isInteger(i) || i < 0 || !Number.isInteger(s) || s < min) return;
      const b = params.length;
      params.push(req.params.id, req.params.sheetId, type, i, s);
      values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, NOW())`);
    });
  };
  add(colWidths, 'col_width', 20);
  add(rowHeights, 'row_height', 14);

  if (values.length > 0) {
    await client.query(
      `INSERT INTO spreadsheet_layouts (spreadsheet_id, sheet_id, layout_type, index, size, updated_at)
       VALUES ${values.join(', ')}`,
      params
    );
  }
  return { body: { message: 'Layout saved.' } };
}));

module.exports = router;
