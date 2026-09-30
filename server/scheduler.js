/**
 * Scheduled callbacks scheduler.
 *
 * Polls `scheduled_calls` for due rows and originates them via ARI, one call
 * per agent extension at a time: while an agent's line is ringing or busy,
 * their remaining due calls wait for a later tick (this is what makes batch
 * dial go through a list in order instead of ringing 20 calls at once).
 */

const pool = require('./db/pool');
const { originateCall, isExtensionBusy } = require('./ari');

let timer = null;

async function tick() {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM scheduled_calls
       WHERE status = 'scheduled' AND call_at <= NOW()
       ORDER BY call_at ASC, id ASC
       LIMIT 200`
    );
    const dialedThisTick = new Set();
    for (const row of rows) {
      const ext = row.sip_extension;
      if (!ext) {
        await pool.query("UPDATE scheduled_calls SET status = 'failed' WHERE id = $1", [row.id]);
        continue;
      }
      if (dialedThisTick.has(ext) || isExtensionBusy(ext)) continue;

      // Claim the row so a concurrent tick can't dial it twice.
      const claimed = await pool.query(
        `UPDATE scheduled_calls SET status = 'in_progress'
         WHERE id = $1 AND status = 'scheduled' RETURNING *`,
        [row.id]
      );
      if (claimed.rows.length === 0) continue;
      dialedThisTick.add(ext);

      const s = claimed.rows[0];
      try {
        await originateCall(s.phone_number, {
          spreadsheetId: s.spreadsheet_id,
          sheetId: s.sheet_id,
          rowIndex: s.row_index,
          userId: s.user_id,
          sipExtension: ext,
        });
        // "completed" = the call was placed; its outcome lands in call_logs.
        await pool.query("UPDATE scheduled_calls SET status = 'completed' WHERE id = $1", [s.id]);
        console.log(`[Scheduler] Originated scheduled call #${s.id} to ${s.phone_number}`);
      } catch (err) {
        console.error(`[Scheduler] Failed to originate scheduled call #${s.id}:`, err.message);
        await pool.query("UPDATE scheduled_calls SET status = 'failed' WHERE id = $1", [s.id]);
      }
    }
  } catch (err) {
    console.error('[Scheduler] poll error:', err.message);
  }
}

function startScheduler(intervalMs = 5000) {
  if (timer) return;
  console.log(`[Scheduler] Started (interval ${intervalMs / 1000}s)`);
  // Calls left "in_progress" by a crash mid-dial would otherwise hang forever.
  pool.query("UPDATE scheduled_calls SET status = 'failed' WHERE status = 'in_progress'")
    .catch((err) => console.error('[Scheduler] cleanup error:', err.message));
  timer = setInterval(tick, intervalMs);
  tick();
}

function stopScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { startScheduler, stopScheduler, tick };
