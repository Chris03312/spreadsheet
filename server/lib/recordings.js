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
const { getTimezone, officeClock } = require('./timezone');
const { normalizePhone } = require('./phone');
const rowOrder = require('./rowOrder');

const RECORDINGS_DIR = path.resolve(process.env.RECORDINGS_DIR || path.join(__dirname, '..', '..', 'recordings'));
const NAME_RE = /^[A-Za-z0-9_-]+\.m4a$/;

const isRecordingName = (name) => NAME_RE.test(String(name || ''));
const digits = (s) => String(s || '').replace(/\D/g, '');
const samePhone = (a, b) => {
  const x = normalizePhone(a) || digits(a);
  const y = normalizePhone(b) || digits(b);
  return !!x && x === y;
};

// "Christian Catalan" -> "Christian-Catalan": letters, digits and dashes only,
// so the result is a valid recording name (NAME_RE) on every OS.
const namePart = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

// The lead's name from the call's row: first_name + last_name, else a name column.
async function leadName(sheetId, rid) {
  if (!sheetId || !Number.isInteger(rid) || rid < 0) return '';
  const [headerRid] = await rowOrder.ridsForRead(sheetId, [0]);
  if (headerRid === null || headerRid === undefined) return '';
  const { rows } = await pool.query(
    'SELECT row_index, col_index, value FROM cells WHERE sheet_id = $1 AND row_index = ANY($2::int[])',
    [sheetId, [headerRid, rid]]
  );
  const header = new Map();
  const value = new Map();
  rows.forEach((c) => (c.row_index === headerRid ? header : value).set(c.col_index, String(c.value || '').trim()));
  const colOf = (re) => [...header].find(([, h]) => re.test(h.toLowerCase()));
  const get = (re) => { const c = colOf(re); return c ? value.get(c[0]) || '' : ''; };
  const full = [get(/^first[\s_-]*name$/), get(/^last[\s_-]*name$/)].filter(Boolean).join(' ');
  return full || get(/^((full|customer|client|lead|contact|borrower|account)[\s_-]*)?name$/);
}

// Agent_First-Last_Phone_YYYYMMDD-HHMMSS.m4a (the time keeps repeat calls apart).
async function friendlyName(logId, recordingId) {
  const { rows } = await pool.query(
    `SELECT cl.sheet_id, cl.row_index, cl.phone_number, r.started_at,
            COALESCE(NULLIF(u.full_name, ''), u.username) AS agent
     FROM call_logs cl
     JOIN call_recordings r ON r.id = $2
     LEFT JOIN users u ON u.id = cl.user_id
     WHERE cl.id = $1`,
    [logId, recordingId]
  );
  const c = rows[0];
  if (!c) return null;
  const t = officeClock(new Date(c.started_at || Date.now()), await getTimezone());
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}-${p2(t.getUTCHours())}${p2(t.getUTCMinutes())}${p2(t.getUTCSeconds())}`;
  const parts = [namePart(c.agent) || 'agent', namePart(await leadName(c.sheet_id, c.row_index)), digits(c.phone_number).slice(0, 15), stamp];
  const base = parts.filter(Boolean).join('_');
  let name = `${base}.m4a`;
  for (let i = 2; fs.existsSync(path.join(RECORDINGS_DIR, name)); i += 1) name = `${base}-${i}.m4a`;
  return name;
}

// Links a recording to its call log, renaming the file to its readable name.
// If renaming fails the recording keeps its upload name; nothing is lost.
async function link(logId, recordingId, fileName) {
  let name = fileName;
  const nice = await friendlyName(logId, recordingId).catch(() => null);
  if (nice && nice !== fileName) {
    try {
      await fs.promises.rename(path.join(RECORDINGS_DIR, fileName), path.join(RECORDINGS_DIR, nice));
      name = nice;
    } catch (err) {
      console.warn(`[recordings] kept ${fileName}: ${err.message}`);
    }
  }
  const updated = await pool.query(
    'UPDATE call_logs SET recording_url = $1 WHERE id = $2 AND recording_url IS NULL RETURNING id',
    [name, logId]
  );
  if (!updated.rows.length) {
    // Another recording won the race: put this file's name back.
    if (name !== fileName) await fs.promises.rename(path.join(RECORDINGS_DIR, name), path.join(RECORDINGS_DIR, fileName)).catch(() => {});
    return null;
  }
  await pool.query('UPDATE call_recordings SET call_log_id = $1, file_name = $3 WHERE id = $2', [logId, recordingId, name]);
  return logId;
}

// One-off: gives already-linked recordings their readable name.
async function renameLinkedRecordings() {
  const { rows } = await pool.query(
    `SELECT cl.id AS log_id, r.id AS rec_id, cl.recording_url
     FROM call_logs cl JOIN call_recordings r ON r.call_log_id = cl.id AND r.file_name = cl.recording_url`
  );
  let renamed = 0;
  for (const row of rows) {
    const nice = await friendlyName(row.log_id, row.rec_id);
    if (!nice || nice === row.recording_url || !/^\d+-\d+-/.test(row.recording_url)) continue;
    try {
      await fs.promises.rename(path.join(RECORDINGS_DIR, row.recording_url), path.join(RECORDINGS_DIR, nice));
    } catch (err) {
      console.warn(`[recordings] ${row.recording_url}: ${err.message}`);
      continue;
    }
    await pool.query('UPDATE call_logs SET recording_url = $1 WHERE id = $2', [nice, row.log_id]);
    await pool.query('UPDATE call_recordings SET file_name = $1 WHERE id = $2', [nice, row.rec_id]);
    renamed += 1;
  }
  return renamed;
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

module.exports = { RECORDINGS_DIR, isRecordingName, storeRecording, linkRecordingToLog, renameLinkedRecordings, namePart, friendlyName };
