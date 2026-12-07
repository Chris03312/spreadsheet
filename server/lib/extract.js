// Extract to Excel: shared by the report routes (listing tabs) and the extract
// worker (workers/extractWorker.js), which builds the rows off the main thread.
const pool = require('../db/pool');
const rowOrder = require('./rowOrder');
const { dayStart } = require('./timezone');

// Rows from the ticked tabs of a campaign's spreadsheets (optionally only those
// uploaded in a date range), keeping only rows with a value in the `require`
// column, as the chosen columns. Columns are matched by header text, ignoring case and spacing.
const headerKey = (v) => String(v ?? '').replace(/[\s ]+/g, ' ').trim().toLowerCase();

// The matching tabs with only their header row (the first row on screen), so
// listing them never loads whole spreadsheets:
// [{ spreadsheetId, sheetId, spreadsheet, tab, header: Map(col -> text) }].
// sheetIds: only these tabs (null = all). upFrom/upTo: 'YYYY-MM-DD' upload days (null = any).
async function matchingTabs({ campaignId, sheetIds, upFrom, upTo }) {
  const { rows } = await pool.query(
    `SELECT sp.id AS spreadsheet_id, sp.name AS spreadsheet, sh.id AS sheet_id, sh.name AS tab, c.col_index, c.value
     FROM spreadsheets sp
     JOIN sheets sh ON sh.spreadsheet_id = sp.id
     CROSS JOIN LATERAL (SELECT COALESCE(
       (SELECT r.rid FROM sheet_rows r WHERE r.sheet_id = sh.id ORDER BY r.ord, r.rid LIMIT 1), 0) AS rid) h
     JOIN cells c ON c.spreadsheet_id = sp.id AND c.sheet_id = sh.id AND c.row_index = h.rid
     WHERE sp.campaign_id = $1 AND sp.deleted_at IS NULL
       AND ($2::int[] IS NULL OR sh.id = ANY($2::int[]))
       AND ($3::date IS NULL OR sp.created_at >= ${dayStart('$3::date')})
       AND ($4::date IS NULL OR sp.created_at < ${dayStart('$4::date + 1')})
     ORDER BY sp.name, sp.id, sh.position, sh.id, c.col_index`,
    [campaignId, sheetIds, upFrom, upTo]
  );
  const tabs = new Map();
  for (const r of rows) {
    const text = String(r.value || '').trim();
    if (!text) continue;
    if (!tabs.has(r.sheet_id)) tabs.set(r.sheet_id, { spreadsheetId: r.spreadsheet_id, sheetId: r.sheet_id, spreadsheet: r.spreadsheet, tab: r.tab, header: new Map() });
    tabs.get(r.sheet_id).header.set(r.col_index, text);
  }
  return [...tabs.values()];
}

// One tab's rows below the header, reading only columns `cols`, in screen order:
// [{ cells: Map(col -> value), at: Map(col -> updated_at) }].
async function tabRows(t, cols) {
  const { rows } = await pool.query(
    `SELECT row_index, col_index, value, updated_at FROM cells
     WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index = ANY($3::int[])`,
    [t.spreadsheetId, t.sheetId, cols]
  );
  const order = await rowOrder.getOrder(t.sheetId);
  const byPos = new Map();
  for (const r of rows) {
    const pos = order.pos.get(r.row_index);
    if (!(pos > 0)) continue; // header row, or a deleted row
    if (!byPos.has(pos)) byPos.set(pos, { cells: new Map(), at: new Map() });
    byPos.get(pos).cells.set(r.col_index, r.value || '');
    byPos.get(pos).at.set(r.col_index, r.updated_at);
  }
  return [...byPos.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
}

// Rows of the ticked tabs for one extract: { columns, rows }, only the chosen
// columns in that order, only rows with a value in `require`; with from/until
// (ms), only rows whose `require` cell was last saved in that range.
async function buildExtract({ params, require: req, columns, from, until }) {
  const required = headerKey(req);
  const tabs = await matchingTabs(params);
  const out = [];
  for (const t of tabs) {
    const colOf = new Map();
    t.header.forEach((text, col) => { if (!colOf.has(headerKey(text))) colOf.set(headerKey(text), col); });
    const requiredCol = colOf.get(required);
    if (requiredCol === undefined) continue; // this tab has no such column
    const picked = columns.map((c) => colOf.get(headerKey(c)));
    // One tab at a time, only the columns needed, so big campaigns fit in memory.
    const needed = [...new Set([requiredCol, ...picked.filter((c) => c !== undefined)])];
    for (const { cells, at } of await tabRows(t, needed)) {
      if (!String(cells.get(requiredCol) || '').trim()) continue;
      const when = at.get(requiredCol);
      if ((from && !(when >= from)) || (until && !(when < until))) continue;
      out.push(picked.map((col) => (col === undefined ? '' : cells.get(col) || '')));
    }
  }
  return { columns, rows: out };
}

module.exports = { headerKey, matchingTabs, buildExtract };
