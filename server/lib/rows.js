// Row-level visibility: in a sheet with an "Agent" column, an agent sees and
// edits only the rows whose Agent cell equals their full name (case-insensitive).
const pool = require('../db/pool');
const { getSetting } = require('./settings');

// Column index of the sheet's Agent column (row-0 header exactly matching one
// of the configured names), or null when the sheet has none.
async function agentColumn(spreadsheetId, sheetId) {
  const names = ((await getSetting('call_columns', {})).agent || []).map((n) => String(n).trim().toLowerCase());
  if (names.length === 0) return null;
  const { rows } = await pool.query(
    `SELECT col_index FROM cells
     WHERE spreadsheet_id = $1 AND sheet_id = $2 AND row_index = 0
       AND lower(trim(value)) = ANY($3::text[])
     ORDER BY col_index LIMIT 1`,
    [spreadsheetId, sheetId, names]
  );
  return rows.length ? rows[0].col_index : null;
}

// Rows `user` may see: null = every row (admins, owners, sheets without an Agent
// column); otherwise { rows: Set of row indexes incl. header row 0, agentCol }.
async function visibleRows(user, access, spreadsheetId, sheetId) {
  if (access !== 'agent') return null;
  const agentCol = await agentColumn(spreadsheetId, sheetId);
  if (agentCol === null) return null;
  const name = String(user.full_name || '').trim();
  const set = new Set([0]);
  if (name) {
    const { rows } = await pool.query(
      `SELECT row_index FROM cells
       WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index = $3
         AND lower(trim(value)) = lower($4)`,
      [spreadsheetId, sheetId, agentCol, name]
    );
    rows.forEach((r) => set.add(r.row_index));
  }
  return { rows: set, agentCol };
}

// Keeps items whose row is visible. `rowOf` reads the row index from an item.
function onlyVisible(list, visible, rowOf = (x) => x.row_index) {
  return visible ? list.filter((x) => visible.rows.has(Number(rowOf(x)))) : list;
}

module.exports = { agentColumn, visibleRows, onlyVisible };
