// A session that is over can't go on through an open connection: node server/test/sessionEnd.js
// Only reads the database (one existing user).
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');
const { io: connect } = require('socket.io-client');
const pool = require('../db/pool');
const { createSocketServer } = require('../socket');

(async () => {
  const { rows: [user] } = await pool.query("SELECT id, username FROM users WHERE role = 'agent' LIMIT 1");
  const server = http.createServer();
  createSocketServer(server, []);
  await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
  const open = (seconds) => connect(`http://127.0.0.1:${server.address().port}`, {
    auth: { token: jwt.sign({ id: user.id, username: user.username, role: 'agent' }, process.env.JWT_SECRET, { expiresIn: seconds }) },
    transports: ['websocket'], forceNew: true,
  });
  const short = open(2);
  const long = open(8 * 3600);
  await Promise.all([short, long].map((s) => new Promise((ok, fail) => { s.on('connect', ok); s.on('connect_error', fail); })));
  await new Promise((r) => { setTimeout(r, 2500); });
  assert.strictEqual(short.connected, false, 'cut off when its session ended');
  assert.strictEqual(long.connected, true, 'a running session stays');
  const late = open(-1);
  const refused = await new Promise((ok) => { late.on('connect_error', (e) => ok(e.message)); late.on('connect', () => ok('connected')); });
  assert.strictEqual(refused, 'Invalid token');
  console.log('session end tests passed');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
