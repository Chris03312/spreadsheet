// Mock data to look at the system under a full load, in its own campaign with its own agents.
//   node scripts/mock-data.js add      220 agents, 120,000 SMS blasts, 60,000 calls, 200 SIM requests, a 5,000-row sheet
//   node scripts/mock-data.js remove   takes all of it out again
//   node scripts/mock-data.js check    small add + remove in one undone transaction: real data must not change
// The agents can't sign in, and every lead is a 0900 number (not given to anyone), so a stray click calls nobody.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const pool = require('../server/db/pool');
const { createWithSheets } = require('../server/lib/createSpreadsheet');

const CAMPAIGN = 'ZZ MOCK DATA';
const FILE = 'ZZ MOCK SPREADSHEET';
const AGENTS = "(SELECT id FROM users WHERE username ~ '^zz_mock_agent[0-9]{3}$' AND password = 'x-no-login')";
const FULL = { agents: 220, blasts: 120000, calls: 60000, requests: 200, rows: 5000 };
const SMALL = { agents: 10, blasts: 200, calls: 100, requests: 5, rows: 20 };

// Every 30th record is from today, the rest from the last 30 days.
const WHEN = `CASE WHEN g % 30 = 0 THEN date_trunc('day', NOW()) + random() * (NOW() - date_trunc('day', NOW()))
                   ELSE NOW() - random() * INTERVAL '30 days' END`;

async function add(c, n) {
  const { rows: [admin] } = await c.query('SELECT id FROM users WHERE is_system_admin ORDER BY id LIMIT 1');
  const { rows: [camp] } = await c.query('INSERT INTO campaigns (name) VALUES ($1) RETURNING id', [CAMPAIGN]);
  const { rows: users } = await c.query(
    `INSERT INTO users (username, password, role, full_name)
     SELECT 'zz_mock_agent' || lpad(g::text, 3, '0'), 'x-no-login', 'agent', 'Mock Agent ' || g FROM generate_series(1, $1::int) g RETURNING id`, [n.agents]);
  const ids = users.map((u) => u.id);
  await c.query('INSERT INTO campaign_agents (campaign_id, user_id) SELECT $1, unnest($2::int[])', [camp.id, ids]);

  const head = ['ACCOUNT NO', 'FULL NAME', 'MOBILE NUMBER', 'BALANCE', 'DUE DATE', 'DPD', 'CITY', 'STATUS', 'REMARKS', 'AGENT', 'LAST PAYMENT', 'PRODUCT'];
  const cells = head.map((value, col) => ({ row: 0, col, value }));
  for (let r = 1; r <= n.rows; r++) {
    [`MOCK-${String(r).padStart(6, '0')}`, `Mock Customer ${r}`, `0900${String(r).padStart(7, '0')}`, String(1000 + (r * 37) % 90000), `12/${String(1 + r % 28).padStart(2, '0')}/2026`,
      String(r % 180), ['Manila', 'Cebu', 'Davao', 'Quezon City'][r % 4], ['NEW', 'PTP', 'RNR', 'PAID'][r % 4], `Mock remark ${r}`, `Mock Agent ${1 + r % n.agents}`, String((r * 13) % 5000), 'Mock loan',
    ].forEach((value, col) => cells.push({ row: r, col, value }));
  }
  const fileId = await createWithSheets(c, { name: FILE, description: null, createdBy: admin.id, campaignId: camp.id }, [{ name: 'Leads', cells }]);
  const { rows: [sheet] } = await c.query('SELECT id FROM sheets WHERE spreadsheet_id = $1', [fileId]);

  await c.query(
    `INSERT INTO sms_logs (user_id, message, total, sent, failed, skipped_dnc, skipped_invalid, stopped, created_at, campaign_id, spreadsheet_id, sheet_id, sim_number)
     SELECT u, 'Mock message ' || g, t, s, t - s, g % 3, g % 2, false, ${WHEN}, $2::int,
            CASE WHEN g % 3 = 0 THEN $3::int END, CASE WHEN g % 3 = 0 THEN $4::int END,
            (ARRAY['09120000001', '09630000002', '09700000003', '09910000004'])[1 + g % 4]
     FROM (SELECT g, ($1::int[])[1 + g % array_length($1::int[], 1)] AS u, 1 + (random() * 199)::int AS t FROM generate_series(1, $5::int) g) x,
          LATERAL (SELECT (t * (0.85 + random() * 0.15))::int AS s) y`, [ids, camp.id, fileId, sheet.id, n.blasts]);
  await c.query(
    `INSERT INTO call_logs (spreadsheet_id, sheet_id, row_index, user_id, direction, phone_number, call_state, ring_duration, talk_duration, started_at, ended_at, created_at)
     SELECT $2::int, $3::int, 1 + g % $5::int, ($1::int[])[1 + g % array_length($1::int[], 1)], 'outbound', '0900' || lpad((1 + g % $5::int)::text, 7, '0'),
            (ARRAY['completed', 'no_answer', 'busy', 'failed'])[1 + (g / 7) % 4], 10, CASE WHEN (g / 7) % 4 = 0 THEN 60 + g % 300 ELSE 0 END, t - INTERVAL '2 minutes', t, t
     FROM (SELECT g, ${WHEN} AS t FROM generate_series(1, $4::int) g) x`, [ids, fileId, sheet.id, n.calls, n.rows]);
  await c.query(
    `INSERT INTO sms_requests (user_id, sim_number, sim_number2, status, reason)
     SELECT u, '09700000003', '09910000004', (ARRAY['pending', 'approved', 'rejected'])[1 + i % 3], 'Mock request' FROM unnest($1::int[]) WITH ORDINALITY x(u, i) LIMIT $2`, [ids, n.requests]);
}

// A real file put in the mock campaign stops this (nothing is removed) instead of being deleted.
async function remove(c) {
  const del = async (sql, p) => (await c.query(sql, p)).rowCount;
  return {
    sms: await del(`DELETE FROM sms_logs WHERE user_id IN ${AGENTS}`),
    calls: await del(`DELETE FROM call_logs WHERE user_id IN ${AGENTS}`),
    files: await del('DELETE FROM spreadsheets WHERE name = $1 AND campaign_id IN (SELECT id FROM campaigns WHERE name = $2)', [FILE, CAMPAIGN]),
    agents: await del(`DELETE FROM users WHERE id IN ${AGENTS}`),
    campaigns: await del('DELETE FROM campaigns WHERE name = $1', [CAMPAIGN]),
  };
}

const counts = async (c) => (await c.query(`SELECT ${['users', 'campaigns', 'campaign_agents', 'spreadsheets', 'sheets', 'sms_logs', 'call_logs', 'sms_requests', 'sheet_rows']
  .map((t) => `(SELECT count(*)::int FROM ${t}) AS ${t}`).join(', ')}`)).rows[0];

(async () => {
  const mode = process.argv[2];
  if (!['add', 'remove', 'check'].includes(mode)) throw new Error('Use: node scripts/mock-data.js add | remove | check');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const before = await counts(c);
    console.log('before ', JSON.stringify(before));
    if (mode !== 'remove') await add(c, mode === 'add' ? FULL : SMALL);
    if (mode === 'check') console.log('added  ', JSON.stringify(await counts(c)));
    if (mode !== 'add') console.log('removed', JSON.stringify(await remove(c)));
    const after = await counts(c);
    console.log('after  ', JSON.stringify(after));
    if (mode === 'check') require('assert').deepStrictEqual(after, before);
    await c.query(mode === 'check' ? 'ROLLBACK' : 'COMMIT');
    if (mode !== 'check') await c.query('ANALYZE sms_logs, call_logs, users, sms_requests');
    console.log(mode === 'check' ? 'check passed, nothing was saved' : 'done');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    c.release();
    await pool.end();
  }
})().catch((err) => { console.error(`Nothing was changed: ${err.message}`); process.exit(1); });
