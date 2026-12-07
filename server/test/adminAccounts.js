// Only the System Administrator adds, changes and deletes admins: node server/test/adminAccounts.js
// Runs on the local database in one transaction that is rolled back, so nothing is saved.
const assert = require('assert');
const express = require('express');
const jwt = require('jsonwebtoken');
const pool = require('../db/pool');

(async () => {
  const db = await pool.connect();
  let server;
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL idle_in_transaction_session_timeout = '20s'");
    pool.query = (...args) => db.query(...args);
    await db.query('UPDATE users SET is_system_admin = false WHERE is_system_admin'); // at most one; undone by the rollback
    const add = async (name, role, system = false) => (await db.query(
      "INSERT INTO users (username, password, role, is_system_admin) VALUES ($1, 'x', $2, $3) RETURNING id, username, role", [`zz_${name}`, role, system]
    )).rows[0];
    const system = await add('system', 'admin', true);
    const admin = await add('admin', 'admin');
    const other = await add('other', 'admin');
    const agent = await add('agent', 'agent');

    const app = express().use(express.json(), require('../routes/auth'));
    server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
    const call = async (as, method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt.sign(as, process.env.JWT_SECRET, { expiresIn: 60 })}` },
        body: body && JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    const status = async (...args) => (await call(...args)).status;
    const newUser = (name, role) => ({ username: `zz_${name}`, full_name: 'ZZ Test', password: 'secret123', role });

    // A regular admin: agents only.
    assert.strictEqual(await status(admin, 'POST', '/admin/create-user', newUser('new1', 'admin')), 403);
    const imported = await call(admin, 'POST', '/admin/import-users', { users: [newUser('new2', 'admin')] });
    assert.strictEqual(imported.data.created.length, 0);
    assert.match(imported.data.skipped[0].reason, /Only the System Administrator/);
    assert.strictEqual(await status(admin, 'PUT', `/users/${agent.id}`, { role: 'admin' }), 403);
    assert.strictEqual(await status(admin, 'DELETE', `/users/${other.id}`), 403);
    assert.strictEqual(await status(admin, 'DELETE', `/users/${system.id}`), 403);
    assert.strictEqual(await status(admin, 'POST', '/admin/create-user', newUser('new3', 'agent')), 201);
    assert.strictEqual(await status(agent, 'POST', '/admin/create-user', newUser('new4', 'agent')), 403);

    // The System Administrator: admins too, but never their own account.
    const made = await call(system, 'POST', '/admin/create-user', newUser('new5', 'admin'));
    assert.strictEqual(made.status, 201);
    assert.strictEqual(await status(system, 'DELETE', `/users/${made.data.id}`), 200);
    assert.strictEqual(await status(system, 'DELETE', `/users/${other.id}`), 200);
    assert.strictEqual(await status(system, 'DELETE', `/users/${system.id}`), 400);
    console.log('Admin account tests passed');
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    if (server) server.close();
    await db.query('ROLLBACK').catch(() => {});
    db.release();
    await pool.end();
  }
})();
