// CallGate dial/hangup/check against a fake phone (no database): node server/test/callgate.js
const http = require('http');
const path = require('path');
const assert = require('assert');

// Fake DB: user 1 has a CallGate phone, user 2 doesn't.
const phones = { 1: { url: 'http://127.0.0.1:18084', user: 'u', password: 'p' } };
require.cache[require.resolve('../db/pool')] = {
  exports: { query: async (sql, [id]) => ({ rows: phones[id] ? [phones[id]] : [] }) },
};

const seen = [];
const srv = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => {
    seen.push([req.method, req.url, req.headers.authorization, b]);
    res.statusCode = req.headers.authorization === 'Basic ' + Buffer.from('u:p').toString('base64')
      ? (req.method === 'DELETE' ? 204 : 200) : 401;
    res.end(req.method === 'GET' ? '[]' : '');
  });
});

srv.listen(18084, async () => {
  const softphone = require(path.join(__dirname, '..', 'softphone'));
  const { checkCallgate } = require(path.join(__dirname, '..', 'lib', 'callgate'));

  await checkCallgate(phones[1]);
  assert.deepStrictEqual(seen.shift().slice(0, 2), ['GET', '/api/v1/webhooks']);
  await assert.rejects(checkCallgate({ ...phones[1], password: 'bad' }), /rejected the username/);
  await assert.rejects(checkCallgate({ url: 'http://127.0.0.1:1' }), /Cannot reach/);
  seen.length = 0;

  const info = await softphone.originateCall('+639171234567', { userId: 1 });
  assert.deepStrictEqual(seen[0], ['POST', '/api/v1/calls', 'Basic ' + Buffer.from('u:p').toString('base64'), '{"call":{"phoneNumber":"09171234567"}}']);
  assert.ok(softphone.isUserBusy(1));
  assert.ok(!softphone.isUserBusy(2), 'each agent has their own phone');
  await assert.rejects(softphone.originateCall('09171234567', { userId: 1 }), /already on a call/);
  await assert.rejects(softphone.originateCall('09171234567', { userId: 2 }), /Set up your phone/, 'no phone: refused');

  await softphone.hangupCall(null, 2); // another agent's line: nothing to do
  assert.strictEqual(seen.length, 1, 'another agent cannot hang up the call');
  await softphone.hangupCall(info.channelId, 1);
  assert.strictEqual(seen[1][0], 'DELETE');
  assert.ok(!softphone.isUserBusy(1));

  // Hung up on the phone (either side): its call:ended webhook ends the softphone call.
  await softphone.originateCall('09171234567', { userId: 1 });
  softphone.endCallgateCall(2);
  assert.ok(softphone.isUserBusy(1), "another agent's hang-up doesn't end this call");
  softphone.endCallgateCall(1);
  assert.ok(!softphone.isUserBusy(1), 'call:ended webhook ended the call');
  softphone.endCallgateCall(1); // a late webhook after End Call is harmless

  console.log('ok');
  srv.closeAllConnections();
  srv.close();
});
