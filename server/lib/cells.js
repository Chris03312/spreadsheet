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

// Batch upsert of { row, col, value } cells, 500 per statement.
// skipBlank: true for imports (don't store empty cells); false for edits,
// where an empty value means the user cleared the cell.
async function upsertCells(client, spreadsheetId, sheetId, cells, userId, { skipBlank = true } = {}) {
  // Postgres rejects an upsert that touches the same key twice, so keep the
  // last value per cell.
  const byKey = new Map();
  for (const cell of cells) {
    const row = Number(cell.row);
    const col = Number(cell.col);
    if (!Number.isInteger(row) || row < 0 || !Number.isInteger(col) || col < 0) continue;
    const value = cell.value === null || cell.value === undefined ? '' : String(cell.value);
    if (skipBlank && !value.trim()) continue;
    byKey.set(`${row}:${col}`, [row, col, value]);
  }
  const list = [...byKey.values()];

  const CHUNK = 500;
  for (let j = 0; j < list.length; j += CHUNK) {
    const values = [];
    const params = [];
    for (const [row, col, value] of list.slice(j, j + CHUNK)) {
      const b = params.length;
      params.push(spreadsheetId, sheetId, row, col, value, userId);
      values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, NOW())`);
    }
    await client.query(
      `INSERT INTO cells (spreadsheet_id, sheet_id, row_index, col_index, value, updated_by, updated_at)
       VALUES ${values.join(', ')}
       ON CONFLICT (spreadsheet_id, sheet_id, row_index, col_index)
       DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      params
    );
  }
  return list.length;
}

// ---- Row / column insert & delete ----------------------------------------

// Tables that store a row or column position for a sheet.
// unique: has a UNIQUE constraint on the position, so shifting has to go
// through negative numbers first to avoid colliding with itself.
// onDelete: what happens to entries in deleted rows ('delete' or a SQL value).
const ROW_TABLES = [
  { table: 'cells', col: 'row_index', unique: true, onDelete: 'delete' },
  { table: 'cell_styles', col: 'row_index', unique: true, onDelete: 'delete' },
  { table: 'cell_comments', col: 'row_index', unique: false, onDelete: 'delete' },
  { table: 'spreadsheet_layouts', col: 'index', unique: true, onDelete: 'delete', extra: "layout_type = 'row_height'" },
  // Call history is kept but detached from the deleted row.
  { table: 'call_logs', col: 'row_index', unique: false, onDelete: '-1' },
  { table: 'scheduled_calls', col: 'row_index', unique: false, onDelete: 'NULL' },
];
const COL_TABLES = [
  { table: 'cells', col: 'col_index', unique: true, onDelete: 'delete' },
  { table: 'cell_styles', col: 'col_index', unique: true, onDelete: 'delete' },
  { table: 'cell_comments', col: 'col_index', unique: false, onDelete: 'delete' },
  { table: 'spreadsheet_layouts', col: 'index', unique: true, onDelete: 'delete', extra: "layout_type = 'col_width'" },
];

// Insert (count > 0) or delete (count < 0) rows/columns at `index`, shifting
// everything after it. Must run inside a transaction on `client`.
async function shiftSheet(client, spreadsheetId, sheetId, axis, index, count) {
  const tables = axis === 'row' ? ROW_TABLES : COL_TABLES;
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
// socket (the browser sends its socket id in X-Socket-Id). `filter` trims the
// payload to each viewer's visible rows — use one of rowFilters below.
function broadcastToSheet(req, sheetId, event, payload, filter) {
  const { emitToSheet } = require('../socket'); // lazy: socket.js loads after routes
  emitToSheet(sheetId, event, payload, { exceptSocketId: req.get('X-Socket-Id'), filter });
}

// Filters for broadcastToSheet: keep only items in rows the viewer can see.
const keepRows = (key, rowOf) => (payload, visible) => {
  if (!visible) return payload;
  const kept = payload[key].filter((x) => visible.rows.has(Number(rowOf(x))));
  return kept.length ? { ...payload, [key]: kept } : null;
};
const rowFilters = {
  cells: keepRows('cells', (c) => c.row),
  styles: keepRows('styles', (s) => s.row_index),
  comment: (payload, visible) => (!visible || visible.rows.has(payload.comment.row_index) ? payload : null),
};

function notifyAdmins(req, payload) {
  const io = req.app.get('io');
  if (!io) return;
  io.to('admins').emit('spreadsheet-changed', {
    user: req.user.username,
    timestamp: new Date().toISOString(),
    ...payload,
  });
}

module.exports = {
  cellRef,
  logActivity,
  sheetBelongsTo,
  touchSpreadsheet,
  upsertCells,
  shiftSheet,
  broadcastToSheet,
  rowFilters,
  notifyAdmins,
};
