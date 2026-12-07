// App-wide settings stored in the `settings` table as JSON, one row per key:
//   call_columns  – which spreadsheet columns the softphone reads/fills
//   timezone      – the office timezone (lib/timezone.js)
const pool = require('../db/pool');

async function getSetting(key, fallback = null) {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', [key]);
  return rows.length ? rows[0].value : fallback;
}

async function setSetting(key, value) {
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
  return value;
}

module.exports = { getSetting, setSetting };
