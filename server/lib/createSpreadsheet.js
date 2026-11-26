// Creating a spreadsheet with its tabs and cells. Shared by the routes and the
// background import worker (workers/importWorker.js).
const { upsertCells } = require('./cells');
const { createOrder } = require('./rowOrder');

// Creates a spreadsheet with its sheets (tabs) and cells inside `client`'s transaction.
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
    const cells = Array.isArray(sheets[i].cells) ? sheets[i].cells : [];
    await upsertCells(client, spreadsheetId, s.rows[0].id, cells, createdBy);
    // Row order (lib/rowOrder.js): row ids 0..last row, in the file's order.
    await createOrder(client, s.rows[0].id, cells.reduce((m, c) => (Number(c.row) > m ? Number(c.row) : m), -1));
  }
  return spreadsheetId;
}

module.exports = { createWithSheets };
