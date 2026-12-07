// Times each admin/agent endpoint once (warm), against the running server.
// Run from the project folder: node server/test/load/bench.js
const root = require('path').resolve(__dirname, '../../..');
require(root + '/node_modules/dotenv').config({ path: root + '/.env' });
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const jwt = require(root + '/node_modules/jsonwebtoken');
const pool = require(root + '/server/db/pool');
const B = 'https://192.168.7.11';
(async () => {
  const admin = (await pool.query("SELECT id, username, role FROM users WHERE is_system_admin AND role='admin' LIMIT 1")).rows[0];
  const agent = (await pool.query("SELECT id, username, role FROM users WHERE username = 'zz_load_agent001'")).rows[0];
  const sp = (await pool.query("SELECT id FROM spreadsheets WHERE name = 'zz_load spreadsheet'")).rows[0];
  const tok = (u) => jwt.sign({ id: u.id, username: u.username, role: u.role, full_name: null }, process.env.JWT_SECRET, { expiresIn: 600 });
  const paths = [
    [admin, '/api/reports/live'], [admin, '/api/reports/live?range=week'],
    [admin, '/api/reports/activity'], [admin, '/api/reports/activity?type=sms'], [admin, '/api/reports/activity?type=calls'],
    [admin, `/api/reports/activity?type=sms&user_id=${agent.id}`], [admin, `/api/reports/activity?spreadsheet_id=${sp.id}`],
    [admin, '/api/reports/activity?q=load'], [admin, '/api/reports/sms'], [admin, '/api/sms/requests'],
    [admin, '/api/users'], [admin, '/api/spreadsheets'],
    [agent, '/api/sms/today'], [agent, '/api/spreadsheets'], [agent, '/api/sms/templates'],
  ];
  for (const [u, p] of paths) {
    await fetch(B + p, { headers: { Authorization: `Bearer ${tok(u)}` } }); // warm
    const t = performance.now();
    const r = await fetch(B + p, { headers: { Authorization: `Bearer ${tok(u)}` } });
    const body = await r.text();
    console.log(String(Math.round(performance.now() - t)).padStart(6), 'ms', r.status, `${(body.length / 1024).toFixed(0)}KB`.padStart(7), p);
  }
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
