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
const { can, DENIED, requireSheetEdit } = require('../lib/privileges');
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

const TAB_COLS = 'id, spreadsheet_id, name, position, color, hidden';
const TAB_COLOR = /^#[0-9a-f]{6}$/i;

router.get('/:id/sheets', canView, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ${TAB_COLS} FROM sheets WHERE spreadsheet_id = $1 ORDER BY position, id`,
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
    // after_sheet_id: put it right after that tab (the open one), like Google Sheets; else at the end.
    const after = Number.isInteger(Number(req.body.after_sheet_id)) && Number(req.body.after_sheet_id) > 0 ? Number(req.body.after_sheet_id) : null;
    const result = await pool.query(
      `WITH src AS (SELECT position FROM sheets WHERE id = $3 AND spreadsheet_id = $1),
            shifted AS (UPDATE sheets SET position = position + 1
                        WHERE spreadsheet_id = $1 AND position > (SELECT position FROM src) RETURNING id)
       INSERT INTO sheets (spreadsheet_id, name, position)
       SELECT $1, $2, COALESCE((SELECT position FROM src) + 1, (SELECT COALESCE(MAX(position), -1) + 1 FROM sheets WHERE spreadsheet_id = $1))
       RETURNING ${TAB_COLS}`,
      [req.params.id, name, after]
    );
    await logActivity(req.params.id, req.user.id, 'add_sheet', `Added sheet "${name}"`);
    tabsChanged(req);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Create sheet error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Body: any of { name, color ('#rrggbb' or null), hidden }.
router.put('/:id/sheets/:sheetId', canManage, sheetParam, async (req, res) => {
  try {
    const body = req.body || {};
    const sets = [];
    const vals = [];
    const notes = [];
    if (body.name !== undefined) {
      const name = String(body.name || '').trim().slice(0, 255);
      if (!name) return res.status(400).json({ error: 'Sheet name is required.' });
      vals.push(name); sets.push(`name = $${vals.length}`); notes.push(`Renamed sheet to "${name}"`);
    }
    if (body.color !== undefined) {
      if (body.color !== null && !TAB_COLOR.test(body.color)) return res.status(400).json({ error: 'Invalid colour.' });
      vals.push(body.color); sets.push(`color = $${vals.length}`);
    }
    if (body.hidden !== undefined) {
      const hidden = body.hidden === true;
      if (hidden) {
        const { rows } = await pool.query('SELECT count(*)::int AS n FROM sheets WHERE spreadsheet_id = $1 AND NOT hidden AND id <> $2', [req.params.id, req.params.sheetId]);
        if (rows[0].n === 0) return res.status(400).json({ error: 'At least one sheet must stay visible.' });
      }
      vals.push(hidden); sets.push(`hidden = $${vals.length}`); notes.push(hidden ? 'Hid a sheet' : 'Unhid a sheet');
    }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
    vals.push(req.params.sheetId);
    const result = await pool.query(`UPDATE sheets SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING ${TAB_COLS}`, vals);
    for (const note of notes) await logActivity(req.params.id, req.user.id, 'update_sheet', note);
    tabsChanged(req);
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Update sheet error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Copies a tab (values, formatting, row order, sizes, layout) right after it as
// "Copy of <name>". History, comments and call logs stay with the original.
router.post('/:id/sheets/:sheetId/duplicate', canManage, sheetParam, withTransaction('Duplicate sheet', async (req, client) => {
  const from = req.params.sheetId;
  const id = req.params.id;
  const { rows: [src] } = await client.query('SELECT name, position, color FROM sheets WHERE id = $1', [from]);
  await client.query('UPDATE sheets SET position = position + 1 WHERE spreadsheet_id = $1 AND position > $2', [id, src.position]);
  const { rows: [tab] } = await client.query(
    `INSERT INTO sheets (spreadsheet_id, name, position, color) VALUES ($1, $2, $3, $4) RETURNING ${TAB_COLS}`,
    [id, `Copy of ${src.name}`.slice(0, 255), src.position + 1, src.color]
  );
  const to = tab.id;
  await client.query('INSERT INTO sheet_rows (sheet_id, rid, ord) SELECT $2, rid, ord FROM sheet_rows WHERE sheet_id = $1', [from, to]);
  await client.query(`INSERT INTO cells (spreadsheet_id, sheet_id, row_index, col_index, value, formula, updated_by)
    SELECT spreadsheet_id, $2, row_index, col_index, value, formula, $3 FROM cells WHERE sheet_id = $1`, [from, to, req.user.id]);
  await client.query(`INSERT INTO cell_styles (spreadsheet_id, sheet_id, row_index, col_index, bold, italic, color, background, highlighted, highlight_color, extra)
    SELECT spreadsheet_id, $2, row_index, col_index, bold, italic, color, background, highlighted, highlight_color, extra FROM cell_styles WHERE sheet_id = $1`, [from, to]);
  await client.query(`INSERT INTO column_styles (spreadsheet_id, sheet_id, col_index, style)
    SELECT spreadsheet_id, $2, col_index, style FROM column_styles WHERE sheet_id = $1`, [from, to]);
  await client.query(`INSERT INTO spreadsheet_layouts (spreadsheet_id, sheet_id, layout_type, index, size)
    SELECT spreadsheet_id, $2, layout_type, index, size FROM spreadsheet_layouts WHERE sheet_id = $1`, [from, to]);
  await client.query(`INSERT INTO sheet_config (sheet_id, spreadsheet_id, config, updated_by)
    SELECT $2, spreadsheet_id, config, $3 FROM sheet_config WHERE sheet_id = $1`, [from, to, req.user.id]);
  await logActivity(id, req.user.id, 'add_sheet', `Duplicated sheet "${src.name}"`, client);
  return { status: 201, body: tab, after: () => tabsChanged(req) };
}));

router.delete('/:id/sheets/:sheetId', canManage, sheetParam, async (req, res) => {
  try {
    const count = await pool.query('SELECT count(*)::int AS n FROM sheets WHERE spreadsheet_id = $1', [req.params.id]);
    if (count.rows[0].n <= 1) {
      return res.status(400).json({ error: 'Cannot delete the only sheet.' });
    }
    const visible = await pool.query('SELECT count(*)::int AS n FROM sheets WHERE spreadsheet_id = $1 AND NOT hidden AND id <> $2', [req.params.id, req.params.sheetId]);
    if (visible.rows[0].n === 0) return res.status(400).json({ error: 'Unhide another sheet before deleting the last visible one.' });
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
router.put('/:id/sheets/:sheetId/config', canView, requireSheetEdit, sheetParam, async (req, res) => {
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

// Merge / unmerge cells, like Google Sheets' Merge menu. Anyone who can edit the sheet.
// Body: { kind: 'all' | 'horizontal' | 'vertical' | 'unmerge' | 'restore', ranges: [{ r, c, rs, cs }],
//        merges?: [{ r, c, rs, cs }] (restore: exactly these inside the ranges; for undo/redo) }
// in rows on screen. Every merge touching a range is replaced. Values in the
// covered cells are kept (they show again after Unmerge). Saved by row id, so
// a merge moves with its rows when rows are inserted above it.
const MERGE_KINDS = new Set(['all', 'horizontal', 'vertical', 'unmerge', 'restore']);
const MAX_SHEET_MERGES = 20000;
const okInt = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const overlaps = (a, b) => a.r < b.r + b.rs && b.r < a.r + a.rs && a.c < b.c + b.cs && b.c < a.c + a.cs;

router.put('/:id/sheets/:sheetId/merges', canView, requireSheetEdit, sheetParam, withTransaction('Merge cells', async (req, client) => {
  const { kind } = req.body || {};
  const ranges = (Array.isArray(req.body && req.body.ranges) ? req.body.ranges : [])
    .map((g) => ({ r: Number(g && g.r), c: Number(g && g.c), rs: Number(g && g.rs), cs: Number(g && g.cs) }))
    .filter((g) => okInt(g.r, 0, 10000000) && okInt(g.c, 0, 100000) && okInt(g.rs, 1, 1000000) && okInt(g.cs, 1, 1000))
    .slice(0, 50);
  if (!MERGE_KINDS.has(kind) || !ranges.length) return { status: 400, body: { error: 'Choose cells to merge.' } };
  if (req.spreadsheetAccess === 'agent' && ranges.some((g) => g.r === 0)) return { status: 403, body: { error: 'The header row can only be changed by an admin.' } };
  const { sheetId, id } = req.params;

  await client.query('SELECT pg_advisory_xact_lock($1)', [Number(sheetId)]); // one merge change per sheet at a time
  const { rows } = await client.query('SELECT config FROM sheet_config WHERE sheet_id = $1', [sheetId]);
  const order = await rowOrder.getOrder(sheetId);
  const existing = ((rows[0] && rows[0].config.merges) || [])
    .map((m) => ({ ...m, r: order.pos.has(m.r) ? order.pos.get(m.r) : -1 }))
    .filter((m) => m.r >= 0);
  const merges = existing.filter((m) => !ranges.some((g) => overlaps(m, g)));
  if (kind === 'restore') {
    (Array.isArray(req.body.merges) ? req.body.merges : []).slice(0, MAX_SHEET_MERGES)
      .map((g) => ({ r: Number(g && g.r), c: Number(g && g.c), rs: Number(g && g.rs), cs: Number(g && g.cs) }))
      .filter((g) => okInt(g.r, 0, 10000000) && okInt(g.c, 0, 100000) && okInt(g.rs, 1, 1000000) && okInt(g.cs, 1, 1000) && g.rs * g.cs > 1)
      .forEach((g) => merges.push(g));
  } else if (kind !== 'unmerge') {
    for (const g of ranges) {
      if (kind === 'all' && g.rs * g.cs > 1) merges.push(g);
      if (kind === 'horizontal' && g.cs > 1) for (let i = 0; i < g.rs && merges.length <= MAX_SHEET_MERGES; i += 1) merges.push({ r: g.r + i, c: g.c, rs: 1, cs: g.cs });
      if (kind === 'vertical' && g.rs > 1) for (let j = 0; j < g.cs; j += 1) merges.push({ r: g.r, c: g.c + j, rs: g.rs, cs: 1 });
    }
  }
  if (merges.length > MAX_SHEET_MERGES) return { status: 400, body: { error: `A sheet can have at most ${MAX_SHEET_MERGES.toLocaleString()} merged ranges.` } };

  // Rows on screen -> row ids (adds rows when a merge reaches past the last one).
  const last = merges.reduce((m, g) => Math.max(m, g.r + g.rs - 1), -1);
  const rids = merges.length ? await rowOrder.ridsForWrite(client, sheetId, [...merges.map((g) => g.r), last]) : [];
  const saved = merges.map((g, i) => ({ r: rids[i], c: g.c, rs: g.rs, cs: g.cs }));
  await client.query(
    `INSERT INTO sheet_config (sheet_id, spreadsheet_id, config, updated_by, updated_at)
     VALUES ($1, $2, $3::jsonb, $4, NOW())
     ON CONFLICT (sheet_id) DO UPDATE
       SET config = sheet_config.config || EXCLUDED.config, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [sheetId, id, JSON.stringify({ merges: saved }), req.user.id]
  );
  await logActivity(id, req.user.id, 'merge', kind === 'unmerge' ? 'Unmerged cells' : kind === 'restore' ? 'Undid a merge change' : 'Merged cells', client);
  const shown = merges.map(({ r, c, rs, cs }) => ({ r, c, rs, cs }));
  return { body: { merges: shown }, after: () => broadcastToSheet(req, sheetId, 'merges-changed', { sheetId: Number(sheetId) }) };
}));

// ---- Filter (one per tab, shared: everyone in the tab sees the same rows) ----
// config.filter: null (off) or { cols: { [col]: { values?: string[], contains?: string } }, sort? }.
// values: the cell (trimmed; '' = blank) must be one of them. contains: case-insensitive text.
// sort: { col, by: 'az' | 'num' | 'fill' | 'text', dir: 'asc' | 'desc', color? } orders the
// rows shown (az: A-Z; num: lowest first; fill/text: that colour first). Blanks go last.
// Only what's shown changes; the rows themselves keep their order. Row 1 (the header) stays on top.
const MAX_FILTER_VALUES = 5000;

function cleanFilter(raw) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object') return undefined;
  const cols = {};
  for (const [k, f] of Object.entries(raw.cols || {})) {
    const col = Number(k);
    if (!okInt(col, 0, 1000) || !f || typeof f !== 'object') continue;
    const out = {};
    if (Array.isArray(f.values)) {
      if (f.values.length > MAX_FILTER_VALUES) return undefined;
      out.values = [...new Set(f.values.map((v) => String(v ?? '').trim().slice(0, 500)))];
    }
    const contains = String(f.contains || '').trim().slice(0, 200);
    if (contains) out.contains = contains;
    if (out.values || out.contains) cols[col] = out;
  }
  const s0 = raw.sort;
  if (s0 && typeof s0 === 'object') {
    const col = Number(s0.col);
    const by = ['az', 'num', 'fill', 'text'].includes(s0.by) ? s0.by : null;
    const color = String(s0.color || '').trim().toLowerCase();
    if (!okInt(col, 0, 1000) || !by) return undefined;
    if ((by === 'fill' || by === 'text') && !/^#[0-9a-f]{3,8}$/.test(color)) return undefined;
    return { cols, sort: { col, by, dir: s0.dir === 'desc' ? 'desc' : 'asc', ...(by === 'fill' || by === 'text' ? { color } : {}) } };
  }
  return { cols };
}

const likeEscape = (t) => t.replace(/[\\%_]/g, (ch) => `\\${ch}`);

// Rows shown by the filter, as positions (row 0 first), or null when nothing is filtered.
async function filterRows(spreadsheetId, sheetId) {
  const { rows } = await pool.query("SELECT config->'filter' AS filter FROM sheet_config WHERE sheet_id = $1", [sheetId]);
  const filter = rows[0] && rows[0].filter;
  const crit = filter ? Object.entries(filter.cols || {}) : [];
  const sort = filter && filter.sort;
  if (!crit.length && !sort) return null;
  const params = [sheetId, spreadsheetId];
  let sql = 'SELECT r.rid FROM sheet_rows r';
  const where = ['r.sheet_id = $1'];
  crit.forEach(([col, f], i) => {
    params.push(Number(col));
    sql += ` LEFT JOIN cells c${i} ON c${i}.spreadsheet_id = $2 AND c${i}.sheet_id = $1 AND c${i}.row_index = r.rid AND c${i}.col_index = $${params.length}`;
    if (Array.isArray(f.values)) {
      params.push(f.values);
      where.push(`btrim(COALESCE(c${i}.value, '')) = ANY($${params.length}::text[])`);
    }
    if (f.contains) {
      params.push(`%${likeEscape(f.contains)}%`);
      where.push(`COALESCE(c${i}.value, '') ILIKE $${params.length}`);
    }
  });
  let orderBy = 'r.ord, r.rid';
  if (sort) {
    params.push(sort.col);
    const sc = params.length;
    if (sort.by === 'az' || sort.by === 'num') {
      sql += ` LEFT JOIN cells cs ON cs.spreadsheet_id = $2 AND cs.sheet_id = $1 AND cs.row_index = r.rid AND cs.col_index = $${sc}`;
      const clean = "regexp_replace(btrim(COALESCE(cs.value, '')), '[,\\s₱$%]', '', 'g')";
      const key = sort.by === 'az'
        ? "NULLIF(lower(btrim(COALESCE(cs.value, ''))), '')"
        : `CASE WHEN ${clean} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN ${clean}::numeric END`;
      orderBy = `(${key}) IS NULL, ${key} ${sort.dir === 'desc' ? 'DESC' : 'ASC'}, r.ord, r.rid`;
    } else {
      sql += ` LEFT JOIN cell_styles st ON st.spreadsheet_id = $2 AND st.sheet_id = $1 AND st.row_index = r.rid AND st.col_index = $${sc}`;
      params.push(sort.color);
      const colStyle = `(SELECT style FROM column_styles WHERE spreadsheet_id = $2 AND sheet_id = $1 AND col_index = $${sc})`;
      const shade = sort.by === 'fill'
        ? `lower(CASE WHEN st.highlighted THEN COALESCE(st.highlight_color, '#d1fae5') ELSE COALESCE(st.background, ${colStyle}->>'background') END)`
        : `lower(COALESCE(st.color, ${colStyle}->>'color'))`;
      orderBy = `(${shade} IS NOT DISTINCT FROM $${params.length}) DESC, r.ord, r.rid`;
    }
  }
  const order = await rowOrder.getOrder(sheetId);
  const { rows: hits } = await pool.query(`${sql} WHERE ${where.join(' AND ')} ORDER BY ${orderBy}`, params);
  // In the query's order (position order, or the sort's); the header row is always first.
  const shown = hits.map((h) => order.pos.get(h.rid)).filter((p) => p > 0);
  return [0, ...shown];
}

router.get('/:id/sheets/:sheetId/filter-rows', canView, sheetParam, async (req, res) => {
  try {
    const rows = await cached(req.params.sheetId, 'filter-rows', () => filterRows(req.params.id, req.params.sheetId));
    res.json({ rows });
  } catch (err) {
    console.error('Filter rows error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The values of one column (below the header) for the filter menu: [{ value, count }].
router.get('/:id/sheets/:sheetId/filter-values', canView, sheetParam, async (req, res) => {
  const col = Number(req.query.col);
  if (!okInt(col, 0, 1000)) return res.status(400).json({ error: 'col is required.' });
  try {
    const { sheetId, id } = req.params;
    const order = await rowOrder.getOrder(sheetId);
    const header = order.rids.length ? order.rids[0] : -1;
    const { rows } = await pool.query(
      `SELECT btrim(COALESCE(c.value, '')) AS value, count(*)::int AS count
       FROM sheet_rows r
       LEFT JOIN cells c ON c.spreadsheet_id = $2 AND c.sheet_id = $1 AND c.row_index = r.rid AND c.col_index = $3
       WHERE r.sheet_id = $1 AND r.rid <> $4
       GROUP BY 1 ORDER BY 1 LIMIT ${MAX_FILTER_VALUES + 1}`,
      [sheetId, id, col, header]
    );
    const { rows: shades } = await pool.query(
      `SELECT DISTINCT lower(CASE WHEN highlighted THEN COALESCE(highlight_color, '#d1fae5') ELSE background END) AS fill, lower(color) AS text
       FROM cell_styles WHERE spreadsheet_id = $2 AND sheet_id = $1 AND col_index = $3 AND row_index <> $4 LIMIT 500`,
      [sheetId, id, col, header]
    );
    const { rows: [colStyle] } = await pool.query(
      'SELECT lower(style->>\'background\') AS fill, lower(style->>\'color\') AS text FROM column_styles WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index = $3',
      [id, sheetId, col]
    );
    if (colStyle) shades.unshift(colStyle); // a whole-column colour
    const uniq = (key) => [...new Set(shades.map((x) => x[key]).filter((c) => c && /^#[0-9a-f]{3,8}$/.test(c)))].slice(0, 40);
    res.json({ values: rows.slice(0, MAX_FILTER_VALUES), truncated: rows.length > MAX_FILTER_VALUES, fills: uniq('fill'), texts: uniq('text') });
  } catch (err) {
    console.error('Filter values error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Body: { filter: null (off) | { cols } }. Anyone who can edit the tab.
router.put('/:id/sheets/:sheetId/filter', canView, requireSheetEdit, sheetParam, async (req, res) => {
  const filter = cleanFilter(req.body ? req.body.filter : undefined);
  if (filter === undefined) return res.status(400).json({ error: 'That filter could not be read.' });
  try {
    await pool.query(
      `INSERT INTO sheet_config (sheet_id, spreadsheet_id, config, updated_by, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, NOW())
       ON CONFLICT (sheet_id) DO UPDATE
         SET config = sheet_config.config || EXCLUDED.config, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [req.params.sheetId, req.params.id, JSON.stringify({ filter }), req.user.id]
    );
    await logActivity(req.params.id, req.user.id, 'filter', filter ? 'Changed the filter' : 'Turned off the filter');
    res.json({ filter });
    broadcastToSheet(req, req.params.sheetId, 'filter-changed', { sheetId: Number(req.params.sheetId) });
  } catch (err) {
    console.error('Save filter error:', err);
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
  await upsertCells(client, req.params.id, req.params.sheetId, list, req.user.id, { skipBlank: false, history: true, source: 'restore' });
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
      `SELECT h.id, h.old_value, h.new_value, h.note, h.source, h.created_at, u.username, u.full_name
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

// How a browser says an edit was made (body.source); anything else is saved as null.
const EDIT_SOURCES = new Set(['typed', 'cleared', 'paste', 'cut', 'fill', 'undo', 'redo', 'dropdown', 'date', 'time', 'softphone']);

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
    const source = EDIT_SOURCES.has(req.body.source) ? req.body.source : null;
    await upsertCells(client, req.params.id, req.params.sheetId, list.map((c, i) => ({ ...c, row: rids[i] })), req.user.id, { skipBlank: false, history: true, source });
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
router.post('/:id/sheets/:sheetId/structure', canView, requireSheetEdit, sheetParam, withTransaction('Structure change', async (req, client) => {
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

router.put('/:id/sheets/:sheetId/styles', canView, requireSheetEdit, sheetParam, async (req, res) => {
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
router.delete('/:id/sheets/:sheetId/styles', canView, requireSheetEdit, sheetParam, async (req, res) => {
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
router.put('/:id/sheets/:sheetId/highlight', canView, requireSheetEdit, sheetParam, async (req, res) => {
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
router.put('/:id/sheets/:sheetId/column-styles', canView, requireSheetEdit, sheetParam, withTransaction('Column format', async (req, client) => {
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
router.delete('/:id/sheets/:sheetId/column-styles', canView, requireSheetEdit, sheetParam, withTransaction('Clear column format', async (req, client) => {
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

// ---- Layout: column widths, and the uploaded file's row heights (stored by row id, sent as positions) ----

router.get('/:id/sheets/:sheetId/layout', canView, sheetParam, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT layout_type, index, size FROM spreadsheet_layouts WHERE spreadsheet_id = $1 AND sheet_id = $2',
      [req.params.id, req.params.sheetId]
    );
    const colWidths = {};
    const rowHeights = {};
    const order = result.rows.some((r) => r.layout_type === 'row_height') ? await rowOrder.getOrder(req.params.sheetId) : null;
    result.rows.forEach((r) => {
      if (r.layout_type === 'col_width') colWidths[r.index] = r.size;
      else if (order.pos.has(r.index)) rowHeights[order.pos.get(r.index)] = r.size;
    });
    res.json({ colWidths, rowHeights });
  } catch (err) {
    console.error('Load layout error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/:id/sheets/:sheetId/layout', canManage, sheetParam, withTransaction('Save layout', async (req, client) => {
  const { colWidths } = req.body;
  await client.query(
    "DELETE FROM spreadsheet_layouts WHERE spreadsheet_id = $1 AND sheet_id = $2 AND layout_type = 'col_width'",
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
