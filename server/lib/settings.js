// App-wide settings stored in the `settings` table as JSON, one row per key:
//   asterisk      – ARI connection and GOIP gateways (agents come from the users table)
//   call_columns  – which spreadsheet columns the softphone reads/fills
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

// Asterisk config with every field present (empty when not configured yet).
async function getAsteriskConfig() {
  const saved = (await getSetting('asterisk')) || {};
  const c = saved.connection || {};
  return {
    connection: {
      ariUrl: c.ariUrl || '',
      ariUser: c.ariUser || '',
      ariPassword: c.ariPassword || '',
      ariContext: c.ariContext || 'softphone-app',
    },
    // Agents are the users with an extension; `password` is their SIP secret.
    agents: (await pool.query(
      `SELECT sip_extension AS extension, sip_secret AS password, COALESCE(full_name, username) AS name
       FROM users WHERE sip_extension IS NOT NULL ORDER BY sip_extension`
    )).rows,
    goips: Array.isArray(saved.goips) ? saved.goips : [],
    updatedAt: saved.updatedAt || null,
  };
}

module.exports = { getSetting, setSetting, getAsteriskConfig };
