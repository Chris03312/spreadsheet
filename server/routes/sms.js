// SMS through the agent's Call Gateway phone (its SMS page: own port and login)
// and per-campaign SMS templates. Mounted at /api/sms behind `authenticate`.
//
// An agent can have several SMS phones; each softphone tab picks one and sends its id in the
// X-Sms-Device header (none = the first). Phone routes below use that phone.
//   GET /devices                    the agent's phones
//   GET/PUT /me, POST /me/check     the picked phone's setup (softphone ⚙ → SMS setup), incl. optional SIM 1 / SIM 2 numbers;
//                                   PUT /me {new: true} adds a phone, a blank url removes the picked one
//   GET /today                      the agent's totals today, all phones (no phone call)
//   GET /templates                  templates of the campaigns in the user's scope
//   POST/PUT/DELETE /templates[/id] admins, any campaign
//   GET /status                     the phone's SIMs, blast progress and the gate (as /gate)
//   POST /blast {numbers, message, delaySec, spreadsheetId, sheetId}  one message to many numbers (DNC numbers skipped; 10 per user per hour)
//   GET /blast, DELETE /blast       progress, stop
//   GET /gate                       may the sending SIM send now? (its series, today's request)
//   POST /requests {reason}         ask to send from an unknown-series SIM today
//   GET /requests, POST /requests/:id/decide {approve}   admins: today's requests
//   POST /requests/:id/revoke, /requests/:id/reactivate  admins: take back an approval, give it (back)
//   GET/PUT /series {good, bad}     admins: the 4-digit SIM series lists
const express = require('express');
const pool = require('../db/pool');
const { TODAY, dayStart } = require('../lib/timezone');
const { getSwitches, smsOn } = require('../lib/switches');
const { requireRole } = require('../middleware/auth');
const { cleanPhoneUrl, phoneFetch } = require('../lib/callgate');
const { encryptSecret, decryptSecret } = require('../lib/crypto');
const { normalizePhone } = require('../lib/phone');
const { toMain } = require('../lib/internal');

const router = express.Router();
const adminOnly = requireRole('admin');

const SMS_PORT = 8086;
const MAX_NUMBERS = 5000; // the phone's own limit per blast
const MAX_MESSAGE = 1600; // ~10 SMS parts
const ADDRESS_HELP = `Enter the phone address on the office network, e.g. 192.168.1.50 or http://192.168.1.50:${SMS_PORT}`;
const NO_SETUP = 'Set up SMS first: softphone ⚙ → SMS setup.';

// Per-user limits: blasts started, and phone checks (each check makes the server call an address).
// shortcut: counted in memory, so a restart resets them; fine for one server process.
const LIMITS = { blast: { max: 10, ms: 60 * 60 * 1000, what: 'blasts' }, check: { max: 30, ms: 10 * 60 * 1000, what: 'phone checks' } };
const hits = new Map(); // `${kind}:${userId}` -> timestamps
function limited(kind, userId) {
  const { max, ms } = LIMITS[kind];
  const key = `${kind}:${userId}`;
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < ms);
  if (recent.length >= max) { hits.set(key, recent); return Math.ceil((ms - (now - recent[0])) / 60000); }
  recent.push(now);
  hits.set(key, recent);
  return 0;
}
const tooMany = (kind, minutes) => Object.assign(
  new Error(`Too many ${LIMITS[kind].what}. Try again in ${minutes} minute(s).`), { status: 429 });

// ---- The phone ----

// The phone the request picked (X-Sms-Device), else the agent's first; only the agent's own.
const pickedDevice = (req) => (/^\d+$/.test(req.get('x-sms-device') || '') ? Number(req.get('x-sms-device')) : null);
async function deviceRow(userId, deviceId) {
  const { rows } = await pool.query(
    `SELECT id, url, username, password, sim1, sim2 FROM sms_devices
     WHERE user_id = $1 AND ($2::int IS NULL OR id = $2) ORDER BY id LIMIT 1`, [userId, deviceId]);
  return rows[0] || null;
}
async function myPhone(req) {
  const d = await deviceRow(req.user.id, pickedDevice(req));
  return d && { id: d.id, url: d.url, user: d.username, password: decryptSecret(d.password), sim1: d.sim1, sim2: d.sim2 };
}

// Calls the phone's SMS API; returns its JSON (null when empty). Throws with a
// message an agent can act on, the phone's own one when it gives one.
async function phoneApi(phone, method, path, body) {
  let res;
  try {
    res = await phoneFetch(phone, path, method, body);
  } catch (err) {
    throw Object.assign(new Error(`Cannot reach the phone's SMS gateway at ${phone.url}. Is SMS gateway switched on in the Call Gateway app, and is the phone on the office Wi-Fi?`), { status: 502 });
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401) throw Object.assign(new Error('The phone rejected the SMS username/password. Use the ones on the app\'s SMS page.'), { status: 502 });
  if (res.status === 409) throw Object.assign(new Error('A blast is already sending from this phone (maybe from another tab). Cancel it first or wait for it to finish.'), { status: 409 });
  if (!res.ok) throw Object.assign(new Error((data && data.message) || `The phone answered with an error (HTTP ${res.status}).`), { status: 502 });
  return data;
}

// Runs a route that talks to the agent's phone.
const withPhone = (fn) => async (req, res) => {
  try {
    const phone = await myPhone(req);
    if (!phone) return res.status(400).json({ error: NO_SETUP });
    res.json(await fn(phone, req));
  } catch (err) {
    if (!err.status) console.error('SMS error:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error.' });
  }
};

// ---- SMS setup (password never sent back; blank keeps the saved one) ----

const setupOut = (d) => ({
  id: (d && d.id) || null, url: (d && d.url) || '', username: (d && d.username) || '', hasPassword: !!(d && d.password),
  sim1: (d && d.sim1) || '', sim2: (d && d.sim2) || '',
});
// A SIM number as typed, as 09XXXXXXXXX; blank = none. false = not a PH mobile.
function cleanSim(v) {
  if (!String(v ?? '').trim()) return null;
  const n = normalizePhone(v);
  return n && n.length === 11 ? n : false;
}

// ---- SIM series ----

// Tells these agents' open softphones that whether their SIM may send changed (an admin decided a
// request, or changed the series lists): the send confirmation shows it at once. Best effort.
function tellAgents(userIds) {
  for (const id of new Set(userIds)) {
    toMain('/internal/emit', { room: `call:user:${id}`, event: 'call:sms-gate', payload: {} }).catch(() => {});
  }
}

// 'good' | 'bad' | null (unlisted, or not a PH mobile) for a SIM number.
async function seriesOf(number) {
  const n = normalizePhone(number);
  if (!n || n.length !== 11) return null;
  const { rows } = await pool.query('SELECT kind FROM sms_series WHERE prefix = $1', [n.slice(0, 4)]);
  return rows[0] ? rows[0].kind : null;
}

// May this SIM number send for the user now? { ok, number, kind, request, message }.
// noSim: the phone answered with no SIM card at all (nothing could be sent anyway).
async function gateFor(userId, number, noSim = false) {
  const n = number ? normalizePhone(number) : null;
  if (!n && noSim) return { ok: false, number: null, kind: null, request: null, message: "The phone has no SIM card (or can't read it). Put a SIM in the phone, then try again." };
  if (!n) return { ok: false, number: null, kind: null, request: null, message: "Can't tell which SIM sends. Pick the sending SIM in the Call Gateway app's SMS Settings, or save just that SIM's number in ⚙ → SMS setup." };
  const [kind, { rows }] = await Promise.all([seriesOf(n), pool.query(
    `SELECT id, status, reason, created_at, decided_at FROM sms_requests
     WHERE user_id = $1 AND $2 IN (sim_number, sim_number2) AND day = ${TODAY} ORDER BY id DESC LIMIT 1`, [userId, n])]);
  const request = rows[0] || null;
  const series = n.slice(0, 4);
  // Good and bad series are both on the admin's lists: they send right away. An unknown (unlisted)
  // series needs today's approval for that SIM.
  if (kind) return { ok: true, number: n, kind, request: null, message: '' };
  const ok = !!request && request.status === 'approved';
  return { ok, number: n, kind: null, request, message: ok ? '' : `SIM ${n}: series ${series} is unknown. Request approval from an admin to send from it today.` };
}

router.get('/me', async (req, res) => {
  try {
    res.json(setupOut(await deviceRow(req.user.id, pickedDevice(req))));
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

router.get('/devices', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, url, username, password, sim1, sim2 FROM sms_devices WHERE user_id = $1 ORDER BY id', [req.user.id]);
    res.json({ devices: rows.map(setupOut) });
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Body: { url, username, password, sim1, sim2, new }. Saves the picked phone (or adds one:
// new, or none yet). A blank url removes the picked phone.
router.put('/me', async (req, res) => {
  const url = cleanPhoneUrl(req.body.url, SMS_PORT);
  if (url === false) return res.status(400).json({ error: ADDRESS_HELP });
  const sim1 = cleanSim(req.body.sim1);
  const sim2 = cleanSim(req.body.sim2);
  if (sim1 === false || sim2 === false) return res.status(400).json({ error: 'A SIM number is a mobile number, e.g. 09171234567 (leave it blank if there is no SIM).' });
  // The series isn't checked here: saving only saves. Sending checks it (gateFor), and Request asks an admin.
  const username = String(req.body.username ?? '').trim().slice(0, 100) || null;
  const plain = String(req.body.password ?? '').slice(0, 200);
  try {
    const current = req.body.new === true ? null : await deviceRow(req.user.id, pickedDevice(req));
    if (url === null) {
      if (current) await pool.query('DELETE FROM sms_devices WHERE id = $1', [current.id]);
      return res.json(setupOut(null));
    }
    const pw = plain ? encryptSecret(plain) : null;
    const { rows } = current
      ? await pool.query(
        `UPDATE sms_devices SET url = $2, username = $3, password = COALESCE($4, password), sim1 = $5, sim2 = $6
         WHERE id = $1 RETURNING *`, [current.id, url, username, pw, sim1, sim2])
      : await pool.query(
        `INSERT INTO sms_devices (user_id, url, username, password, sim1, sim2) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [req.user.id, url, username, pw, sim1, sim2]);
    res.json(setupOut(rows[0]));
  } catch (err) {
    console.error('Save SMS setup error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Checks the form's (unsaved) values; blank password = the saved one. Returns the SIMs.
// On the saved phone, the numbers its SIMs report replace the saved ones (the SIM card was changed);
// a SIM that doesn't store its number keeps the typed one, an empty slot is cleared. saved: the new setup, null = nothing changed.
// Office-network addresses only (cleanPhoneUrl), and rate-limited per user.
router.post('/me/check', async (req, res) => {
  const url = cleanPhoneUrl(req.body.url, SMS_PORT);
  if (!url) return res.status(400).json({ error: ADDRESS_HELP });
  try {
    const wait = limited('check', req.user.id);
    if (wait) throw tooMany('check', wait);
    const current = req.body.new === true ? null : await deviceRow(req.user.id, pickedDevice(req));
    const password = String(req.body.password ?? '') || decryptSecret((current || {}).password);
    const status = await phoneApi({ url, user: String(req.body.username ?? '').trim(), password }, 'GET', '/status');
    const sims = (status && status.sims) || [];
    // A slot the phone lists without a number keeps the saved one; a slot it doesn't list has no SIM:
    // cleared. A phone that lists no SIMs at all (old Android) changes nothing.
    const next = (slot, savedNumber) => {
      const sim = sims.find((s) => s.slot === slot);
      if (!sim) return sims.length ? null : savedNumber;
      return cleanSim(sim.number) || savedNumber;
    };
    let saved = null;
    if (current && current.url === url) {
      const { rows } = await pool.query(
        `UPDATE sms_devices SET sim1 = $2, sim2 = $3 WHERE id = $1 AND (sim1, sim2) IS DISTINCT FROM ($2, $3) RETURNING *`,
        [current.id, next(1, current.sim1), next(2, current.sim2)]);
      if (rows[0]) saved = setupOut(rows[0]);
    }
    res.json({ ok: true, url, sims, saved });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error.' });
  }
});

// The user's SMS totals for today (server's day): the softphone's Total / Sent / Failed cards, reset at midnight.
async function todayTotals(userId) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(total), 0)::int AS total, COALESCE(SUM(sent), 0)::int AS sent, COALESCE(SUM(failed), 0)::int AS failed
     FROM sms_logs WHERE user_id = $1 AND created_at >= ${dayStart(TODAY)}`, [userId]);
  return rows[0];
}
const withToday = async (userId, p) => ({ ...(p || {}), today: await todayTotals(userId) });

// Cheap (no phone call): every open tab polls it so its counts move while another tab sends.
router.get('/today', async (req, res) => {
  try {
    res.json(await todayTotals(req.user.id));
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Also says whether the sending SIM may send (as /gate), from the same answer of the phone.
router.get('/status', withPhone(async (phone, req) => {
  const status = await phoneApi(phone, 'GET', '/status');
  const sims = (status && status.sims) || [];
  const [today, gate] = await Promise.all([todayTotals(req.user.id), gateFor(req.user.id, sendingNumber(phone, sims), !sims.length)]);
  return { ...(status || {}), today, gate };
}));

// ---- Blast ----

router.post('/blast', withPhone(async (phone, req) => {
  if (!smsOn(await getSwitches())) throw Object.assign(new Error('SMS is turned off by an admin.'), { status: 403 });
  const message = String(req.body.message ?? '');
  if (!message.trim()) throw Object.assign(new Error('Type a message.'), { status: 400 });
  // Seconds between texts, chosen in the softphone: 3 to 10.
  const delaySec = req.body.delaySec === undefined ? 3 : Number(req.body.delaySec);
  if (!Number.isInteger(delaySec) || delaySec < 3 || delaySec > 10) throw Object.assign(new Error('Delay must be 3 to 10 seconds.'), { status: 400 });
  if (message.length > MAX_MESSAGE) throw Object.assign(new Error(`The message is too long (at most ${MAX_MESSAGE} characters).`), { status: 400 });
  const raw = Array.isArray(req.body.numbers) ? req.body.numbers : [];
  // PH mobiles only (09XXXXXXXXX), each once.
  const numbers = [...new Set(raw.map(normalizePhone).filter((n) => n && n.length === 11))];
  const invalid = raw.length - numbers.length;
  if (!numbers.length) throw Object.assign(new Error('Add at least one mobile number (09XXXXXXXXX).'), { status: 400 });
  if (numbers.length > MAX_NUMBERS) throw Object.assign(new Error(`At most ${MAX_NUMBERS} numbers per blast.`), { status: 400 });
  const wait = limited('blast', req.user.id);
  if (wait) throw tooMany('blast', wait);
  const [{ rows }, sims] = await Promise.all([
    pool.query('SELECT phone FROM do_not_call WHERE phone = ANY($1)', [numbers]),
    phoneSims(phone),
  ]);
  const dnc = new Set(rows.map((r) => r.phone));
  const sendTo = numbers.filter((n) => !dnc.has(n));
  if (!sendTo.length) throw Object.assign(new Error('Every number is on the do-not-call list.'), { status: 400 });
  const from = sendingNumber(phone, sims);
  const gate = await gateFor(req.user.id, from, !!sims && !sims.length);
  if (!gate.ok) throw Object.assign(new Error(gate.message), { status: 403 });
  const progress = await phoneApi(phone, 'POST', '/messages', { phoneNumbers: sendTo, message, delaySec });
  console.log(`SMS blast by ${req.user.username}: ${sendTo.length} numbers (${dnc.size} do-not-call, ${invalid} invalid or repeated skipped)`);
  // The sheet open in the softphone, if it exists; its campaign is kept as it is now.
  const sheetId = Number.isInteger(req.body.sheetId) ? req.body.sheetId : null;
  const spreadsheetId = Number.isInteger(req.body.spreadsheetId) ? req.body.spreadsheetId : null;
  await pool.query(
    `INSERT INTO sms_logs (user_id, message, total, skipped_dnc, skipped_invalid, sim_number, spreadsheet_id, sheet_id, campaign_id, device_id, series_kind)
     SELECT $1, $2, $3, $4, $5, $6, s.id, sh.id, s.campaign_id, $9, $10
     FROM (SELECT 1) one
     LEFT JOIN spreadsheets s ON s.id = $7
     LEFT JOIN sheets sh ON sh.id = $8 AND sh.spreadsheet_id = s.id`,
    [req.user.id, message, sendTo.length, dnc.size, invalid, from, spreadsheetId, sheetId, phone.id, gate.kind || 'unknown']
  );
  return withToday(req.user.id, { ...progress, skippedDnc: dnc.size, skippedInvalid: invalid });
}));

// The number the blast goes out from (its series is checked), null if it can't be told:
// - the phone says which SIM sends: the agent's saved number for that slot, else the number the
//   phone reads. Never the other SIM's number: a blank SIM would pass under the other's series.
//   With one SIM in the phone, the one saved number is its number, whichever box it was typed in.
// - the phone doesn't say (can't list its SIMs): the saved SIM 1 number, else SIM 2.
// sims: the phone's SIM list (null when it couldn't be asked).
function sendingNumber(phone, sims) {
  const list = sims || [];
  const sim = list.find((s) => s.sending) || (list.length === 1 ? list[0] : null);
  if (!sim) return phone.sim1 || phone.sim2 || null;
  const typed = sim.slot === 2 ? phone.sim2 : sim.slot === 1 ? phone.sim1 : null;
  if (typed || sim.number) return typed || sim.number;
  return list.length === 1 ? phone.sim1 || phone.sim2 || null : null;
}
router.sendingNumber = sendingNumber; // for tests

// The phone's SIMs, null when it can't be reached (the blast itself then reports that).
const phoneSims = (phone) => phoneApi(phone, 'GET', '/status').then((s) => (s && s.sims) || [], () => null);

// The sending SIM's gate. noSim only when the phone answered with no SIM at all.
async function gateNow(userId, phone) {
  const sims = await phoneSims(phone);
  return gateFor(userId, sendingNumber(phone, sims), !!sims && !sims.length);
}

router.get('/gate', withPhone((phone, req) => gateNow(req.user.id, phone)));

// ---- Requests to send from an unknown-series SIM (approved for that SIM until midnight) ----

// One request for the typed SIM 1 / SIM 2 together (the phone needn't be saved yet).
router.post('/requests', async (req, res) => {
  try {
    const nums = [];
    for (const [label, v] of [['SIM 1', req.body.sim1], ['SIM 2', req.body.sim2]]) {
      const n = cleanSim(v);
      if (n === false) return res.status(400).json({ error: `${label}: enter an 11-digit mobile number (09XXXXXXXXX).` });
      if (n && !nums.includes(n)) nums.push(n);
    }
    if (!nums.length) return res.status(400).json({ error: 'Enter a SIM number first.' });
    const kinds = await Promise.all(nums.map(seriesOf));
    // Only unknown (unlisted) series need approval: the admin sees "Unknown" and can approve it or add it to a list.
    if (kinds.every(Boolean)) return res.json({ request: null, message: 'No approval needed: these SIMs are on the series lists and can send right away.' });
    // Already asked (or approved) today for these numbers: keep that request.
    const { rows: open } = await pool.query(
      `SELECT id, sim_number, sim_number2, status FROM sms_requests
       WHERE user_id = $1 AND day = ${TODAY} AND status NOT IN ('rejected', 'revoked') AND $2::text[] <@ ARRAY[sim_number, sim_number2]::text[]
       ORDER BY id DESC LIMIT 1`, [req.user.id, nums]);
    if (open[0]) return res.json({ request: open[0] });
    const reason = String(req.body.reason ?? '').trim().slice(0, 500) || null;
    const { rows } = await pool.query(
      `INSERT INTO sms_requests (user_id, sim_number, sim_number2, reason, day) VALUES ($1, $2, $3, $4, ${TODAY})
       RETURNING id, sim_number, sim_number2, status`, [req.user.id, nums[0], nums[1] || null, reason]);
    console.log(`SMS request by ${req.user.username} for SIM ${nums.join(' / ')}`);
    res.json({ request: rows[0] });
  } catch (err) {
    console.error('SMS request error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The agent's latest request today (the Request button's state).
router.get('/requests/mine', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, sim_number, sim_number2, status FROM sms_requests
       WHERE user_id = $1 AND day = ${TODAY} ORDER BY id DESC LIMIT 1`, [req.user.id]);
    res.json({ request: rows[0] || null });
  } catch (err) {
    console.error('SMS request error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The agent asked again that day for one of request r's SIMs: the newer request is the one that counts (gateFor).
const ASKED_AGAIN = `EXISTS (SELECT 1 FROM sms_requests n WHERE n.user_id = r.user_id AND n.day = r.day AND n.id > r.id
  AND (n.sim_number IN (r.sim_number, r.sim_number2) OR n.sim_number2 IN (r.sim_number, r.sim_number2)))`;

router.get('/requests', adminOnly, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT r.id, r.sim_number, r.sim_number2, r.reason, r.status, r.created_at, r.decided_at,
              COALESCE(NULLIF(u.full_name, ''), u.username) AS agent,
              COALESCE(NULLIF(d.full_name, ''), d.username) AS decided_by,
              s1.kind AS kind1, s2.kind AS kind2, ${ASKED_AGAIN} AS asked_again
       FROM sms_requests r JOIN users u ON u.id = r.user_id LEFT JOIN users d ON d.id = r.decided_by
       LEFT JOIN sms_series s1 ON s1.prefix = LEFT(r.sim_number, 4)
       LEFT JOIN sms_series s2 ON s2.prefix = LEFT(r.sim_number2, 4)
       WHERE r.day = ${TODAY} ORDER BY (r.status = 'pending') DESC, r.id DESC`);
    res.json({ requests: rows });
  } catch (err) {
    console.error('List SMS requests error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/requests/:id/decide', adminOnly, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE sms_requests SET status = $2, decided_by = $3, decided_at = NOW()
       WHERE id = $1 AND status = 'pending' AND day = ${TODAY} RETURNING id, status, user_id`,
      [Number(req.params.id) || 0, req.body.approve === true ? 'approved' : 'rejected', req.user.id]);
    if (!rows[0]) return res.status(409).json({ error: 'This request was already decided or is from another day.' });
    tellAgents([rows[0].user_id]);
    res.json({ id: rows[0].id, status: rows[0].status });
  } catch (err) {
    console.error('Decide SMS request error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Takes back today's approval: the SIMs can't start new blasts until approved again.
router.post('/requests/:id/revoke', adminOnly, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE sms_requests SET status = 'revoked', decided_by = $2, decided_at = NOW()
       WHERE id = $1 AND status = 'approved' AND day = ${TODAY} RETURNING id, status, user_id, sim_number, sim_number2`,
      [Number(req.params.id) || 0, req.user.id]);
    if (!rows[0]) return res.status(409).json({ error: 'Only an approval from today can be revoked.' });
    // The agent's blasts sending from those SIMs stop too: logged with that number, or from a phone that has it saved.
    await stopBlasts('l.user_id = $1 AND (l.sim_number IN ($2, $3) OR d.sim1 IN ($2, $3) OR d.sim2 IN ($2, $3))', [rows[0].user_id, rows[0].sim_number, rows[0].sim_number2 || rows[0].sim_number]);
    tellAgents([rows[0].user_id]);
    console.log(`SMS request ${rows[0].id} revoked by ${req.user.username}`);
    res.json({ id: rows[0].id, status: rows[0].status });
  } catch (err) {
    console.error('Revoke SMS request error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Approves a request revoked or rejected today, without the agent asking again.
router.post('/requests/:id/reactivate', adminOnly, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE sms_requests r SET status = 'approved', decided_by = $2, decided_at = NOW()
       WHERE r.id = $1 AND r.status IN ('revoked', 'rejected') AND r.day = ${TODAY} AND NOT ${ASKED_AGAIN} RETURNING r.id, r.status, r.user_id`,
      [Number(req.params.id) || 0, req.user.id]);
    if (!rows[0]) return res.status(409).json({ error: "Only today's revoked or rejected request can be reactivated. If the agent asked again, decide the newer request." });
    tellAgents([rows[0].user_id]);
    console.log(`SMS request ${rows[0].id} reactivated by ${req.user.username}`);
    res.json({ id: rows[0].id, status: rows[0].status });
  } catch (err) {
    console.error('Reactivate SMS request error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ---- SIM series lists ----

router.get('/series', adminOnly, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT prefix, kind FROM sms_series ORDER BY prefix');
    res.json({ good: rows.filter((r) => r.kind === 'good').map((r) => r.prefix), bad: rows.filter((r) => r.kind === 'bad').map((r) => r.prefix) });
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Body: { good: ['0917', ...], bad: [...] } replaces both lists.
router.put('/series', adminOnly, async (req, res) => {
  const list = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean))];
  const good = list(req.body.good);
  const bad = list(req.body.bad);
  const wrong = [...good, ...bad].find((p) => !/^09\d{2}$/.test(p));
  if (wrong) return res.status(400).json({ error: `"${wrong}" isn't a series: use the first 4 digits, e.g. 0917.` });
  const both = good.find((p) => bad.includes(p));
  if (both) return res.status(400).json({ error: `${both} is in both lists. Keep it in one.` });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM sms_series');
    await client.query(
      `INSERT INTO sms_series (prefix, kind) SELECT p, k FROM unnest($1::text[], $2::text[]) AS t(p, k)`,
      [[...good, ...bad], [...good.map(() => 'good'), ...bad.map(() => 'bad')]]);
    await client.query('COMMIT');
    res.json({ good: good.sort(), bad: bad.sort() });
    // Every agent with an SMS phone: any of their SIMs may have changed list.
    pool.query('SELECT DISTINCT user_id FROM sms_devices').then(({ rows }) => tellAgents(rows.map((r) => r.user_id)), () => {});
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Save SMS series error:', err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    client.release();
  }
});

// Copies the phone's progress onto the user's latest blast log.
// shortcut: counts update only while the agent's SMS tab polls; a blast left running with the tab closed keeps its last counts.
async function logProgress(userId, deviceId, p, stopped = false) {
  if (!p || !p.total) return p;
  await pool.query(
    `UPDATE sms_logs SET sent = $2, failed = $3, stopped = stopped OR $4
     WHERE id = (SELECT id FROM sms_logs WHERE user_id = $1 AND device_id = $6 ORDER BY id DESC LIMIT 1) AND total = $5
       AND (sent, failed, stopped) IS DISTINCT FROM ($2, $3, stopped OR $4)`, // read on every phone event: write only on change
    [userId, p.sent || 0, p.failed || 0, stopped, p.total, deviceId]
  );
  return p;
}

// Stops blasts that may still be sending (best effort, each phone at most 10s).
// No filter: every blast (admin turned SMS off). Else only those matching `where` on sms_logs l ($1, $2… = params).
async function stopBlasts(where = 'true', params = []) {
  const { rows } = await pool.query(
    `SELECT DISTINCT d.id, d.url, d.username, d.password FROM sms_logs l JOIN sms_devices d ON d.id = l.device_id
     WHERE l.created_at > NOW() - INTERVAL '12 hours' AND NOT l.stopped AND l.sent + l.failed < l.total AND (${where})`, params);
  await Promise.all(rows.map(async (d) => {
    const phone = { id: d.id, url: d.url, user: d.username, password: decryptSecret(d.password) };
    try {
      await phoneApi(phone, 'DELETE', '/messages');
      await pool.query(
        `UPDATE sms_logs SET stopped = true WHERE device_id = $1 AND NOT stopped AND sent + failed < total
         AND created_at > NOW() - INTERVAL '12 hours'`, [d.id]);
    } catch (err) {
      console.error(`Stop blast on ${d.url} failed:`, err.message);
    }
  }));
}
router.stopAllBlasts = () => stopBlasts();

router.get('/blast', withPhone(async (phone, req) => withToday(req.user.id, await logProgress(req.user.id, phone.id, await phoneApi(phone, 'GET', '/messages')))));
router.delete('/blast', withPhone(async (phone, req) => {
  await phoneApi(phone, 'DELETE', '/messages');
  return withToday(req.user.id, await logProgress(req.user.id, phone.id, await phoneApi(phone, 'GET', '/messages'), true));
}));

// ---- Templates ----

// Campaigns whose templates the user sees: admins every campaign (admins aren't
// assigned to campaigns), agents the ones they're assigned to.
async function scopeCampaigns(user) {
  const all = user.role === 'admin';
  const { rows } = await pool.query(
    `SELECT c.id, c.name FROM campaigns c
     WHERE $1 OR EXISTS (SELECT 1 FROM campaign_agents ca WHERE ca.campaign_id = c.id AND ca.user_id = $2)
     ORDER BY lower(c.name)`,
    [all, user.id]
  );
  return rows;
}

const TEMPLATE_COLS = `t.id, t.campaign_id, t.name, t.body, t.updated_at,
  COALESCE(NULLIF(u.full_name, ''), u.username) AS created_by_name`;

router.get('/templates', async (req, res) => {
  try {
    const campaigns = await scopeCampaigns(req.user);
    const { rows } = await pool.query(
      `SELECT ${TEMPLATE_COLS} FROM sms_templates t LEFT JOIN users u ON u.id = t.created_by
       WHERE t.campaign_id = ANY($1) ORDER BY lower(t.name)`,
      [campaigns.map((c) => c.id)]
    );
    res.json({ campaigns, templates: rows, canEdit: req.user.role === 'admin' });
  } catch (err) {
    console.error('List SMS templates error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Validated { campaign_id, name, body } in the user's scope, or sends the error and returns null.
async function templateInput(req, res) {
  const campaignId = Number(req.body.campaign_id);
  const name = String(req.body.name ?? '').trim().slice(0, 100);
  const body = String(req.body.body ?? '').trim();
  if (!name || !body) { res.status(400).json({ error: 'A template needs a name and a message.' }); return null; }
  if (body.length > MAX_MESSAGE) { res.status(400).json({ error: `The message is too long (at most ${MAX_MESSAGE} characters).` }); return null; }
  if (!(await scopeCampaigns(req.user)).some((c) => c.id === campaignId)) {
    res.status(400).json({ error: 'Pick a campaign that exists.' });
    return null;
  }
  return { campaignId, name, body };
}

const templateRow = async (id) => (await pool.query(
  `SELECT ${TEMPLATE_COLS} FROM sms_templates t LEFT JOIN users u ON u.id = t.created_by WHERE t.id = $1`, [id])).rows[0];

router.post('/templates', adminOnly, async (req, res) => {
  try {
    const t = await templateInput(req, res);
    if (!t) return;
    const { rows } = await pool.query(
      'INSERT INTO sms_templates (campaign_id, name, body, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
      [t.campaignId, t.name, t.body, req.user.id]
    );
    res.status(201).json(await templateRow(rows[0].id));
  } catch (err) {
    console.error('Add SMS template error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The template exists (admins manage every campaign's templates).
async function ownTemplate(req, res) {
  const { rows } = await pool.query('SELECT campaign_id FROM sms_templates WHERE id = $1', [Number(req.params.id) || 0]);
  if (!rows[0]) { res.status(404).json({ error: 'Template not found.' }); return false; }
  return true;
}

router.put('/templates/:id', adminOnly, async (req, res) => {
  try {
    if (!(await ownTemplate(req, res))) return;
    const t = await templateInput(req, res);
    if (!t) return;
    await pool.query('UPDATE sms_templates SET campaign_id = $1, name = $2, body = $3, updated_at = NOW() WHERE id = $4',
      [t.campaignId, t.name, t.body, req.params.id]);
    res.json(await templateRow(req.params.id));
  } catch (err) {
    console.error('Edit SMS template error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.delete('/templates/:id', adminOnly, async (req, res) => {
  try {
    if (!(await ownTemplate(req, res))) return;
    await pool.query('DELETE FROM sms_templates WHERE id = $1', [req.params.id]);
    res.status(204).end();
  } catch (err) {
    console.error('Delete SMS template error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
