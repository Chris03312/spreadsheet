/**
 * The calls service in its own process (started and restarted by supervisor.js),
 * so a crash in calling never takes down spreadsheets or SMS, and the other way round.
 * It owns the live call state (softphone.js), the phones' call events and recordings
 * (/api/callgate, forwarded by the main server) and callback dialing (scheduler.js).
 * Listens on this PC only (127.0.0.1:CALL_PORT, default 5003). Call events for the
 * agent's browser go to the main server, which owns the browsers' connections.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set in .env — refusing to start.');
  process.exit(1);
}

const express = require('express');
const softphone = require('./softphone');
const { startScheduler } = require('./scheduler');
const { CALL_PORT, internalOnly, toMain } = require('./lib/internal');

softphone.setEmitter((room, event, payload) => {
  toMain('/internal/emit', { room, event, payload })
    .catch((err) => console.warn(`[Calls] could not tell the browser (${event}): ${err.message}`));
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' })); // recordings are audio, streamed by their route untouched
app.use('/api/callgate', require('./routes/callgate-webhook'));

// The main server's requests (browsers' Call / End Call, admin switches, Live Floor).
const internal = express.Router();
internal.use(internalOnly);
const run = (fn) => async (req, res) => {
  try {
    res.json(await fn(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};
internal.post('/dial', run((b) => softphone.originateCall(b.phoneNumber, {
  spreadsheetId: b.spreadsheetId, sheetId: b.sheetId, rowIndex: b.rowIndex, userId: Number(b.userId),
})));
internal.post('/hangup', run(async (b) => { await softphone.hangupCall(null, Number(b.userId)); return { ok: true }; }));
internal.post('/hangup-all', run(async () => { await softphone.hangupAll(); return { ok: true }; }));
internal.get('/active', (req, res) => res.json(softphone.getActiveCalls()));
app.use('/internal', internal);
app.get('/health', (req, res) => res.json({ ok: true }));

app.listen(CALL_PORT, '127.0.0.1', () => {
  console.log(`Calls service on 127.0.0.1:${CALL_PORT}`);
  // BACKGROUND_TASKS=off for a second copy (load tests), so callbacks are never dialed twice.
  if (process.env.BACKGROUND_TASKS !== 'off') startScheduler();
});
