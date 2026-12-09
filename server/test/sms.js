// /api/sms against the local database and a fake phone: node server/test/sms.js
// Makes its own users, campaigns and do-not-call number (prefixed zz_sms_test) and removes them.
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
const http = require('http');
const assert = require('assert');
const express = require('express');
const pool = require('../db/pool');
const noId = ({ id, ...rest }) => rest; // setup replies carry the phone's id

const PHONE_PORT = 18086;
// Phone addresses must be on the office network, so the fake phone listens on this PC's LAN address.
const LAN = Object.values(require('os').networkInterfaces()).flat()
  .find((a) => a.family === 'IPv4' && /^(10|172\.(1[6-9]|2\d|3[01])|192\.168)\./.test(a.address)).address;
const AUTH = 'Basic ' + Buffer.from('sms:secret').toString('base64');

// Fake Call Gateway SMS API.
const received = [];
let running = false;
let noSims = false; // the phone answers with an empty SIM list
const phone = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => {
    const send = (status, body) => { res.statusCode = status; res.end(body === undefined ? '' : JSON.stringify(body)); };
    if (req.headers.authorization !== AUTH) return send(401, { message: 'Wrong username or password' });
    if (req.url === '/api/v1/status') return send(200, { sims: noSims ? [] : [{ slot: 1, carrier: 'Globe', number: '09170000001', sending: true }] });
    if (req.url !== '/api/v1/messages') return send(404, { message: 'Not found' });
    if (req.method === 'GET') return send(200, { running, total: 2, handed: 1, sent: 1, failed: 0 });
    if (req.method === 'DELETE') { running = false; return send(204); }
    if (running) return send(409, { message: 'A blast is already sending. Stop it first.' });
    received.push(JSON.parse(b));
    running = true;
    return send(202, { running: true, total: 2, handed: 0, sent: 0, failed: 0 });
  });
});

// The real routes, with the logged-in user taken from a test header.
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.user = JSON.parse(req.headers['x-test-user']); next(); });
app.use('/api/sms', require('../routes/sms'));

let base;
const call = async (user, method, path, body, device) => {
  const res = await fetch(`${base}/api/sms${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-user': JSON.stringify(user), ...(device ? { 'x-sms-device': String(device) } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
};

async function main() {
  await new Promise((r) => phone.listen(PHONE_PORT, LAN, r));
  const server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const ids = { users: [], campaigns: [] };
  let dncAdded = false;
  // The series lists are replaced for the test and put back after.
  const savedSeries = (await pool.query('SELECT prefix, kind FROM sms_series')).rows;
  const DNC = '09190000099';
  try {
    const mkUser = async (name, role) => {
      const { rows } = await pool.query(
        "INSERT INTO users (username, email, password, role) VALUES ($1, $2, 'x', $3) RETURNING id, username, role", [name, `${name}@test.local`, role]);
      ids.users.push(rows[0].id);
      return rows[0];
    };
    const mkCampaign = async (name) => {
      const { rows } = await pool.query('INSERT INTO campaigns (name) VALUES ($1) RETURNING id', [name]);
      ids.campaigns.push(rows[0].id);
      return rows[0].id;
    };
    const agent = await mkUser('zz_sms_test_agent', 'agent');
    const admin = await mkUser('zz_sms_test_admin', 'admin');
    const mine = await mkCampaign('zz_sms_test MINE');
    const other = await mkCampaign('zz_sms_test OTHER');
    await pool.query('INSERT INTO campaign_agents (campaign_id, user_id) VALUES ($1, $2)', [mine, agent.id]);
    dncAdded = (await pool.query('INSERT INTO do_not_call (phone, reason) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id', [DNC, 'zz_sms_test'])).rows.length > 0;

    // ---- SIM series (admins) ----
    assert.strictEqual((await call(agent, 'PUT', '/series', { good: ['0917'] })).status, 403, 'agents cannot edit series');
    assert.strictEqual((await call(admin, 'PUT', '/series', { good: ['917'] })).status, 400, 'four digits');
    assert.strictEqual((await call(admin, 'PUT', '/series', { good: ['0917'], bad: ['0917'] })).status, 400, 'not in both');
    assert.deepStrictEqual((await call(admin, 'PUT', '/series', { good: ['0917', '0917'], bad: ['0918'] })).body, { good: ['0917'], bad: ['0918'] });

    // ---- Setup ----
    assert.deepStrictEqual((await call(agent, 'GET', '/me')).body, { id: null, url: '', username: '', hasPassword: false, sim1: '', sim2: '' });
    let r = await call(agent, 'POST', '/blast', { numbers: ['09171234567'], message: 'Hi' });
    assert.strictEqual(r.status, 400);
    assert.match(r.body.error, /Set up SMS first/);
    assert.strictEqual((await call(agent, 'PUT', '/me', { url: 'http://x/y' })).status, 400, 'a path is not a phone address');
    r = await call(agent, 'PUT', '/me', { url: '192.168.1.50' });
    assert.strictEqual(r.body.url, 'http://192.168.1.50:8086', 'default SMS port');
    assert.strictEqual((await call(agent, 'PUT', '/me', { url: `${LAN}:${PHONE_PORT}`, sim1: 'abc' })).status, 400, 'SIM number: a mobile');
    r = await call(agent, 'PUT', '/me', { url: `${LAN}:${PHONE_PORT}`, sim1: '09051234567' });
    assert.strictEqual(r.status, 200, 'an unlisted series still saves: sending checks it');
    assert.strictEqual(r.body.sim1, '09051234567');
    r = await call(agent, 'PUT', '/me', { url: `${LAN}:${PHONE_PORT}`, username: 'sms', password: 'secret', sim1: '0917 111 2222', sim2: '' });
    assert.deepStrictEqual(noId(r.body), { url: `http://${LAN}:${PHONE_PORT}`, username: 'sms', hasPassword: true, sim1: '09171112222', sim2: '' });
    const phone1 = r.body.id;
    const stored = (await pool.query('SELECT password FROM sms_devices WHERE id = $1', [phone1])).rows[0].password;
    assert.notStrictEqual(stored, 'secret', 'password is stored encrypted');

    r = await call(agent, 'POST', '/me/check', { url: `${LAN}:${PHONE_PORT}`, username: 'sms', password: 'wrong' });
    assert.strictEqual(r.status, 502);
    assert.match(r.body.error, /rejected the SMS username/);
    r = await call(agent, 'POST', '/me/check', { url: `${LAN}:${PHONE_PORT}`, username: 'sms' }); // blank = saved password
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.sims[0].number, '09170000001');
    // The SIM in the phone was changed: its number replaces the saved one.
    assert.strictEqual(r.body.saved.sim1, '09170000001');
    assert.strictEqual((await call(agent, 'GET', '/me')).body.sim1, '09170000001');
    r = await call(agent, 'POST', '/me/check', { url: `${LAN}:${PHONE_PORT}`, username: 'sms' });
    assert.strictEqual(r.body.saved, null, 'same numbers: nothing to save');
    await pool.query("UPDATE sms_devices SET sim1 = '09171112222', sim2 = '09173334444' WHERE id = $1", [phone1]);
    r = await call(agent, 'POST', '/me/check', { url: `${LAN}:${PHONE_PORT}`, username: 'sms', password: 'secret', new: true });
    assert.strictEqual(r.body.saved, null, 'adding another phone never changes a saved one');
    r = await call(agent, 'POST', '/me/check', { url: `${LAN}:${PHONE_PORT}`, username: 'sms' });
    assert.deepStrictEqual([r.body.saved.sim1, r.body.saved.sim2], ['09170000001', ''], 'the phone lists no SIM 2: cleared');
    await pool.query("UPDATE sms_devices SET sim1 = '09171112222', sim2 = NULL WHERE id = $1", [phone1]); // as the tests below expect
    for (const bad of ['127.0.0.1:8086', '8.8.8.8', 'localhost']) {
      assert.strictEqual((await call(agent, 'POST', '/me/check', { url: bad })).status, 400, `${bad}: not on the office network`);
      assert.strictEqual((await call(agent, 'PUT', '/me', { url: bad })).status, 400);
    }
    r = await call(agent, 'POST', '/me/check', { url: `${LAN}:1`, username: 'sms', password: 'secret' });
    assert.strictEqual(r.status, 502);
    assert.match(r.body.error, /Cannot reach/);
    assert.strictEqual((await call(agent, 'GET', '/status')).body.sims.length, 1);

    // ---- Gate: good series sends ----
    r = await call(agent, 'GET', '/gate');
    assert.strictEqual(r.body.ok, true);
    assert.strictEqual(r.body.kind, 'good');
    assert.deepStrictEqual((await call(agent, 'GET', '/status')).body.gate, r.body, '/status carries the same gate');

    // ---- Blast ----
    assert.strictEqual((await call(agent, 'POST', '/blast', { numbers: ['09171234567'], message: '  ' })).status, 400);
    assert.strictEqual((await call(agent, 'POST', '/blast', { numbers: ['123', 'abc'], message: 'Hi' })).status, 400);
    r = await call(agent, 'POST', '/blast', { numbers: [DNC], message: 'Hi' });
    assert.strictEqual(r.status, 400);
    assert.match(r.body.error, /do-not-call/);
    for (const bad of [2, 11, 3.5, 'x']) {
      assert.strictEqual((await call(agent, 'POST', '/blast', { numbers: ['09171234567'], message: 'Hi', delaySec: bad })).status, 400, `delay ${bad}`);
    }
    assert.strictEqual(received.length, 0, 'nothing reached the phone yet');

    r = await call(agent, 'POST', '/blast', { numbers: ['0917 123 4567', '+639181234567', '123', '09171234567', DNC], message: 'Good day!', delaySec: 10 });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.skippedDnc, 1);
    assert.strictEqual(r.body.skippedInvalid, 2, '"123" and the repeat');
    assert.deepStrictEqual(received[0], { phoneNumbers: ['09171234567', '09181234567'], message: 'Good day!', delaySec: 10 });
    r = await call(agent, 'POST', '/blast', { numbers: ['09171234567'], message: 'Again' });
    assert.strictEqual(r.status, 409, 'one blast at a time');
    assert.match(r.body.error, /already sending/);
    assert.strictEqual((await call(agent, 'GET', '/blast')).body.running, true);
    r = await call(agent, 'DELETE', '/blast');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.running, false);

    // ---- Templates ----
    r = await call(admin, 'POST', '/templates', { campaign_id: mine, name: 'Reminder', body: 'Your payment is due.' });
    assert.strictEqual(r.status, 201);
    const tpl = r.body;
    assert.strictEqual(tpl.created_by_name, 'zz_sms_test_admin');
    r = await call(admin, 'POST', '/templates', { campaign_id: 999999999, name: 'X', body: 'Y' });
    assert.strictEqual(r.status, 400, 'no such campaign');
    assert.strictEqual((await call(admin, 'POST', '/templates', { campaign_id: mine, name: '', body: 'Y' })).status, 400);
    assert.strictEqual((await call(agent, 'POST', '/templates', { campaign_id: mine, name: 'A', body: 'B' })).status, 403, 'agents cannot add');
    const otherTpl = (await pool.query("INSERT INTO sms_templates (campaign_id, name, body) VALUES ($1, 'Other', 'Not yours') RETURNING id", [other])).rows[0].id;

    r = await call(agent, 'GET', '/templates');
    assert.deepStrictEqual(r.body.campaigns.map((c) => c.id), [mine], 'agent sees only their campaign');
    assert.deepStrictEqual(r.body.templates.map((t) => t.id), [tpl.id], 'not the OTHER campaign\'s template');
    assert.strictEqual(r.body.canEdit, false);
    r = await call(admin, 'GET', '/templates');
    assert.strictEqual(r.body.canEdit, true);
    assert.ok(r.body.campaigns.some((c) => c.id === other) && r.body.templates.some((t) => t.id === otherTpl), 'admins see every campaign without being assigned');

    r = await call(admin, 'PUT', `/templates/${tpl.id}`, { campaign_id: mine, name: 'Reminder 2', body: 'Due soon.' });
    assert.strictEqual(r.body.name, 'Reminder 2');
    assert.strictEqual((await call(admin, 'PUT', `/templates/${otherTpl}`, { campaign_id: other, name: 'Other 2', body: 'B' })).body.name, 'Other 2', 'any campaign');
    assert.strictEqual((await call(agent, 'PUT', `/templates/${otherTpl}`, { campaign_id: mine, name: 'A', body: 'B' })).status, 403, 'agents cannot edit');
    assert.strictEqual((await call(admin, 'DELETE', `/templates/${otherTpl}`)).status, 204);
    assert.strictEqual((await call(admin, 'DELETE', '/templates/999999999')).status, 404);
    assert.strictEqual((await call(admin, 'DELETE', `/templates/${tpl.id}`)).status, 204);

    // Each blast is logged for Live Floor; progress polls and Stop update its counts.
    const log = (await pool.query('SELECT total, sent, failed, skipped_dnc, stopped, sim_number FROM sms_logs WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [agent.id])).rows[0];
    assert.strictEqual(log.total, 2);
    assert.strictEqual(log.skipped_dnc, 1);
    assert.strictEqual(log.stopped, true, 'stopped by DELETE /blast');
    assert.strictEqual(log.sim_number, '09171112222', 'the typed number of the sending SIM (slot 1)');

    // ---- A second phone: each tab picks one (X-Sms-Device) ----
    r = await call(agent, 'PUT', '/me', { new: true, url: `${LAN}:${PHONE_PORT}`, username: 'sms', password: 'secret', sim1: '09179990000' });
    const phone2 = r.body.id;
    assert.notStrictEqual(phone2, phone1, 'added, not replaced');
    assert.deepStrictEqual((await call(agent, 'GET', '/devices')).body.devices.map((d) => d.id), [phone1, phone2]);
    assert.strictEqual((await call(agent, 'GET', '/me', null, phone2)).body.sim1, '09179990000');
    assert.strictEqual((await call(agent, 'GET', '/me')).body.id, phone1, 'no header: the first phone');
    assert.strictEqual((await call(admin, 'GET', '/me', null, phone2)).body.id, null, "not someone else's phone");
    // Both point at the same fake phone, which is busy: sending again is refused with a clear message.
    await call(agent, 'DELETE', '/blast');
    received.length = 0;
    assert.strictEqual((await call(agent, 'POST', '/blast', { numbers: ['09171234567'], message: 'A' }, phone1)).status, 200);
    r = await call(agent, 'POST', '/blast', { numbers: ['09171234567'], message: 'B' }, phone2);
    assert.strictEqual(r.status, 409);
    assert.match(r.body.error, /already sending from this phone/);
    assert.strictEqual((await pool.query('SELECT device_id FROM sms_logs WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [agent.id])).rows[0].device_id, phone1);
    await call(agent, 'DELETE', '/blast', null, phone1);
    assert.deepStrictEqual(noId((await call(agent, 'PUT', '/me', { url: '' }, phone2)).body), { url: '', username: '', hasPassword: false, sim1: '', sim2: '' });
    assert.strictEqual((await call(agent, 'GET', '/devices')).body.devices.length, 1, 'removed only the picked phone');
    assert.strictEqual(typeof (await call(agent, 'GET', '/today')).body.total, 'number');

    // ---- The phone can't list its SIMs: the saved SIM 1 number is checked (then SIM 2) ----
    noSims = true;
    await call(agent, 'PUT', '/me', { url: `${LAN}:${PHONE_PORT}`, username: 'sms', sim1: '09181112222', sim2: '09179990000' });
    r = await call(agent, 'GET', '/gate');
    assert.deepStrictEqual([r.body.number, r.body.kind], ['09181112222', 'bad'], 'SIM 1 when the phone says nothing');
    await call(agent, 'PUT', '/me', { url: `${LAN}:${PHONE_PORT}`, username: 'sms', sim1: '', sim2: '09179990000' });
    assert.strictEqual((await call(agent, 'GET', '/gate')).body.number, '09179990000', 'SIM 2 when SIM 1 is blank');
    await call(agent, 'PUT', '/me', { url: `${LAN}:${PHONE_PORT}`, username: 'sms', sim1: '', sim2: '' });
    assert.match((await call(agent, 'GET', '/gate')).body.message, /no SIM card/, 'nothing saved, nothing listed');
    noSims = false;

    // ---- Listed series (good or bad) send without approval; only an unknown one needs it ----
    await call(agent, 'PUT', '/me', { url: `${LAN}:${PHONE_PORT}`, username: 'sms', sim1: '09181112222' });
    r = await call(agent, 'GET', '/gate');
    assert.deepStrictEqual([r.body.ok, r.body.kind], [true, 'bad'], 'bad series: no approval needed');
    assert.deepStrictEqual((await call(agent, 'GET', '/status')).body.gate, r.body, '/status carries the same gate');
    await call(agent, 'PUT', '/me', { url: `${LAN}:${PHONE_PORT}`, username: 'sms', sim1: '09051112222' });
    r = await call(agent, 'GET', '/gate');
    assert.deepStrictEqual([r.body.ok, r.body.kind, r.body.request], [false, null, null], 'unknown series: needs approval');
    r = await call(agent, 'POST', '/blast', { numbers: ['09171234567'], message: 'Hi' });
    assert.strictEqual(r.status, 403, 'unknown series without approval');
    assert.match(r.body.error, /is unknown/);
    assert.strictEqual((await call(agent, 'POST', '/requests', {})).status, 400, 'no numbers');
    r = await call(agent, 'POST', '/requests', { sim1: '09171112222' });
    assert.deepStrictEqual([r.status, r.body.request], [200, null], 'good series: nothing to approve, and not an error');
    assert.match(r.body.message, /No approval needed/);
    assert.strictEqual((await call(agent, 'POST', '/requests', { sim1: '09181112222' })).body.request, null, 'bad series: nothing to approve either');
    r = await call(agent, 'POST', '/requests', { sim1: '09051112222', sim2: '09171112222', reason: 'Promo today' });
    assert.strictEqual(r.body.request.status, 'pending');
    assert.strictEqual((await call(agent, 'POST', '/requests', { sim1: '09051112222' })).body.request.id, r.body.request.id, 'one open request covers both SIMs');
    assert.strictEqual((await call(agent, 'GET', '/requests/mine')).body.request.id, r.body.request.id);
    const reqId = r.body.request.id;
    assert.strictEqual((await call(agent, 'GET', '/requests')).status, 403, 'agents cannot list requests');
    assert.ok((await call(admin, 'GET', '/requests')).body.requests.some((x) => x.id === reqId && x.reason === 'Promo today' && x.sim_number2 === '09171112222' && x.kind1 === null && x.kind2 === 'good'));
    assert.strictEqual((await call(agent, 'POST', `/requests/${reqId}/decide`, { approve: true })).status, 403, 'agents cannot approve');
    assert.strictEqual((await call(admin, 'POST', `/requests/${reqId}/decide`, { approve: true })).body.status, 'approved');
    assert.strictEqual((await call(admin, 'POST', `/requests/${reqId}/decide`, { approve: false })).status, 409, 'decided once');
    assert.strictEqual((await call(agent, 'GET', '/gate')).body.ok, true, 'approved for today');
    assert.strictEqual((await call(agent, 'POST', '/blast', { numbers: ['09171234567'], message: 'Hi' })).status, 200, 'approved: sends');
    assert.strictEqual(running, true);
    assert.strictEqual((await pool.query('SELECT series_kind FROM sms_logs WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [agent.id])).rows[0].series_kind, 'unknown', 'the series is kept with the blast');
    assert.strictEqual((await call(agent, 'POST', `/requests/${reqId}/revoke`)).status, 403, 'agents cannot revoke');
    assert.strictEqual((await call(admin, 'POST', `/requests/${reqId}/revoke`)).body.status, 'revoked');
    assert.strictEqual(running, false, 'revoke stops the blast sending from that SIM');
    assert.strictEqual((await pool.query('SELECT stopped FROM sms_logs WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [agent.id])).rows[0].stopped, true);
    assert.strictEqual((await call(agent, 'GET', '/gate')).body.ok, false, 'revoked: blocked again');
    assert.strictEqual((await call(agent, 'POST', `/requests/${reqId}/reactivate`)).status, 403, 'agents cannot reactivate');
    assert.strictEqual((await call(admin, 'POST', `/requests/${reqId}/reactivate`)).body.status, 'approved');
    assert.strictEqual((await call(agent, 'GET', '/gate')).body.ok, true, 'reactivated: may send again');
    assert.strictEqual((await call(admin, 'POST', `/requests/${reqId}/reactivate`)).status, 409, 'already approved');
    await call(admin, 'POST', `/requests/${reqId}/revoke`);
    r = await call(agent, 'POST', '/requests', { sim1: '09051112222' });
    assert.ok(r.body.request.id !== reqId && r.body.request.status === 'pending', 'can ask again after a revoke');
    assert.strictEqual((await call(admin, 'POST', `/requests/${reqId}/reactivate`)).status, 409, 'asked again: the newer request counts');
    assert.strictEqual((await call(admin, 'GET', '/requests')).body.requests.find((x) => x.id === reqId).asked_again, true);
    await call(admin, 'POST', `/requests/${r.body.request.id}/decide`, { approve: false });
    assert.strictEqual((await call(admin, 'POST', `/requests/${r.body.request.id}/reactivate`)).body.status, 'approved', 'a rejected one too');
    await pool.query("UPDATE sms_requests SET status = 'revoked', day = CURRENT_DATE - 1 WHERE id = $1", [r.body.request.id]);
    assert.strictEqual((await call(admin, 'POST', `/requests/${r.body.request.id}/reactivate`)).status, 409, 'only today');
    await call(agent, 'PUT', '/me', { url: `${LAN}:${PHONE_PORT}`, username: 'sms', sim1: '09171112222' });

    // Blast limit: 10 per user per hour (6 above reached the limit check: the DNC-only one, the blast, the refused second blast,
    // the two-phone pair, the unknown-series one).
    for (let i = 0; i < 3; i++) assert.strictEqual((await call(agent, 'POST', '/blast', { numbers: [DNC], message: 'Hi' })).status, 400);
    r = await call(agent, 'POST', '/blast', { numbers: ['09171234567'], message: 'Hi' });
    assert.strictEqual(r.status, 429);
    assert.match(r.body.error, /Too many blasts/);

    // Removing the SMS setup clears the password too.
    assert.deepStrictEqual((await call(agent, 'PUT', '/me', { url: '' })).body, { id: null, url: '', username: '', hasPassword: false, sim1: '', sim2: '' });
    console.log('SMS endpoint tests passed');
  } finally {
    await pool.query('DELETE FROM sms_series');
    for (const r of savedSeries) await pool.query('INSERT INTO sms_series (prefix, kind) VALUES ($1, $2)', [r.prefix, r.kind]);
    if (dncAdded) await pool.query('DELETE FROM do_not_call WHERE phone = $1', [DNC]);
    if (ids.campaigns.length) await pool.query('DELETE FROM campaigns WHERE id = ANY($1)', [ids.campaigns]);
    if (ids.users.length) await pool.query('DELETE FROM sms_logs WHERE user_id = ANY($1)', [ids.users]);
    if (ids.users.length) await pool.query('DELETE FROM users WHERE id = ANY($1)', [ids.users]);
    server.close();
    phone.close();
    await pool.end();
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
