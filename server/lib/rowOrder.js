// Row order of each sheet (docs/REFACTOR-BIG-SHEETS.md, phase 6).
//
// Every row has a permanent id (rid). `row_index` in cells, cell_styles,
// cell_comments, cell_history, call_logs and scheduled_calls holds that rid.
// Where a row shows on screen (its position, 0 = the header row) is its rank
// by `ord` in sheet_rows. Inserting a row only adds one sheet_rows entry with
// an `ord` between its neighbours, so no cell is ever rewritten: instant at
// any sheet size. The browser always talks in positions; routes convert here.
//
// The order is cached per sheet (one server process, so a Map is enough) and
// reloaded after any row change.
const pool = require('../db/pool');

const GAP = 1024; // spacing between rows when (re)numbering
const MIN_STEP = 1e-6; // below this, renumber the sheet before inserting

const cache = new Map(); // sheetId -> { rids: number[], pos: Map<rid, position> }
const inFlight = new Map();
const versions = new Map();
const key = (sheetId) => String(sheetId);
// Math.max(...list) overflows the stack on 100k+ items.
const maxOf = (list, start) => list.reduce((m, v) => (v > m ? v : m), start);
const versionOf = (sheetId) => versions.get(key(sheetId)) || 0;

/** Drops the cached order (call after a row change commits). */
function invalidateOrder(sheetId) {
  versions.set(key(sheetId), versionOf(sheetId) + 1);
  cache.delete(key(sheetId));
  inFlight.delete(key(sheetId));
}

// Sheets saved before phase 6 (or by an older code path) have no order yet:
// their row numbers become rids, in the same order.
async function backfill(db, sheetId) {
  const { rows: [{ m }] } = await db.query(
    `SELECT GREATEST(
       (SELECT max(row_index) FROM cells WHERE sheet_id = $1),
       (SELECT max(row_index) FROM cell_styles WHERE sheet_id = $1),
       (SELECT max(row_index) FROM cell_comments WHERE sheet_id = $1)) AS m`,
    [sheetId]
  );
  if (m === null) return;
  await db.query(
    `INSERT INTO sheet_rows (sheet_id, rid, ord)
     SELECT $1, g, g * ${GAP} FROM generate_series(0, $2::int) g
     ON CONFLICT DO NOTHING`,
    [sheetId, m]
  );
}

async function readOrder(db, sheetId) {
  let { rows } = await db.query('SELECT rid, ord FROM sheet_rows WHERE sheet_id = $1 ORDER BY ord, rid', [sheetId]);
  if (!rows.length) {
    await backfill(db, sheetId);
    ({ rows } = await db.query('SELECT rid, ord FROM sheet_rows WHERE sheet_id = $1 ORDER BY ord, rid', [sheetId]));
  }
  const rids = rows.map((r) => r.rid);
  return { rids, ords: rows.map((r) => r.ord), pos: new Map(rids.map((r, i) => [r, i])) };
}

/** The sheet's order: { rids (index = position), pos: Map(rid -> position) }. */
async function getOrder(sheetId) {
  const k = key(sheetId);
  if (cache.has(k)) return cache.get(k);
  if (inFlight.has(k)) return inFlight.get(k);
  const version = versionOf(sheetId);
  const p = readOrder(pool, sheetId).then(({ rids, pos }) => {
    const order = { rids, pos };
    if (versionOf(sheetId) === version) cache.set(k, order);
    inFlight.delete(k);
    return order;
  }, (err) => { inFlight.delete(k); throw err; });
  inFlight.set(k, p);
  return p;
}

/** Positions of rids (-1 when a rid is not in the sheet, e.g. a deleted row). */
function positionsOf(order, rids) {
  return rids.map((rid) => (order.pos.has(rid) ? order.pos.get(rid) : -1));
}

// One row change per sheet at a time, inside the caller's transaction; the
// cache is dropped now and again after the commit (flushOrder).
async function lockSheet(client, sheetId) {
  await client.query('SELECT pg_advisory_xact_lock($1)', [Number(sheetId)]);
  invalidateOrder(sheetId);
  (client.rowOrderDirty = client.rowOrderDirty || new Set()).add(key(sheetId));
}

/** Call after COMMIT/ROLLBACK of a transaction that changed rows. */
function flushOrder(client) {
  if (!client.rowOrderDirty) return;
  client.rowOrderDirty.forEach(invalidateOrder);
  client.rowOrderDirty = null;
}

async function addRows(client, sheetId, order, atPos, count) {
  let { ords } = order;
  const n = order.rids.length;
  const nextRid = n ? maxOf(order.rids, -1) + 1 : 0;
  // ords for `count` rows between the neighbours of `atPos`.
  const span = (o) => {
    const lo = atPos > 0 ? o[atPos - 1] : (n ? o[0] - GAP * (count + 1) : 0);
    const hi = atPos < n ? o[atPos] : lo + GAP * (count + 1);
    return { lo, step: (hi - lo) / (count + 1) };
  };
  let { lo, step } = span(ords);
  if (step < MIN_STEP) {
    // The gap ran out (many inserts at one spot): renumber the sheet, then retry.
    await client.query(
      `UPDATE sheet_rows r SET ord = t.rn * ${GAP}
       FROM (SELECT rid, row_number() OVER (ORDER BY ord, rid) - 1 AS rn FROM sheet_rows WHERE sheet_id = $1) t
       WHERE r.sheet_id = $1 AND r.rid = t.rid`,
      [sheetId]
    );
    ords = ords.map((_, i) => i * GAP);
    ({ lo, step } = span(ords));
  }
  const rids = Array.from({ length: count }, (_, i) => nextRid + i);
  await client.query(
    'INSERT INTO sheet_rows (sheet_id, rid, ord) SELECT $1, unnest($2::int[]), unnest($3::float8[])',
    [sheetId, rids, rids.map((_, i) => lo + step * (i + 1))]
  );
  return rids;
}

/**
 * Rids for positions about to be written (cells, styles, comments...). Positions
 * past the last row add rows at the end (typing into the empty rows below).
 * Must run inside a transaction on `client`.
 */
async function ridsForWrite(client, sheetId, positions) {
  let order = await getOrder(sheetId);
  const need = maxOf(positions, -1) + 1;
  if (need > order.rids.length) {
    await lockSheet(client, sheetId);
    order = await readOrder(client, sheetId);
    if (need > order.rids.length) {
      const added = await addRows(client, sheetId, order, order.rids.length, need - order.rids.length);
      order = { rids: [...order.rids, ...added] };
    }
  }
  return positions.map((p) => order.rids[p]);
}

/** ridsForWrite for routes not already in a transaction (opens one only to add rows). */
async function ridsForWriteNow(sheetId, positions) {
  const order = await getOrder(sheetId);
  if (maxOf(positions, -1) < order.rids.length) return positions.map((p) => order.rids[p]);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rids = await ridsForWrite(client, sheetId, positions);
    await client.query('COMMIT');
    return rids;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    flushOrder(client);
    client.release();
  }
}

/**
 * Rows from the database ({ sheet_id, row_index: rid, ... }) with row_index
 * turned into the position on screen (changed in place); a rid no longer in its sheet becomes -1.
 * Negative or null row_index (detached call logs, callbacks without a row) is kept.
 */
async function withPositions(rows, sheetKey = 'sheet_id') {
  const orders = new Map();
  for (const r of rows) {
    const sid = r[sheetKey];
    if (sid !== null && sid !== undefined && !orders.has(sid)) orders.set(sid, await getOrder(sid));
  }
  // In place (no copies): the extract report passes ~1M rows through here.
  for (const r of rows) {
    if (r.row_index === null || r.row_index === undefined || r.row_index < 0) continue;
    const order = orders.get(r[sheetKey]);
    r.row_index = order && order.pos.has(r.row_index) ? order.pos.get(r.row_index) : -1;
  }
  return rows;
}

/** Rids for positions, for reading (null past the last row). */
async function ridsForRead(sheetId, positions) {
  const order = await getOrder(sheetId);
  return positions.map((p) => (p >= 0 && p < order.rids.length ? order.rids[p] : null));
}

/** Inserts `count` empty rows at position `pos`. No cell is moved. */
async function insertRows(client, sheetId, pos, count) {
  await lockSheet(client, sheetId);
  const order = await readOrder(client, sheetId);
  if (pos > order.rids.length) return addRows(client, sheetId, order, order.rids.length, pos + count - order.rids.length);
  return addRows(client, sheetId, order, pos, count);
}

/**
 * Deletes `count` rows at position `pos` with their cells, formatting,
 * comments and edit history; call logs are kept but detached (-1) and
 * callbacks lose their row (NULL), as before. Returns the deleted rids.
 */
async function deleteRows(client, spreadsheetId, sheetId, pos, count) {
  await lockSheet(client, sheetId);
  const order = await readOrder(client, sheetId);
  const rids = order.rids.slice(pos, pos + count);
  if (!rids.length) return [];
  const scope = 'spreadsheet_id = $1 AND sheet_id = $2 AND row_index = ANY($3::int[])';
  const params = [spreadsheetId, sheetId, rids];
  await client.query('DELETE FROM sheet_rows WHERE sheet_id = $1 AND rid = ANY($2::int[])', [sheetId, rids]);
  for (const t of ['cells', 'cell_styles', 'cell_comments', 'cell_history']) {
    await client.query(`DELETE FROM ${t} WHERE ${scope}`, params);
  }
  await client.query("DELETE FROM spreadsheet_layouts WHERE spreadsheet_id = $1 AND sheet_id = $2 AND layout_type = 'row_height' AND index = ANY($3::int[])", params);
  await client.query(`UPDATE call_logs SET row_index = -1 WHERE ${scope}`, params);
  await client.query(`UPDATE scheduled_calls SET row_index = NULL WHERE ${scope}`, params);
  return rids;
}

/** A new sheet's rows 0..lastRow, rid = position (imports, duplicates). */
async function createOrder(client, sheetId, lastRow) {
  if (lastRow === null || lastRow === undefined || lastRow < 0) return;
  await client.query(
    `INSERT INTO sheet_rows (sheet_id, rid, ord)
     SELECT $1, g, g * ${GAP} FROM generate_series(0, $2::int) g ON CONFLICT DO NOTHING`,
    [sheetId, lastRow]
  );
}

module.exports = {
  getOrder, positionsOf, withPositions, ridsForWrite, ridsForWriteNow, ridsForRead, insertRows, deleteRows, createOrder,
  invalidateOrder, flushOrder, GAP,
};
