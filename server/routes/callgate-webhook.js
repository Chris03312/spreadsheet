// Call events posted by agents' CallGate phones (registered on save and before
// every dial). No login: the phone proves which agent it belongs to with the
// secret token in the URL.
// Body: { deviceId, event: 'call:ringing'|'call:started'|'call:ended', id,
//         payload: { phoneNumber }, webhookId }
const express = require('express');
const pool = require('../db/pool');
const { callgateEvent } = require('../softphone');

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
    res.status(204).end();
  } catch (err) {
    console.error('CallGate webhook error:', err);
    res.status(500).end();
  }
});

module.exports = router;
