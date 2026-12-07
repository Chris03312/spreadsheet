/**
 * Spreadsheet retention: a spreadsheet is kept for RETENTION_DAYS after it was
 * uploaded, then deleted permanently with everything in it (tabs, cells,
 * formatting, comments, call logs, callbacks; all ON DELETE CASCADE), Trash included.
 *
 * Campaigns with auto_cleanup off (Admin → Campaigns) are skipped: their
 * spreadsheets and their calls' recordings are kept.
 *
 * Call recordings are kept RECORDING_DAYS, then the file is deleted and its
 * call log keeps no link (the call history entry itself stays).
 *
 * Runs once a night, starting at 12 AM (office time: lib/timezone.js), and only between 12 AM and
 * 7 AM: one spreadsheet per statement, and whatever is left at 7 AM waits for
 * the next night, so a big delete never lands in working hours.
 */

const fs = require('fs');
const path = require('path');
const pool = require('./db/pool');
const rowOrder = require('./lib/rowOrder');
const { getTimezone, officeClock } = require('./lib/timezone');
const { RECORDINGS_DIR, isRecordingName } = require('./lib/recordings');

const RETENTION_DAYS = 31;
const RECORDING_DAYS = 7; // call recordings: deleted one week after upload
const WINDOW_END = 7; // cleanup runs from 12 AM until 7 AM
const officeNow = async () => officeClock(new Date(), await getTimezone());
const inWindow = async () => (await officeNow()).getUTCHours() < WINDOW_END;
let timer = null;
let lastRunDay = null;

async function purgeExpired() {
  const { rows } = await pool.query(
    `SELECT s.id, s.name FROM spreadsheets s LEFT JOIN campaigns c ON c.id = s.campaign_id
     WHERE s.created_at < NOW() - make_interval(days => $1) AND c.auto_cleanup IS DISTINCT FROM false -- campaign kept: skip
     ORDER BY s.created_at`,
    [RETENTION_DAYS]
  );
  for (const sp of rows) {
    if (!(await inWindow())) break; // 7 AM: the rest waits for tonight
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

// Deletes recording files uploaded more than RECORDING_DAYS ago (file time =
// upload time; renaming keeps it). Database first, then the file: a file that
// fails to delete is retried the next day, and no call log points to a gone file.
async function purgeRecordings() {
  const cutoff = Date.now() - RECORDING_DAYS * 24 * 60 * 60 * 1000;
  let old = [];
  for (const name of await fs.promises.readdir(RECORDINGS_DIR).catch(() => [])) {
    if (!isRecordingName(name)) continue;
    const stat = await fs.promises.stat(path.join(RECORDINGS_DIR, name)).catch(() => null);
    if (stat && stat.mtimeMs < cutoff) old.push(name);
  }
  // Keep the recordings of calls in campaigns whose cleanup is off.
  const { rows: kept } = await pool.query(
    `SELECT cl.recording_url FROM call_logs cl
     JOIN spreadsheets s ON s.id = cl.spreadsheet_id JOIN campaigns c ON c.id = s.campaign_id
     WHERE NOT c.auto_cleanup AND cl.recording_url = ANY($1)`,
    [old]
  );
  const keep = new Set(kept.map((r) => r.recording_url));
  old = old.filter((name) => !keep.has(name));
  if (!old.length) return 0;
  await pool.query('UPDATE call_logs SET recording_url = NULL WHERE recording_url = ANY($1)', [old]);
  await pool.query('DELETE FROM call_recordings WHERE file_name = ANY($1)', [old]);
  let deleted = 0;
  for (const name of old) {
    try { await fs.promises.unlink(path.join(RECORDINGS_DIR, name)); deleted += 1; } catch (err) {
      console.error(`[Retention] Failed to delete recording ${name}:`, err.message);
    }
  }
  console.log(`[Retention] Deleted ${deleted} recording(s) older than ${RECORDING_DAYS} days`);
  return deleted;
}

async function check() {
  const now = await officeNow();
  const today = now.toISOString().slice(0, 10);
  if (now.getUTCHours() >= WINDOW_END || lastRunDay === today) return;
  lastRunDay = today;
  purgeExpired().catch((err) => console.error('[Retention] error:', err.message))
    .then(purgeRecordings).catch((err) => console.error('[Retention] recordings error:', err.message));
}

function startRetention() {
  if (timer) return;
  console.log(`[Retention] Spreadsheets older than ${RETENTION_DAYS} days are deleted nightly (12 AM-${WINDOW_END} AM), recordings after ${RECORDING_DAYS} days`);
  const run = () => check().catch((err) => console.error('[Retention] error:', err.message));
  timer = setInterval(run, 10 * 60 * 1000); // every 10 minutes, acts once a night (12 AM-7 AM)
  run();
}

module.exports = { startRetention, purgeExpired, purgeRecordings, RETENTION_DAYS, RECORDING_DAYS };
