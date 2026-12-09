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
let simOnPhone; // undefined: an app from before it reported the call SIM
let android = '9';
let phoneInCall = false; // what the fake phone reports on GET /status
const srv = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => {
    const authed = req.headers.authorization === 'Basic ' + Buffer.from('u:p').toString('base64');
    if (req.url === '/api/v1/status') {
      res.statusCode = authed ? 200 : 401;
      return res.end(JSON.stringify({ inCall: phoneInCall, recordingReady: true, callSim: simOnPhone, android }));
    }
    seen.push([req.method, req.url, req.headers.authorization, b]);
    if (authed && req.url === '/api/v1/calls') phoneInCall = req.method === 'POST';
    res.statusCode = authed ? (req.method === 'DELETE' ? 204 : 200) : 401;
    res.end(req.method === 'GET' ? '[]' : '');
  });
});

srv.listen(18084, async () => {
  const softphone = require(path.join(__dirname, '..', 'softphone'));
  const { checkCallgate, callSim } = require(path.join(__dirname, '..', 'lib', 'callgate'));

  await checkCallgate(phones[1]);
  assert.deepStrictEqual(seen.shift().slice(0, 2), ['GET', '/api/v1/webhooks']);
  await assert.rejects(checkCallgate({ ...phones[1], password: 'bad' }), /rejected the username/);
  await assert.rejects(checkCallgate({ url: 'http://127.0.0.1:1' }), /Cannot reach/);
  seen.length = 0;

  assert.strictEqual(await callSim(phones[1]), undefined);
  simOnPhone = null;
  assert.strictEqual(await callSim(phones[1]), null, 'Android asks for each call');
  android = '4.4.2';
  assert.deepStrictEqual(await callSim(phones[1]), { isDefault: true }, 'KitKat cannot tell');
  android = '10';
  assert.strictEqual(await callSim(phones[1]), null);
  simOnPhone = { slot: 2, carrier: 'TNT', number: '' };
  assert.deepStrictEqual(await callSim(phones[1]), simOnPhone);

  const info = await softphone.originateCall('+639171234567', { userId: 1 });
  assert.deepStrictEqual(seen[0], ['POST', '/api/v1/calls', 'Basic ' + Buffer.from('u:p').toString('base64'), '{"call":{"phoneNumber":"+639171234567"}}'], 'dialed as typed');
  assert.ok(softphone.isUserBusy(1));
  assert.ok(!softphone.isUserBusy(2), 'each agent has their own phone');
  await assert.rejects(softphone.originateCall('09171234567', { userId: 1 }), /already on a call/, 'phone really on a call: blocked');
  await assert.rejects(softphone.originateCall('09171234567', { userId: 2 }), /Set up your phone/, 'no phone: refused');

  await softphone.hangupCall(null, 2); // another agent's line: nothing to do
  assert.strictEqual(seen.length, 1, 'another agent cannot hang up the call');
  await softphone.hangupCall(info.channelId, 1);
  assert.strictEqual(seen[1][0], 'DELETE');
  assert.ok(!softphone.isUserBusy(1));

  // Server lost the call (restarted mid-call): End Call still hangs up the phone.
  seen.length = 0;
  await softphone.hangupCall(null, 1);
  assert.deepStrictEqual(seen.map((s) => s[0]), ['DELETE'], 'End Call with no known call still tells the phone');

  // Hung up on the phone (either side): its call:ended webhook ends the softphone call.
  await softphone.originateCall('09171234567', { userId: 1 });
  softphone.callgateEvent(2, 'call:ended');
  assert.ok(softphone.isUserBusy(1), "another agent's hang-up doesn't end this call");
  softphone.callgateEvent(1, 'call:ended');
  assert.ok(!softphone.isUserBusy(1), 'call:ended webhook ended the call');
  softphone.callgateEvent(1, 'call:ended'); // a late webhook after End Call is harmless

  // A lost "call ended" leaves a stale call on the server; the phone is idle,
  // so the next dial clears it and goes out instead of "already on a call".
  await softphone.originateCall('09171234567', { userId: 1 });
  phoneInCall = false; // the call ended on the phone, but its event never arrived
  seen.length = 0;
  await softphone.originateCall('09181112222', { userId: 1 });
  assert.strictEqual(seen.filter((s) => s[0] === 'POST' && s[1] === '/api/v1/calls').length, 1, 'stale call cleared, new call placed');
  await softphone.hangupCall(null, 1);

  // Any number is passed to the carrier (it announces wrong numbers itself).
  seen.length = 0;
  await softphone.originateCall('+1 (555) 123-4567', { userId: 1 });
  assert.ok(seen.some((s) => s[1] === '/api/v1/calls' && s[3] === '{"call":{"phoneNumber":"+15551234567"}}'), 'non-PH number dialed as typed');
  await softphone.hangupCall(null, 1);
  // On the do-not-call list (the fake DB finds a row for it): refused however it is typed.
  phones['09170000000'] = {};
  seen.length = 0;
  for (const n of ['09170000000', '639170000000', '+639170000000', '+63 917 000 0000', '9170000000']) {
    await assert.rejects(softphone.originateCall(n, { userId: 1 }), /do-not-call/, n);
  }
  assert.strictEqual(seen.length, 0, 'the phone is never told to call it');
  await assert.rejects(softphone.originateCall('abc', { userId: 1 }), /Enter a number/, 'nothing dialable');

  console.log('ok');
  srv.closeAllConnections();
  srv.close();
});
