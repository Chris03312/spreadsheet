// Removes everything seed.js added.
// Run from the project folder: node server/test/load/cleanup.js
const root = require('path').resolve(__dirname, '../../..');
require(root + '/node_modules/dotenv').config({ path: root + '/.env' });
const pool = require(root + '/server/db/pool');
(async () => {
  const ids = "(SELECT id FROM users WHERE username LIKE 'zz\_load\_agent%')";
  const r1 = await pool.query(`DELETE FROM sms_logs WHERE user_id IN ${ids}`);
  const r2 = await pool.query(`DELETE FROM call_logs WHERE user_id IN ${ids}`);
  await pool.query("DELETE FROM spreadsheets WHERE name = 'zz_load spreadsheet'");
  const r3 = await pool.query("DELETE FROM users WHERE username LIKE 'zz\_load\_agent%'");
  await pool.query("DELETE FROM campaigns WHERE name = 'zz_load campaign'");
  console.log({ sms_logs: r1.rowCount, call_logs: r2.rowCount, users: r3.rowCount });
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
