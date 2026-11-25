// Lightweight operational monitor: checks the database every few minutes and
// posts to ALERT_WEBHOOK_URL (Slack-compatible { text }) when it changes state.
// No webhook configured means failures are only logged.
const pool = require('./db/pool');

const INTERVAL_MS = 5 * 60 * 1000;
let timer = null;
let healthy = true;

async function notify(text) {
  console.warn('[Monitor]', text);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    console.error('[Monitor] Could not send alert:', err.message);
  }
}

async function check() {
  try {
    await pool.query('SELECT 1');
    if (!healthy) {
      healthy = true;
      await notify('✅ Spreadsheet server: database connection is healthy again.');
    }
  } catch (err) {
    if (healthy) {
      healthy = false;
      await notify(`🚨 Spreadsheet server: database check failed — ${err.message}`);
    }
  }
}

function startMonitor() {
  if (timer) return;
  timer = setInterval(check, INTERVAL_MS);
  timer.unref();
  setTimeout(check, 30 * 1000).unref();
}

module.exports = { startMonitor, check };
