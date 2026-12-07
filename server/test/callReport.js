// Call days and times (reports /calls and /live, call history) against the local database: node server/test/callReport.js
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
    const id = async (sql, params) => (await db.query(`${sql} RETURNING id`, params)).rows[0].id;
    const user = await id("INSERT INTO users (username, password, full_name, role) VALUES ('zz_call_test', 'x', 'ZZ Call Test', 'agent')");
    const campaign = await id("INSERT INTO campaigns (name) VALUES ('zz_call_test')");
    const sheet = await id("INSERT INTO spreadsheets (name, campaign_id) VALUES ('zz_call_test', $1)", [campaign]);
    const log = (at, state, talk, spreadsheet) => db.query(
      `INSERT INTO call_logs (spreadsheet_id, row_index, user_id, direction, call_state, talk_duration, started_at, ended_at, created_at)
       VALUES ($1, -1, $2, 'outbound', $3, $4, $5::timestamp - interval '8 hours', $5::timestamp - interval '8 hours', $5)`,
      [spreadsheet, user, state, talk, at]
    );
    await log('2001-01-02 00:30', 'completed', 60, sheet); // ended_at (UTC) is still the day before
    await log('2001-01-02 23:59', 'no_answer', 0, sheet);
    await log('2001-01-02 12:00', 'completed', 30, null); // dialed outside any spreadsheet
    await log('2001-01-03 00:00', 'busy', 0, sheet);

    const app = express()
      .use((req, res, next) => { req.user = { id: user, role: 'admin' }; next(); })
      .use('/sheets', require('../routes/calls'))
      .use(require('../routes/reports'));
    server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
    const get = async (qs) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/calls?${qs}`);
      assert.strictEqual(res.status, 200);
      return (await res.json()).rows.filter((r) => r.agent === 'ZZ Call Test');
    };
    const row = (calls, answered, talk) => [{ agent: 'ZZ Call Test', calls, answered, talk }];
    assert.deepStrictEqual(await get('from=2001-01-02&to=2001-01-02'), row(3, 2, 90));
    assert.deepStrictEqual(await get(`from=2001-01-02&to=2001-01-02&campaignId=${campaign}`), row(2, 1, 60));
    assert.deepStrictEqual(await get('from=2001-01-03&to=2001-01-03'), row(1, 0, 0));
    assert.deepStrictEqual(await get(''), row(4, 2, 90));
    assert.deepStrictEqual(await get('from=2001-01-04'), []);

    const base = `http://127.0.0.1:${server.address().port}`;
    const live = async (date) => (await (await fetch(`${base}/live?date=${date}`)).json()).agents.find((a) => a.user_id === user);
    const day = await live('2001-01-02');
    assert.strictEqual(day.calls_today, 3);
    assert.strictEqual(new Date(day.last_call).getTime(), new Date('2001-01-02T23:59').getTime());
    assert.strictEqual((await live('2001-01-01')).calls_today, 0);

    const { rows: [utc] } = await db.query("SELECT to_char(MAX(started_at), 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS t FROM call_logs WHERE spreadsheet_id = $1", [sheet]);
    const history = await (await fetch(`${base}/sheets/${sheet}/call-logs`)).json();
    assert.strictEqual(new Date(history[0].started_at).getTime(), new Date(utc.t).getTime());
    console.log('Call report tests passed');
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    if (server) server.close();
    await db.query('ROLLBACK');
    db.release();
    await pool.end();
  }
})();
