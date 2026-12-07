// Creating a spreadsheet with its tabs and cells. Shared by the routes and the
// background import worker (workers/importWorker.js).
const { upsertCells, cleanExtra } = require('./cells');
const { createOrder } = require('./rowOrder');

const HEX = /^#[0-9a-f]{6}$/i;
const validIndex = (v) => Number.isInteger(Number(v)) && Number(v) >= 0;

// Imported formatting ([{ row, col, bold, italic, color, background, extra }]),
// checked like the formatting route does, in batches under Postgres's parameter limit.
async function insertStyles(client, spreadsheetId, sheetId, styles) {
  const byKey = new Map();
  for (const s of styles || []) {
    if (!s || !validIndex(s.row) || !validIndex(s.col)) continue;
    const extra = cleanExtra(s.extra);
    const color = HEX.test(s.color) ? s.color : null;
    const background = HEX.test(s.background) ? s.background : null;
    if (!s.bold && !s.italic && !color && !background && !extra) continue;
    byKey.set(`${s.row}:${s.col}`, [Number(s.row), Number(s.col), !!s.bold, !!s.italic, color, background, extra ? JSON.stringify(extra) : null]);
  }
  const list = [...byKey.values()];
  const CHUNK = 8000;
  for (let j = 0; j < list.length; j += CHUNK) {
    const part = list.slice(j, j + CHUNK);
    await client.query(
      `INSERT INTO cell_styles (spreadsheet_id, sheet_id, row_index, col_index, bold, italic, color, background, extra, updated_at)
       SELECT $1, $2, r, c, b, i, fg, bg, x::jsonb, NOW()
       FROM unnest($3::int[], $4::int[], $5::bool[], $6::bool[], $7::text[], $8::text[], $9::text[]) AS t(r, c, b, i, fg, bg, x)`,
      [spreadsheetId, sheetId, ...[0, 1, 2, 3, 4, 5, 6].map((k) => part.map((p) => p[k]))]
    );
  }
  return list.reduce((m, p) => (p[0] > m ? p[0] : m), -1);
}

// Imported column widths ({ col: px }) or row heights ({ row: px }; the row id, which equals
// the row number at import), at most 10,000 of each.
async function insertSizes(client, spreadsheetId, sheetId, type, sizes, min) {
  const entries = Object.entries(sizes || {})
    .map(([i, px]) => [Number(i), Number(px)])
    .filter(([i, px]) => Number.isInteger(i) && i >= 0 && i < 1000000 && Number.isInteger(px) && px >= min && px <= 2000)
    .slice(0, 10000);
  if (!entries.length) return;
  await client.query(
    `INSERT INTO spreadsheet_layouts (spreadsheet_id, sheet_id, layout_type, index, size, updated_at)
     SELECT $1, $2, $5, i, px, NOW() FROM unnest($3::int[], $4::int[]) AS t(i, px)`,
    [spreadsheetId, sheetId, entries.map((e) => e[0]), entries.map((e) => e[1]), type]
  );
}

// Imported merged cells ([{ r, c, rs, cs }]; r is the row id, which equals the
// row number at import). Read back as positions by GET .../config.
const MAX_MERGES = 20000;
async function insertMerges(client, spreadsheetId, sheetId, merges) {
  const list = (Array.isArray(merges) ? merges : [])
    .filter((m) => m && validIndex(m.r) && validIndex(m.c) && Number.isInteger(m.rs) && Number.isInteger(m.cs)
      && m.rs >= 1 && m.cs >= 1 && m.rs <= 100000 && m.cs <= 1000 && (m.rs > 1 || m.cs > 1))
    .slice(0, MAX_MERGES)
    .map((m) => ({ r: Number(m.r), c: Number(m.c), rs: m.rs, cs: m.cs }));
  if (!list.length) return;
  await client.query(
    'INSERT INTO sheet_config (sheet_id, spreadsheet_id, config) VALUES ($1, $2, $3::jsonb)',
    [sheetId, spreadsheetId, JSON.stringify({ merges: list })]
  );
}

// Creates a spreadsheet with its sheets (tabs), cells and formatting inside `client`'s transaction.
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
    const sheetId = s.rows[0].id;
    const cells = Array.isArray(sheets[i].cells) ? sheets[i].cells : [];
    await upsertCells(client, spreadsheetId, sheetId, cells, createdBy);
    const lastStyledRow = await insertStyles(client, spreadsheetId, sheetId, Array.isArray(sheets[i].styles) ? sheets[i].styles : []);
    await insertSizes(client, spreadsheetId, sheetId, 'col_width', sheets[i].colWidths, 20);
    await insertSizes(client, spreadsheetId, sheetId, 'row_height', sheets[i].rowHeights, 14);
    await insertMerges(client, spreadsheetId, sheetId, sheets[i].merges);
    // Row order (lib/rowOrder.js): row ids 0..last row (with a value or formatting), in the file's order.
    const lastRow = cells.reduce((m, c) => (Number(c.row) > m ? Number(c.row) : m), -1);
    await createOrder(client, sheetId, Math.max(lastRow, lastStyledRow));
  }
  return spreadsheetId;
}

module.exports = { createWithSheets };
