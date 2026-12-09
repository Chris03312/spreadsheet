// Call events posted by agents' CallGate phones (registered on save and before
// every dial). No login: the phone proves which agent it belongs to with the
// secret token in the URL.
// Body: { deviceId, event: 'call:ringing'|'call:started'|'call:ended'|'sim:changed'|'sms:progress', id,
//         payload: { phoneNumber }, webhookId }
const express = require('express');
const pool = require('../db/pool');
const { callgateEvent, simChanged, smsProgress } = require('../softphone');
const { storeRecording } = require('../lib/recordings');

const router = express.Router();
const EVENTS = new Set(['call:ringing', 'call:started', 'call:ended']);

router.post('/webhook/:token', async (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[a-f0-9]{32}$/.test(token)) return res.status(404).end();
  try {
    const { rows } = await pool.query('SELECT id FROM users WHERE callgate_hook_token = $1', [token]);
    if (!rows.length) return res.status(404).end();
    const event = req.body && req.body.event;
    if (EVENTS.has(event)) callgateEvent(rows[0].id, event, (req.body && req.body.payload) || {});
    if (event === 'sim:changed') await simChanged(rows[0].id);
    if (event === 'sms:progress') await smsProgress(rows[0].id);
    res.status(204).end();
  } catch (err) {
    console.error('CallGate webhook error:', err);
    res.status(500).end();
  }
});

// A finished call recording from the agent's gateway phone (gateway-app/).
// Body: the .m4a file. Headers: X-Phone-Number, X-Direction, X-Started-At
// (ISO time the call connected), X-Duration-Sec. Same secret token as above.
// The body is streamed straight to disk, never held in memory.
router.post('/recording/:token', async (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[a-f0-9]{32}$/.test(token)) return res.status(404).end();
  try {
    const { rows } = await pool.query('SELECT id FROM users WHERE callgate_hook_token = $1', [token]);
    if (!rows.length) return res.status(404).end();
    const started = new Date(req.get('X-Started-At') || '');
    const direction = req.get('X-Direction');
    const { recording, callLogId } = await storeRecording(rows[0].id, req, {
      phoneNumber: String(req.get('X-Phone-Number') || '').slice(0, 50),
      direction: ['inbound', 'outbound'].includes(direction) ? direction : null,
      startedAt: Number.isNaN(started.getTime()) ? new Date() : started,
      durationSec: Math.max(0, parseInt(req.get('X-Duration-Sec'), 10) || 0),
    });
    res.status(201).json({ id: recording.id, linked: !!callLogId });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('Recording upload error:', err);
    res.status(500).json({ error: 'Could not save the recording.' });
  }
});

module.exports = router;
