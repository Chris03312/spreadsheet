// Imports an uploaded spreadsheet on its own thread (worker_threads), so
// parsing a 100 MB upload and cleaning a million cells never blocks the main
// server thread that answers everyone's edits. Uses its own database
// connection. Run by lib/importJob.js; posts back { ok, id, report, ... }.
const { parentPort, workerData } = require('worker_threads');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const { Client } = require('pg');
const { prepareImportSheets } = require('../lib/importClean');
const { createWithSheets } = require('../lib/createSpreadsheet');
const { logActivity } = require('../lib/cells');

const fail = (message) => Object.assign(new Error(message), { expose: true });

// Per-row foreign-key checks are ~60% of a big import's insert time. Every row
// here points at the spreadsheet and sheets this same transaction creates and
// at the importing user, so the checks can't fail; skip them for this
// transaction only. Needs superuser or (PG15+) as postgres:
//   GRANT SET ON PARAMETER session_replication_role TO <db user>;
// Without that grant the import still works, just with the checks.
async function skipForeignKeyChecks(client) {
  await client.query('SAVEPOINT fk');
  try {
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query('RELEASE SAVEPOINT fk');
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT fk');
  }
}

async function run() {
  const { buffer, userId, campaignId, phoneFragments } = workerData;
  let body;
  try {
    body = JSON.parse(Buffer.from(buffer).toString('utf8'));
  } catch (err) {
    throw fail('The uploaded file could not be read. Please try again.');
  }
  const name = String((body && body.name) || '').trim().slice(0, 255);
  const description = body && body.description ? String(body.description).slice(0, 1000) : '';
  if (!name) throw fail('Spreadsheet name is required.');
  if (!Array.isArray(body.sheets) || body.sheets.length === 0) throw fail('The file must contain at least one worksheet.');

  // Normalize phone columns, flag duplicates, split tabs over the row limit.
  const { sheets, report } = prepareImportSheets(body.sheets, phoneFragments);
  const sheetCount = body.sheets.length;
  body = null; // let the raw upload be freed while saving

  const client = new Client({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });
  await client.connect();
  try {
    await client.query('BEGIN');
    await skipForeignKeyChecks(client);
    const id = await createWithSheets(
      client,
      { name, description, createdBy: userId, campaignId },
      sheets
    );
    await logActivity(id, userId, 'upload', `Uploaded "${name}"`, client);
    await client.query('COMMIT');
    return { id, report, sheetCount, name };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

run()
  .then((result) => parentPort.postMessage({ ok: true, ...result }))
  .catch((err) => parentPort.postMessage({ ok: false, expose: !!err.expose, message: err.message }));
