const pool = require('../db/pool');

// "A1"-style reference from 0-based coordinates.
function cellRef(rowIndex, colIndex) {
  let col = colIndex + 1;
  let letters = '';
  while (col > 0) {
    const rem = (col - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    col = Math.floor((col - 1) / 26);
  }
  return `${letters}${rowIndex + 1}`;
}

// Record an entry in the spreadsheet's activity log.
// Pass a transaction client to log inside an open transaction.
async function logActivity(spreadsheetId, userId, action, detail = '', client = pool) {
  try {
    await client.query(
      'INSERT INTO activity_log (spreadsheet_id, user_id, action, detail) VALUES ($1, $2, $3, $4)',
      [spreadsheetId, userId, action, detail]
    );
  } catch (err) {
    console.error('Log activity error:', err);
  }
}

async function sheetBelongsTo(spreadsheetId, sheetId) {
  const result = await pool.query(
    'SELECT id FROM sheets WHERE id = $1 AND spreadsheet_id = $2',
    [sheetId, spreadsheetId]
  );
  return result.rows.length > 0;
}

// Bumps updated_at at most every 10s so 100 people editing one spreadsheet
// don't all queue on the same row lock.
function touchSpreadsheet(spreadsheetId, client = pool) {
  return client.query(
    `UPDATE spreadsheets SET updated_at = NOW()
     WHERE id = $1 AND updated_at < NOW() - INTERVAL '10 seconds'`,
    [spreadsheetId]
  );
}

// Batch upsert of { row, col, value, formula } cells, 16,000 per statement.
// skipBlank: true for imports (don't store empty cells); false for edits,
// where an empty value means the user cleared the cell.
// history: true records each changed value in cell_history (edits, not imports),
// with `source`: how it was made (typed, paste, cut, fill, undo, softphone…).
async function upsertCells(client, spreadsheetId, sheetId, cells, userId, { skipBlank = true, history = false, source = null } = {}) {
  // Postgres rejects an upsert that touches the same key twice, so keep the
  // last value per cell.
  const byKey = new Map();
  for (const cell of cells) {
    const row = Number(cell.row);
    const col = Number(cell.col);
    if (!Number.isInteger(row) || row < 0 || !Number.isInteger(col) || col < 0) continue;
    const value = cell.value === null || cell.value === undefined ? '' : String(cell.value);
    if (skipBlank && !value.trim()) continue;
    const formula = cell.formula === null || cell.formula === undefined ? null : String(cell.formula);
    byKey.set(`${row}:${col}`, [row, col, value, formula]);
  }
  const list = [...byKey.values()];

  // 16,000 cells per statement (4 arrays = 64,000 parameters, under Postgres's
  // 65,535), sent as four column arrays (unnest): far fewer round trips and
  // parameters than one VALUES tuple per cell. A 100k × 10 import is now ~63
  // statements instead of 200.
  const CHUNK = 16000;
  for (let j = 0; j < list.length; j += CHUNK) {
    const part = list.slice(j, j + CHUNK);
    // Edit history: read the values being replaced (same transaction).
    let before = null;
    if (history) {
      const { rows } = await client.query(
        `SELECT c.row_index, c.col_index, c.value
         FROM cells c
         JOIN unnest($3::int[], $4::int[]) AS k(r, c) ON c.row_index = k.r AND c.col_index = k.c
         WHERE c.spreadsheet_id = $1 AND c.sheet_id = $2`,
        [spreadsheetId, sheetId, part.map((c) => c[0]), part.map((c) => c[1])]
      );
      before = new Map(rows.map((r) => [`${r.row_index}:${r.col_index}`, r.value || '']));
    }
    await client.query(
      `INSERT INTO cells (spreadsheet_id, sheet_id, row_index, col_index, value, formula, updated_by, updated_at)
       SELECT $1, $2, x.r, x.c, x.v, x.f, $3, NOW()
       FROM unnest($4::int[], $5::int[], $6::text[], $7::text[]) AS x(r, c, v, f)
       ON CONFLICT (spreadsheet_id, sheet_id, row_index, col_index)
       DO UPDATE SET value = EXCLUDED.value, formula = EXCLUDED.formula,
                     updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [
        spreadsheetId, sheetId, userId,
        part.map((c) => c[0]), part.map((c) => c[1]), part.map((c) => c[2]), part.map((c) => c[3]),
      ]
    );
    if (history) {
      const changed = part.filter(([row, col, value]) => (before.get(`${row}:${col}`) || '') !== value);
      if (changed.length) {
        await client.query(
          `INSERT INTO cell_history (spreadsheet_id, sheet_id, row_index, col_index, old_value, new_value, user_id, source)
           SELECT $1, $2, x.r, x.c, x.o, x.n, $3, $8
           FROM unnest($4::int[], $5::int[], $6::text[], $7::text[]) AS x(r, c, o, n)`,
          [
            spreadsheetId, sheetId, userId,
            changed.map((c) => c[0]), changed.map((c) => c[1]),
            changed.map(([row, col]) => before.get(`${row}:${col}`) || ''), changed.map((c) => c[2]), source,
          ]
        );
      }
    }
  }
  return list.length;
}

// ---- Row / column insert & delete ----------------------------------------

// Tables that store a column position for a sheet (rows use lib/rowOrder.js).
// unique: has a UNIQUE constraint on the position, so shifting has to go
// through negative numbers first to avoid colliding with itself.
// onDelete: what happens to entries in deleted rows ('delete' or a SQL value).
const COL_TABLES = [
  { table: 'cells', col: 'col_index', unique: true, onDelete: 'delete' },
  { table: 'cell_styles', col: 'col_index', unique: true, onDelete: 'delete' },
  { table: 'cell_comments', col: 'col_index', unique: false, onDelete: 'delete' },
  { table: 'cell_history', col: 'col_index', unique: false, onDelete: 'delete' },
  { table: 'spreadsheet_layouts', col: 'index', unique: true, onDelete: 'delete', extra: "layout_type = 'col_width'" },
  { table: 'column_styles', col: 'col_index', unique: true, onDelete: 'delete' },
];

// Insert (count > 0) or delete (count < 0) columns at `index`, shifting
// everything after it. Must run inside a transaction on `client`. (Rows don't
// shift: they use the row order, lib/rowOrder.js.)
async function shiftSheet(client, spreadsheetId, sheetId, axis, index, count) {
  if (axis !== 'col') throw new Error('shiftSheet only shifts columns; rows use lib/rowOrder.js');
  const tables = COL_TABLES;
  // One structural change per sheet at a time.
  await client.query('SELECT pg_advisory_xact_lock($1)', [sheetId]);

  for (const t of tables) {
    const scope = `spreadsheet_id = $1 AND sheet_id = $2${t.extra ? ` AND ${t.extra}` : ''}`;
    const params = [spreadsheetId, sheetId];

    let from = index;
    if (count < 0) {
      const end = index - count; // exclusive
      if (t.onDelete === 'delete') {
        await client.query(`DELETE FROM ${t.table} WHERE ${scope} AND ${t.col} >= $3 AND ${t.col} < $4`, [...params, index, end]);
      } else {
        await client.query(`UPDATE ${t.table} SET ${t.col} = ${t.onDelete} WHERE ${scope} AND ${t.col} >= $3 AND ${t.col} < $4`, [...params, index, end]);
      }
      from = end;
    }

    if (t.unique) {
      // Park shifted entries at -(new)-1, then flip back, so no two rows ever
      // share a position mid-update.
      await client.query(`UPDATE ${t.table} SET ${t.col} = -(${t.col} + $3) - 1 WHERE ${scope} AND ${t.col} >= $4`, [...params, count, from]);
      await client.query(`UPDATE ${t.table} SET ${t.col} = -${t.col} - 1 WHERE ${scope} AND ${t.col} < 0`, params);
    } else {
      await client.query(`UPDATE ${t.table} SET ${t.col} = ${t.col} + $3 WHERE ${scope} AND ${t.col} >= $4`, [...params, count, from]);
    }
  }
}

// ---- Live updates ----------------------------------------------------------

// Sends `event` to everyone viewing the sheet except the request's own
// socket (the browser sends its socket id in X-Socket-Id).
function broadcastToSheet(req, sheetId, event, payload) {
  const { emitToSheet } = require('../socket'); // lazy: socket.js loads after routes
  emitToSheet(sheetId, event, payload, { exceptSocketId: req.get('X-Socket-Id') });
}

function notifyAdmins(req, payload) {
  const io = req.app.get('io');
  if (!io) return;
  io.to('admins').emit('spreadsheet-changed', {
    user: req.user.username,
    timestamp: new Date().toISOString(),
    ...payload,
  });
}

// Cell formatting beyond bold/italic/colors (cell_styles.extra). Only known
// attributes with sane values are kept; null when there is none.
//   ff font, fs size, un underline, cl strikethrough, ht/vt alignment,
//   tb wrap, tr rotation, ct number format { fa, t }, v raw value of a
//   formatted number (so formulas still add it up after a reload).
function cleanExtra(extra) {
  if (!extra || typeof extra !== 'object') return null;
  const out = {};
  const int = (v, min, max) => (Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : undefined);
  if (typeof extra.ff === 'string' || typeof extra.ff === 'number') out.ff = String(extra.ff).slice(0, 60);
  if (int(extra.fs, 6, 96) !== undefined) out.fs = int(extra.fs, 6, 96);
  for (const k of ['un', 'cl']) if (int(extra[k], 0, 1) !== undefined) out[k] = int(extra[k], 0, 1);
  for (const k of ['ht', 'vt', 'tb']) if (int(extra[k], 0, 2) !== undefined) out[k] = int(extra[k], 0, 2);
  if (int(extra.tr, 0, 5) !== undefined) out.tr = int(extra.tr, 0, 5);
  if (extra.ct && typeof extra.ct === 'object' && typeof extra.ct.fa === 'string') {
    out.ct = { fa: extra.ct.fa.slice(0, 60), t: String(extra.ct.t || 'n').slice(0, 8) };
  }
  if (typeof extra.v === 'number' && Number.isFinite(extra.v)) out.v = extra.v;
  // Borders (imported from Excel): { t, r, b, l: [width 1–3, '#RRGGBB', dashed 0/1] }.
  if (extra.bd && typeof extra.bd === 'object') {
    const bd = {};
    for (const k of ['t', 'r', 'b', 'l']) {
      const s = extra.bd[k];
      if (Array.isArray(s) && int(s[0], 1, 3) !== undefined && /^#[0-9a-f]{6}$/i.test(s[1])) bd[k] = [Number(s[0]), s[1], s[2] ? 1 : 0];
    }
    if (Object.keys(bd).length) out.bd = bd;
  }
  return Object.keys(out).length ? out : null;
}

module.exports = {
  cleanExtra,
  cellRef,
  logActivity,
  sheetBelongsTo,
  touchSpreadsheet,
  upsertCells,
  shiftSheet,
  broadcastToSheet,
  notifyAdmins,
};
