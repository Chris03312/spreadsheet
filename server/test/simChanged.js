// A SIM changed on a phone reaches everyone using that phone: node server/test/simChanged.js
// Everything runs in one transaction that is rolled back, so nothing is saved.
const assert = require('assert');
const express = require('express');
const pool = require('../db/pool');

(async () => {
  const db = await pool.connect();
  let server;
  try {
    await db.query('BEGIN');
    pool.query = (...args) => db.query(...args);
    const add = async (name, url) => (await db.query(
      "INSERT INTO users (username, password, full_name, role, callgate_url, callgate_hook_token) VALUES ($1::varchar, 'x', $1::varchar, 'agent', $2, md5($1::varchar)) RETURNING id, callgate_hook_token AS token", [name, url]
    )).rows[0];
    const owner = await add('zz_sim_owner', 'http://10.255.0.1:8084');
    const shares = await add('zz_sim_shares', 'http://10.255.0.1:8084');
    const smsOnly = await add('zz_sim_sms', null);
    const near = await add('zz_sim_near', 'http://10.255.0.10:8084'); // starts with the same digits
    const { rows: devs } = await db.query("INSERT INTO sms_devices (user_id, url) VALUES ($1, 'http://10.255.0.1:8086'), ($2, 'http://10.255.0.10:8086') RETURNING id", [smsOnly.id, near.id]);

    const told = [];
    require('../softphone').setEmitter((room, event, payload) => told.push(`${room} ${event}${payload.devices ? ` ${payload.devices}` : ''}`));
    const app = express().use(express.json()).use(require('../routes/callgate-webhook'));
    server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
    const post = async (token, event = 'sim:changed') => (await fetch(`http://127.0.0.1:${server.address().port}/webhook/${token}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event, payload: {} }),
    })).status;

    assert.strictEqual(await post('0'.repeat(32)), 404, 'unknown token');
    assert.deepStrictEqual(told, []);
    assert.strictEqual(await post(owner.token), 204);
    assert.deepStrictEqual(told.sort(), [owner, shares, smsOnly].map((u) => `call:user:${u.id} call:sim-changed`).sort());

    // The SMS blast moved: only those sending SMS from that phone, with which of their phones it is.
    told.length = 0;
    assert.strictEqual(await post(owner.token, 'sms:progress'), 204);
    assert.deepStrictEqual(told, [`call:user:${smsOnly.id} call:sms-progress ${devs[0].id}`]);
    console.log('sim changed and sms progress tests passed');
  } finally {
    await db.query('ROLLBACK');
    db.release();
    if (server) server.close();
    await pool.end();
  }
})().catch((err) => { console.error(err); process.exit(1); });
