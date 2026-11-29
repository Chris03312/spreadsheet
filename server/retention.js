/**
 * Spreadsheet retention: a spreadsheet is kept for RETENTION_DAYS after it was
 * uploaded, then deleted permanently with everything in it (tabs, cells,
 * formatting, comments, call logs, callbacks; all ON DELETE CASCADE), Trash included.
 *
 * Runs once a day at RUN_HOUR (server time), one spreadsheet per statement, so a
 * big delete never lands in working hours or holds one long transaction.
 */

const pool = require('./db/pool');
const rowOrder = require('./lib/rowOrder');

const RETENTION_DAYS = 31;
const RUN_HOUR = 3; // 3 AM
let timer = null;
let lastRunDay = null;

async function purgeExpired() {
  const { rows } = await pool.query(
    `SELECT id, name FROM spreadsheets WHERE created_at < NOW() - make_interval(days => $1) ORDER BY created_at`,
    [RETENTION_DAYS]
  );
  for (const sp of rows) {
    try {
      const { rows: sheets } = await pool.query('SELECT id FROM sheets WHERE spreadsheet_id = $1', [sp.id]);
      await pool.query('DELETE FROM spreadsheets WHERE id = $1', [sp.id]); // cascades to everything in it
      sheets.forEach((s) => rowOrder.invalidateOrder(s.id));
      console.log(`[Retention] Deleted spreadsheet #${sp.id} "${sp.name}" (older than ${RETENTION_DAYS} days)`);
    } catch (err) {
      console.error(`[Retention] Failed to delete spreadsheet #${sp.id}:`, err.message);
    }
  }
  return rows.length;
}

function check() {
  const now = new Date();
  const today = now.toDateString();
  if (now.getHours() !== RUN_HOUR || lastRunDay === today) return;
  lastRunDay = today;
  purgeExpired().catch((err) => console.error('[Retention] error:', err.message));
}

function startRetention() {
  if (timer) return;
  console.log(`[Retention] Spreadsheets older than ${RETENTION_DAYS} days are deleted daily at ${RUN_HOUR}:00`);
  timer = setInterval(check, 10 * 60 * 1000); // every 10 minutes, acts once in the run hour
  check();
}

module.exports = { startRetention, purgeExpired, RETENTION_DAYS };
