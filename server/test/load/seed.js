// Load-test data, all tagged zz_load (cleanup.js removes it): 220 agents, 120k SMS blasts, 60k calls, 200 requests.
// Run from the project folder: node server/test/load/seed.js
const root = require('path').resolve(__dirname, '../../..');
require(root + '/node_modules/dotenv').config({ path: root + '/.env' });
const pool = require(root + '/server/db/pool');
(async () => {
  const t0 = Date.now();
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const { rows: [camp] } = await c.query("INSERT INTO campaigns (name) VALUES ('zz_load campaign') RETURNING id");
    await c.query(`INSERT INTO users (username, email, password, role, full_name)
      SELECT 'zz_load_agent' || lpad(g::text, 3, '0'), 'zz_load_' || g || '@load.test', 'x-no-login', 'agent', 'Load Agent ' || g
      FROM generate_series(1, 220) g`);
    const { rows: users } = await c.query("SELECT id FROM users WHERE username LIKE 'zz\_load\_agent%' ORDER BY id");
    const ids = users.map((u) => u.id);
    await c.query('INSERT INTO campaign_agents (campaign_id, user_id) SELECT $1, unnest($2::int[])', [camp.id, ids]);
    const { rows: [sp] } = await c.query("INSERT INTO spreadsheets (name, created_by, campaign_id) VALUES ('zz_load spreadsheet', $1, $2) RETURNING id", [ids[0], camp.id]);
    const { rows: [sh] } = await c.query("INSERT INTO sheets (spreadsheet_id, name) VALUES ($1, 'Leads') RETURNING id", [sp.id]);
    // 120k blasts over the last 30 days (about 4k of them today), 1-200 numbers each.
    await c.query(`INSERT INTO sms_logs (user_id, message, total, sent, failed, skipped_dnc, skipped_invalid, stopped, created_at,
                                         campaign_id, spreadsheet_id, sheet_id, sim_number)
      SELECT u, 'Load test message ' || g, t, s, t - s, (g % 3), (g % 2), g % 50 = 0,
             CASE WHEN g <= 4000 THEN date_trunc('day', NOW()) + (random() * (NOW() - date_trunc('day', NOW())))
                  ELSE NOW() - (random() * INTERVAL '30 days') END,
             $2, CASE WHEN g % 3 = 0 THEN $3::int END, CASE WHEN g % 3 = 0 THEN $4::int END,
             (ARRAY['09171112222', '09700942849', '09918933458', '09281234567'])[1 + g % 4]
      FROM (SELECT g, ($1::int[])[1 + (g % array_length($1::int[], 1))] AS u, 1 + (random() * 199)::int AS t FROM generate_series(1, 120000) g) x,
           LATERAL (SELECT (t * (0.85 + random() * 0.15))::int AS s) y`, [ids, camp.id, sp.id, sh.id]);
    // 60k calls over the last 30 days.
    await c.query(`INSERT INTO call_logs (spreadsheet_id, sheet_id, row_index, user_id, direction, phone_number, call_state,
                                          ring_duration, talk_duration, started_at, ended_at, created_at)
      SELECT CASE WHEN g % 2 = 0 THEN $2::int END, CASE WHEN g % 2 = 0 THEN $3::int END, -1,
             ($1::int[])[1 + (g % array_length($1::int[], 1))], 'outbound', '0917' || lpad((g % 10000000)::text, 7, '0'),
             (ARRAY['completed', 'no_answer', 'busy', 'failed'])[1 + g % 4], 10, CASE WHEN g % 4 = 0 THEN 60 + g % 300 ELSE 0 END,
             t - INTERVAL '2 minutes', t, t
      FROM (SELECT g, CASE WHEN g <= 3000 THEN date_trunc('day', NOW()) + (random() * (NOW() - date_trunc('day', NOW())))
                           ELSE NOW() - (random() * INTERVAL '30 days') END AS t FROM generate_series(1, 60000) g) x`, [ids, sp.id, sh.id]);
    await c.query(`INSERT INTO sms_requests (user_id, sim_number, sim_number2, status)
      SELECT u, '09700942849', '09918933458', (ARRAY['pending', 'approved', 'rejected'])[1 + (row_number() OVER ()) % 3]
      FROM unnest($1::int[]) u LIMIT 200`, [ids]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  await pool.query('ANALYZE sms_logs; ANALYZE call_logs; ANALYZE users; ANALYZE sms_requests');
  const { rows } = await pool.query(`SELECT (SELECT count(*) FROM users WHERE username LIKE 'zz\_load%') AS users,
    (SELECT count(*) FROM sms_logs) AS sms_logs, (SELECT sum(sent) FROM sms_logs) AS sent, (SELECT sum(failed) FROM sms_logs) AS failed,
    (SELECT count(*) FROM call_logs) AS call_logs`);
  console.log(rows[0], `${((Date.now() - t0) / 1000).toFixed(1)}s`);
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
