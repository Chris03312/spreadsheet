// 220 agents + 5 admins at once. Phase 1 "normal" (each person at a realistic pace), phase 2 "burst" (no pauses).
// Run from the project folder: node server/test/load/load.js [normal seconds, 60] [burst seconds, 30]
const root = require('path').resolve(__dirname, '../../..');
const NORMAL_S = Number(process.argv[2] || 60), BURST_S = Number(process.argv[3] || 30);
require(root + '/node_modules/dotenv').config({ path: root + '/.env' });
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const jwt = require(root + '/node_modules/jsonwebtoken');
const { io } = require(root + '/node_modules/socket.io-client');
const pool = require(root + '/server/db/pool');
const B = 'https://192.168.7.11';
const stats = new Map(); // name -> { ms: [], err: 0, codes: {} }
const rec = (name, ms, ok, code) => {
  const s = stats.get(name) || { ms: [], err: 0, codes: {} };
  s.ms.push(ms); if (!ok) { s.err++; s.codes[code] = (s.codes[code] || 0) + 1; }
  stats.set(name, s);
};
async function hit(name, token, method, path, body) {
  const t = performance.now();
  try {
    const r = await fetch(B + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    await r.arrayBuffer();
    rec(name, performance.now() - t, r.ok, r.status);
  } catch (e) { rec(name, performance.now() - t, false, e.name); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
function report(title, secs) {
  console.log(`\n== ${title} (${secs}s) ==`);
  console.log('endpoint'.padEnd(28), 'reqs'.padStart(6), 'req/s'.padStart(6), 'p50'.padStart(6), 'p95'.padStart(6), 'p99'.padStart(6), 'max'.padStart(6), 'errors');
  let all = 0, errs = 0;
  for (const [n, s] of [...stats].sort()) {
    const a = s.ms.sort((x, y) => x - y); all += a.length; errs += s.err;
    console.log(n.padEnd(28), String(a.length).padStart(6), (a.length / secs).toFixed(1).padStart(6), ...[0.5, 0.95, 0.99, 1].map((p) => String(Math.round(pct(a, p))).padStart(6)), s.err ? JSON.stringify(s.codes) : 0);
  }
  console.log(`total ${all} requests, ${(all / secs).toFixed(0)} req/s, ${errs} errors`);
  stats.clear();
}
(async () => {
  const agents = (await pool.query("SELECT id, username, role FROM users WHERE username LIKE 'zz\_load\_agent%' ORDER BY id")).rows;
  const admin = (await pool.query("SELECT id, username, role FROM users WHERE is_system_admin AND role='admin' LIMIT 1")).rows[0];
  const { rows: [sh] } = await pool.query("SELECT s.id, s.spreadsheet_id FROM sheets s JOIN spreadsheets sp ON sp.id = s.spreadsheet_id WHERE sp.name = 'zz_load spreadsheet'");
  await pool.end();
  const tok = (u) => jwt.sign({ id: u.id, username: u.username, role: u.role, full_name: null }, process.env.JWT_SECRET, { expiresIn: 3600 });
  const at = agents.map(tok), adm = tok(admin);
  const cells = `/api/spreadsheets/${sh.spreadsheet_id}/sheets/${sh.id}/cells`;
  // Every agent keeps a live connection, like an open browser.
  let connected = 0;
  const socks = at.map((t) => { const s = io(B, { auth: { token: t }, transports: ['websocket'], rejectUnauthorized: false }); s.on('connect', () => connected++); return s; });
  await sleep(5000);
  console.log(`sockets connected: ${connected}/${agents.length}`);

  const agentStep = async (t, i, burst) => {
    const r = Math.random();
    if (r < 0.45) return hit('GET sms/today', t, 'GET', '/api/sms/today');
    if (r < 0.65) { const from = Math.floor(Math.random() * 4900); return hit('GET cells (100 rows)', t, 'GET', `${cells}?from_row=${from}&to_row=${from + 100}`); }
    if (r < 0.85) return hit('PUT cell edit', adm, 'PUT', cells, { cells: [{ row_index: 1 + Math.floor(Math.random() * 4998), col_index: Math.floor(Math.random() * 12), value: `edit ${i} ${Date.now()}` }] });
    if (r < 0.95) return hit('GET spreadsheets', t, 'GET', '/api/spreadsheets');
    return hit('GET sms/templates', t, 'GET', '/api/sms/templates');
  };
  const adminStep = async () => {
    const r = Math.random();
    if (r < 0.35) return hit('GET reports/live', adm, 'GET', '/api/reports/live');
    if (r < 0.5) return hit('GET reports/live week', adm, 'GET', '/api/reports/live?range=week');
    if (r < 0.75) return hit('GET sms/requests', adm, 'GET', '/api/sms/requests');
    if (r < 0.95) return hit('GET activity', adm, 'GET', `/api/reports/activity${Math.random() < 0.5 ? '?type=sms' : ''}`);
    return hit('GET reports/sms (all time)', adm, 'GET', '/api/reports/sms');
  };
  const run = async (secs, burst) => {
    const end = Date.now() + secs * 1000;
    const workers = [
      ...at.map((t, i) => (async () => { await sleep(Math.random() * 3000); while (Date.now() < end) { await agentStep(t, i, burst); if (!burst) await sleep(2000 + Math.random() * 2000); } })()),
      ...[1, 2, 3, 4, 5].map(() => (async () => { while (Date.now() < end) { await adminStep(); if (!burst) await sleep(3000 + Math.random() * 4000); } })()),
    ];
    await Promise.all(workers);
  };
  await run(NORMAL_S, false); report('normal: 220 agents every 2-4s + 5 admins every 3-7s', NORMAL_S);
  await run(BURST_S, true); report('burst: 225 users, no pauses', BURST_S);
  socks.forEach((s) => s.close());
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
