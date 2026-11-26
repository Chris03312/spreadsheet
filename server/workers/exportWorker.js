// Writes one tab to an .xlsx file on its own thread (worker_threads), so a
// 100k-row export never blocks the main server thread (edits, softphone).
// Reads the tab PAGE rows at a time and streams rows into the file, so memory
// stays flat whatever the size. Run by lib/exportJob.js; posts { ok, rows }.
const { parentPort, workerData } = require('worker_threads');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const { Client } = require('pg');
const ExcelJS = require('exceljs');

const PAGE = 10000;
// "1234.5", "-3" become numbers; "0917…" phone numbers and long ids stay text (same rule as the grid).
const PLAIN_NUMBER = /^-?(?:0|[1-9][0-9]{0,14})(?:[.][0-9]+)?$/;

async function run() {
  const { spreadsheetId, sheetId, sheetName, file } = workerData;
  const client = new Client({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });
  await client.connect();
  try {
    // Rows in screen order (lib/rowOrder.js): row_index in cells is the row id.
    let { rows: order } = await client.query('SELECT rid FROM sheet_rows WHERE sheet_id = $1 ORDER BY ord, rid', [sheetId]);
    if (!order.length) { // a sheet saved before row ids: row numbers are the ids
      const { rows: [{ last }] } = await client.query('SELECT MAX(row_index) AS last FROM cells WHERE spreadsheet_id = $1 AND sheet_id = $2', [spreadsheetId, sheetId]);
      order = last === null ? [] : Array.from({ length: last + 1 }, (_, i) => ({ rid: i }));
    }
    const rids = order.map((r) => r.rid);
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file, useStyles: false, useSharedStrings: false });
    // Excel sheet names: max 31 chars, no []:*?/\
    const ws = workbook.addWorksheet(String(sheetName || 'Sheet1').replace(/[[\]:*?/\\]/g, '_').slice(0, 31) || 'Sheet1');
    let written = 0;
    let pendingEmpty = 0; // empty rows are written only when a filled row follows (no blank tail)
    for (let from = 0; from < rids.length; from += PAGE) {
      const pageRids = rids.slice(from, from + PAGE);
      // eslint-disable-next-line no-await-in-loop
      const { rows } = await client.query(
        `SELECT row_index, col_index, value FROM cells
         WHERE spreadsheet_id = $1 AND sheet_id = $2 AND row_index = ANY($3::int[])`,
        [spreadsheetId, sheetId, pageRids]
      );
      const byRid = new Map();
      rows.forEach((c) => {
        const v = c.value ?? '';
        if (!byRid.has(c.row_index)) byRid.set(c.row_index, []);
        byRid.get(c.row_index)[c.col_index] = PLAIN_NUMBER.test(v) ? Number(v) : v;
      });
      for (const rid of pageRids) {
        const values = byRid.get(rid);
        if (!values) { pendingEmpty += 1; continue; }
        for (; pendingEmpty > 0; pendingEmpty -= 1) { ws.addRow([]).commit(); written += 1; } // empty rows keep their place
        ws.addRow(values).commit();
        written += 1;
      }
    }
    ws.commit();
    await workbook.commit();
    return { rows: written };
  } finally {
    await client.end().catch(() => {});
  }
}

run()
  .then((result) => parentPort.postMessage({ ok: true, ...result }))
  .catch((err) => parentPort.postMessage({ ok: false, message: err.message }));
