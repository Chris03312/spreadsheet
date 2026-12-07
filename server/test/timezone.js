// The office timezone (lib/timezone.js) against the local database: node server/test/timezone.js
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
    await db.query("DELETE FROM settings WHERE key = 'timezone'");
    const { TODAY, dayStart, officeClock } = require('../lib/timezone');
    const add = async (name, role, system) => (await db.query(
      "INSERT INTO users (username, password, full_name, role, is_system_admin) VALUES ($1, 'x', $1, $2, $3) RETURNING id", [name, role, system]
    )).rows[0].id;
    await db.query('UPDATE users SET is_system_admin = false WHERE is_system_admin'); // there can be only one
    const agent = await add('zz_tz_agent', 'agent', false);
    const system = await add('zz_tz_system', 'admin', true);
    let me = { id: system, role: 'admin', username: 'zz_tz_system' };
    const app = express().use(express.json()).use((req, res, next) => { req.user = me; next(); })
      .use('/settings', require('../routes/settings')).use('/reports', require('../routes/reports'));
    server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
    const call = async (path, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, body ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
      return { status: res.status, ...(await res.json()) };
    };

    // Philippine time until someone changes it; the list has the world's timezones.
    const list = await call('/settings/timezones');
    assert.strictEqual(list.timezone, 'Asia/Manila');
    assert.ok(list.zones.length > 300 && ['Asia/Manila', 'America/New_York', 'UTC'].every((z) => list.zones.includes(z)));

    // A call saved at 2001-01-02 20:00 UTC: the 3rd in Manila, the 2nd in New York.
    await db.query(`INSERT INTO call_logs (row_index, user_id, direction, call_state, talk_duration, started_at, ended_at, created_at)
      VALUES (-1, $1, 'outbound', 'completed', 60, '2001-01-02 20:00', '2001-01-02 20:00', '2001-01-02 20:00Z'::timestamptz)`, [agent]);
    const onDay = async (d) => {
      const report = (await call(`/reports/calls?from=${d}&to=${d}`)).rows.filter((r) => r.agent === 'zz_tz_agent').length;
      const live = (await call(`/reports/live?date=${d}`)).agents.find((a) => a.user_id === agent);
      assert.strictEqual(live.calls_today, report);
      assert.strictEqual(live.last_call, report ? '2001-01-02T20:00:00.000Z' : null, 'the saved moment never moves');
      return report;
    };
    assert.deepStrictEqual([await onDay('2001-01-02'), await onDay('2001-01-03')], [0, 1]);

    assert.strictEqual((await call('/settings/timezone', { timezone: 'Mars/Base' })).status, 400);
    assert.strictEqual((await call('/settings/timezone', {})).status, 400);
    me = { id: agent, role: 'agent', username: 'zz_tz_agent' };
    assert.strictEqual((await call('/settings/timezone', { timezone: 'UTC' })).status, 403);
    assert.strictEqual((await call('/settings/timezone')).timezone, 'Asia/Manila'); // everyone reads it
    me = { id: system, role: 'admin', username: 'zz_tz_system' };
    assert.strictEqual((await call('/settings/timezone', { timezone: 'America/New_York' })).timezone, 'America/New_York');
    assert.deepStrictEqual([await onDay('2001-01-02'), await onDay('2001-01-03')], [1, 0]);

    // "Today" and its start agree with the clock, in SQL and in JS.
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      await call('/settings/timezone', { timezone: zone });
      const { rows: [r] } = await db.query(`SELECT ${TODAY}::text AS today, ${dayStart(TODAY)} AS start, NOW() AS now`);
      assert.strictEqual(r.today, officeClock(r.now, zone).toISOString().slice(0, 10));
      assert.strictEqual(officeClock(r.start, zone).toISOString(), `${r.today}T00:00:00.000Z`);
    }
    console.log('timezone tests passed');
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    if (server) server.close();
    await db.query('ROLLBACK');
    db.release();
    await pool.end();
    process.exit();
  }
})();
