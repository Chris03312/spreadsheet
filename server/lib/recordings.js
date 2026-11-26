// Call recordings uploaded by the agents' gateway phones (gateway-app/).
// Files live in RECORDINGS_DIR on this server; call_recordings remembers each
// one until it is linked to its call log (call_logs.recording_url).
//
// The phone uploads after the call ends, and the browser saves the call log
// when the call ends, so either can arrive first: both sides try to link.
// A recording matches the same agent's log for the same number started
// within 10 minutes of it (the closest one wins).
//
// call_logs times are stored as UTC wall-clock TIMESTAMPs (the browser sends
// ISO strings), hence the AT TIME ZONE 'UTC' when comparing.
const fs = require('fs');
const path = require('path');
const pool = require('../db/pool');
const { normalizePhone } = require('./phone');

const RECORDINGS_DIR = path.resolve(process.env.RECORDINGS_DIR || path.join(__dirname, '..', '..', 'recordings'));
const NAME_RE = /^[A-Za-z0-9_-]+\.m4a$/;

const isRecordingName = (name) => NAME_RE.test(String(name || ''));
const digits = (s) => String(s || '').replace(/\D/g, '');
const samePhone = (a, b) => {
  const x = normalizePhone(a) || digits(a);
  const y = normalizePhone(b) || digits(b);
  return !!x && x === y;
};

async function link(logId, recordingId, fileName) {
  const updated = await pool.query(
    'UPDATE call_logs SET recording_url = $1 WHERE id = $2 AND recording_url IS NULL RETURNING id',
    [fileName, logId]
  );
  if (!updated.rows.length) return null;
  await pool.query('UPDATE call_recordings SET call_log_id = $1 WHERE id = $2', [logId, recordingId]);
  return logId;
}

const MAX_BYTES = 200 * 1024 * 1024;

// Streams the request body to `file` (never held in memory). Rejects and
// removes the file if it is empty or over MAX_BYTES.
function saveStream(stream, file) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let failed = false;
    const out = fs.createWriteStream(file);
    const fail = (err) => {
      if (failed) return;
      failed = true;
      stream.unpipe(out);
      stream.resume(); // drain the rest so the connection can answer
      out.destroy();
      fs.unlink(file, () => {});
      reject(err);
    };
    stream.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) fail(Object.assign(new Error('Recording is too large.'), { status: 413 }));
    });
    stream.on('aborted', () => fail(new Error('Upload interrupted.')));
    stream.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      if (failed) return;
      if (size === 0) fail(Object.assign(new Error('Empty recording.'), { status: 400 }));
      else resolve(size);
    });
    stream.pipe(out);
  });
}

// Saves an uploaded recording (streamed from `body`) and links it to its call
// log if that exists yet.
async function storeRecording(userId, body, { phoneNumber, direction, startedAt, durationSec }) {
  await fs.promises.mkdir(RECORDINGS_DIR, { recursive: true });
  const fileName = `${userId}-${Date.now()}-${digits(phoneNumber).slice(0, 15) || 'unknown'}.m4a`;
  await saveStream(body, path.join(RECORDINGS_DIR, fileName));
  const { rows } = await pool.query(
    `INSERT INTO call_recordings (user_id, phone_number, direction, started_at, duration_sec, file_name)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [userId, phoneNumber, direction, startedAt, durationSec, fileName]
  );
  const rec = rows[0];
  const candidates = await pool.query(
    `SELECT id, phone_number FROM call_logs
     WHERE user_id = $1 AND recording_url IS NULL
       AND (started_at AT TIME ZONE 'UTC') BETWEEN $2::timestamptz - INTERVAL '10 minutes' AND $2::timestamptz + INTERVAL '10 minutes'
     ORDER BY ABS(EXTRACT(EPOCH FROM (started_at AT TIME ZONE 'UTC') - $2::timestamptz))
     LIMIT 20`,
    [userId, rec.started_at]
  );
  const log = candidates.rows.find((l) => samePhone(l.phone_number, rec.phone_number));
  return { recording: rec, callLogId: log ? await link(log.id, rec.id, fileName) : null };
}

// After a call log is saved: attach a recording that arrived before it.
async function linkRecordingToLog(logId) {
  const { rows } = await pool.query(
    `SELECT r.id, r.phone_number, r.file_name, cl.phone_number AS log_phone
     FROM call_logs cl
     JOIN call_recordings r ON r.user_id = cl.user_id AND r.call_log_id IS NULL
     WHERE cl.id = $1 AND cl.recording_url IS NULL
       AND r.started_at BETWEEN (cl.started_at AT TIME ZONE 'UTC') - INTERVAL '10 minutes'
                            AND (cl.started_at AT TIME ZONE 'UTC') + INTERVAL '10 minutes'
     ORDER BY ABS(EXTRACT(EPOCH FROM r.started_at - (cl.started_at AT TIME ZONE 'UTC')))
     LIMIT 20`,
    [logId]
  );
  const rec = rows.find((r) => samePhone(r.phone_number, r.log_phone));
  return rec ? link(logId, rec.id, rec.file_name) : null;
}

module.exports = { RECORDINGS_DIR, isRecordingName, storeRecording, linkRecordingToLog };
