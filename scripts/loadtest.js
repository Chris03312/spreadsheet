/**
 * Load test: N agents working at once against a separate copy of the server.
 *
 *   node scripts/loadtest.js [agents=120] [seconds=90] [rows=20000]
 *
 * What it does, all on throwaway data that is deleted at the end:
 *   1. creates a temporary campaign, one spreadsheet (rows × 12 columns) and
 *      N agent accounts whose "phone" is a fake CallGate server in this script
 *      (nothing is really dialed);
 *   2. starts a second server on LOADTEST_PORT (default 5099) with background
 *      tasks off, so scheduled callbacks are never dialed twice;
 *   3. every agent signs in, opens the sheet over the websocket, then for the
 *      test's length keeps scrolling (cell pages), editing Remarks, opening the
 *      lead queue and dialing (dial, hang up, save the call log), with 1–4 s of
 *      "thinking" between actions;
 *   4. halfway through, an admin builds an Excel extract of the whole sheet, to
 *      show what that does to the agents' response times;
 *   5. prints response times per action (p50 / p95 / max), errors and the
 *      server's memory, then deletes everything it made.
 *
 * Run it outside working hours: it shares the database and CPU with the live server.
 */
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server');
const pool = require(path.join(SERVER, 'db', 'pool'));
const bcrypt = require(require.resolve('bcryptjs', { paths: [ROOT] }));
const { io } = require(require.resolve('socket.io-client', { paths: [ROOT, path.join(ROOT, 'client')] }));
const { createWithSheets } = require(path.join(SERVER, 'lib', 'createSpreadsheet'));
const { encryptSecret } = require(path.join(SERVER, 'lib', 'crypto'));

const AGENTS = Number(process.argv[2]) || 120;
const SECONDS = Number(process.argv[3]) || 90;
const ROWS = Number(process.argv[4]) || 20000;
const PORT = Number(process.env.LOADTEST_PORT) || 5099;
const BASE = `http://127.0.0.1:${PORT}`;
const TAG = `loadtest_${Date.now()}`;
const PASSWORD = crypto.randomBytes(12).toString('hex');
const HEADERS = ['Account No', 'Name', 'Phone', 'Address', 'Remarks', 'Status', 'Balance', 'Due Date', 'Email', 'Notes', 'Dialing Rounds', 'Agent'];
const REMARKS = HEADERS.indexOf('Remarks');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const think = () => sleep(1000 + Math.random() * 3000);
const stats = {}; // action -> { ms: [], errors: 0, lastError }
const record = (action, ms, err) => {
  const s = stats[action] || (stats[action] = { ms: [], errors: 0, lastError: '' });
  if (err) { s.errors += 1; s.lastError = String(err.message || err).slice(0, 120); } else s.ms.push(ms);
};
async function timed(action, fn) {
  const t = Date.now();
  try { const out = await fn(); record(action, Date.now() - t); return out; } catch (err) { record(action, 0, err); return null; }
}

// ---- fake CallGate phone: answers every call request at once ----------------
function startFakePhone() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); }, 30));
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

// ---- throwaway data ---------------------------------------------------------
async function setup(phoneUrl) {
  const admin = (await pool.query("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")).rows[0];
  if (!admin) throw new Error('Needs at least one admin account (the spreadsheet is "made" by it).');
  const campaign = (await pool.query('INSERT INTO campaigns (name) VALUES ($1) RETURNING id', [TAG])).rows[0].id;
  const cells = [];
  HEADERS.forEach((h, c) => cells.push({ row: 0, col: c, value: h }));
  for (let r = 1; r <= ROWS; r += 1) {
    const vals = [`ACC${100000 + r}`, `Customer ${r}`, `0917${String(1000000 + r).slice(-7)}`, `${r} Test Street`, '', 'NEW',
      String((r * 37) % 50000), '2026-12-15', `c${r}@example.test`, '', '0', ''];
    vals.forEach((v, c) => { if (v) cells.push({ row: r, col: c, value: v }); });
  }
  const client = await pool.connect();
  let spreadsheetId;
  try {
    await client.query('BEGIN');
    spreadsheetId = await createWithSheets(client, { name: TAG, description: 'Load test (deleted at the end)', createdBy: admin.id, campaignId: campaign }, [{ name: 'Leads', cells }]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  const sheetId = (await pool.query('SELECT id FROM sheets WHERE spreadsheet_id = $1', [spreadsheetId])).rows[0].id;
  const hash = await bcrypt.hash(PASSWORD, 10);
  const users = [];
  for (let i = 0; i < AGENTS; i += 1) {
    const { rows } = await pool.query(
      `INSERT INTO users (username, full_name, password, role, must_change_password, callgate_url, callgate_user, callgate_password, callgate_hook_token)
       VALUES ($1, $2, $3, 'agent', false, $4, 'sms', $5, $6) RETURNING id, username`,
      [`${TAG}_${i}`, `Load Agent ${i}`, hash, phoneUrl, encryptSecret('x'), crypto.randomBytes(16).toString('hex')]
    );
    users.push(rows[0]);
  }
  await pool.query('INSERT INTO campaign_agents (campaign_id, user_id) SELECT $1, unnest($2::int[])', [campaign, users.map((u) => u.id)]);
  // An admin token for the extract (signed in as a throwaway admin).
  const { rows: [adminUser] } = await pool.query(
    `INSERT INTO users (username, full_name, password, role, must_change_password) VALUES ($1, 'Load Admin', $2, 'admin', false) RETURNING id, username`,
    [`${TAG}_admin`, hash]
  );
  return { campaign, spreadsheetId, sheetId, users, adminUser };
}

async function cleanup(d) {
  if (!d) return;
  // Order matters: the spreadsheet (with its call logs) before the users and the campaign.
  if (d.spreadsheetId) await pool.query('DELETE FROM spreadsheets WHERE id = $1', [d.spreadsheetId]);
  await pool.query("DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username LIKE $1)", [`${TAG}_%`]).catch(() => {});
  await pool.query('DELETE FROM users WHERE username LIKE $1', [`${TAG}_%`]);
  if (d.campaign) await pool.query('DELETE FROM campaigns WHERE id = $1', [d.campaign]);
}

// ---- the test server --------------------------------------------------------
function startServer(phoneUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(SERVER, 'index.js')], {
      env: {
        ...process.env, PORT: String(PORT), BACKGROUND_TASKS: 'off', GATEWAY_HTTP_PORT: '0', SSL_CERT: '', SSL_KEY: '',
        CALLGATE_WEBHOOK_URL: phoneUrl, // anything: the fake phone accepts the webhook registration
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    const onData = (b) => { log += b; if (/Server running/.test(log)) resolve(child); };
    child.stdout.on('data', onData);
    child.stderr.on('data', (b) => { log += b; });
    child.on('exit', (code) => reject(new Error(`Test server exited (${code}):\n${log.slice(-2000)}`)));
    setTimeout(() => reject(new Error(`Test server did not start:\n${log.slice(-2000)}`)), 30000);
  });
}

async function api(token, method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url.split('?')[0]} → ${res.status} ${text.slice(0, 80)}`);
  return text ? JSON.parse(text) : null;
}

// Resolves with the first of `events` the socket receives (rejects after ms).
const waitFor = (socket, events, ms = 15000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { off(); reject(new Error(`no ${events.join('/')} within ${ms}ms`)); }, ms);
  const handlers = events.map((e) => [e, (data) => { off(); (e === 'call:error' ? reject(new Error(data && data.message)) : resolve(data)); }]);
  const off = () => { clearTimeout(timer); handlers.forEach(([e, h]) => socket.off(e, h)); };
  handlers.forEach(([e, h]) => socket.on(e, h));
});

// ---- one agent --------------------------------------------------------------
async function agent(user, d, endAt) {
  const login = await timed('sign in', () => api(null, 'POST', '/api/auth/login', { username: user.username, password: PASSWORD }));
  if (!login) return;
  const token = login.token || login.accessToken;
  const base = `/api/spreadsheets/${d.spreadsheetId}/sheets/${d.sheetId}`;
  const socket = io(BASE, { auth: { token }, transports: ['websocket'], reconnection: true });
  await timed('connect websocket', () => new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  }));
  socket.emit('join-spreadsheet', { spreadsheetId: d.spreadsheetId, sheetId: d.sheetId });
  await timed('open sheet (first page)', () => api(token, 'GET', `${base}/cells?from_row=0&to_row=200`));

  while (Date.now() < endAt) {
    await think();
    const row = 1 + Math.floor(Math.random() * ROWS);
    const roll = Math.random();
    if (roll < 0.45) {
      await timed('scroll (200 rows)', () => api(token, 'GET', `${base}/cells?from_row=${row}&to_row=${row + 200}`));
    } else if (roll < 0.7) {
      await timed('edit a cell', () => api(token, 'PUT', `${base}/cells`, { cells: [{ row_index: row, col_index: REMARKS, value: `called ${new Date().toISOString()}` }] }));
    } else if (roll < 0.8) {
      await timed('open lead queue', () => api(token, 'GET', `${base}/leads`));
    } else {
      const phone = `0917${String(1000000 + row).slice(-7)}`;
      const started = new Date();
      const ok = await timed('dial', async () => {
        const answer = waitFor(socket, ['call:initiated', 'call:error']);
        socket.emit('call:dial', { phoneNumber: phone, spreadsheetId: d.spreadsheetId, sheetId: d.sheetId, rowIndex: row });
        return answer;
      });
      if (!ok) continue;
      await sleep(1000 + Math.random() * 2000); // "talking"
      socket.emit('call:hangup');
      await timed('save call log', async () => {
        const saved = waitFor(socket, ['call:log-saved', 'call:error']);
        socket.emit('call:save-log', {
          spreadsheetId: d.spreadsheetId, sheetId: d.sheetId, rowIndex: row, phoneNumber: phone, direction: 'outbound',
          callState: 'completed', talkDuration: 2, notes: 'load test', startedAt: started.toISOString(), endedAt: new Date().toISOString(),
        });
        return saved;
      });
    }
  }
  socket.close();
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0);

async function main() {
  console.log(`Load test: ${AGENTS} agents for ${SECONDS}s on a ${ROWS}-row sheet (server copy on port ${PORT}).`);
  const phone = await startFakePhone();
  const phoneUrl = `http://127.0.0.1:${phone.address().port}`;
  let data = null;
  let server = null;
  try {
    data = await setup(phoneUrl);
    console.log('Test data created. Starting the test server…');
    server = await startServer(phoneUrl);
    const endAt = Date.now() + SECONDS * 1000;
    // Agents sign in over ~10 s, like a shift starting.
    const runs = data.users.map((u, i) => sleep((i / AGENTS) * 10000).then(() => agent(u, data, endAt)));

    // Halfway: an admin extracts the whole sheet to Excel.
    const extract = sleep((SECONDS * 1000) / 2).then(async () => {
      const login = await api(null, 'POST', '/api/auth/login', { username: data.adminUser.username, password: PASSWORD });
      const token = login.token || login.accessToken;
      const q = `campaign_id=${data.campaign}&require=Account%20No&columns=${encodeURIComponent(HEADERS.join('|'))}`;
      await timed('ADMIN extract whole sheet', () => api(token, 'GET', `/api/reports/extract?${q}`));
    });

    // Server memory while it runs (Windows: the process's working set).
    let peakMb = 0;
    const mem = setInterval(() => {
      try {
        const out = require('child_process').execSync(`powershell -NoProfile -Command "(Get-Process -Id ${server.pid}).WorkingSet64"`).toString();
        peakMb = Math.max(peakMb, Math.round(Number(out) / 1e6));
      } catch (e) { /* process gone */ }
    }, 5000);

    await Promise.all([...runs, extract]);
    clearInterval(mem);

    console.log('\nAction                         count   errors    p50     p95     max (ms)');
    Object.entries(stats).forEach(([action, s]) => {
      const ms = s.ms.sort((a, b) => a - b);
      console.log(`${action.padEnd(30)} ${String(ms.length).padStart(5)} ${String(s.errors).padStart(8)} ${String(pct(ms, 0.5)).padStart(6)} ${String(pct(ms, 0.95)).padStart(7)} ${String(ms[ms.length - 1] || 0).padStart(7)}`
        + (s.errors ? `   last error: ${s.lastError}` : ''));
    });
    const total = Object.values(stats).reduce((n, s) => n + s.ms.length, 0);
    console.log(`\n${total} actions in ${SECONDS}s (${(total / SECONDS).toFixed(1)}/s). Test server peak memory: ${peakMb} MB.`);
  } finally {
    if (server) server.kill();
    phone.close();
    await cleanup(data).catch((err) => console.error('Cleanup failed:', err.message, `(remove users/campaign named ${TAG}* by hand)`));
    console.log('Test data deleted.');
    await pool.end();
  }
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
