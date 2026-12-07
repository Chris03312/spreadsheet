// CallGate (github.com/call-gate-app/android-app): the agent's own Android phone
// with a SIM places the call. Each agent sets the phone's address and login
// (from the app's Settings -> Server) in the softphone; it's stored on their user row.
// The voice stays on that phone — nothing goes through the browser or Asterisk.
const pool = require('../db/pool');
const { decryptSecret } = require('./crypto');

// The agent's phone ({ url, user, password, hookToken, agent }), or null when they haven't set one.
// `agent` is the name the phone shows as "connected to".
async function getCallgate(userId) {
  if (!userId) return null;
  const { rows } = await pool.query(
    `SELECT callgate_url AS url, callgate_user AS user, callgate_password AS password, callgate_hook_token AS "hookToken",
            COALESCE(NULLIF(full_name, ''), username) AS agent
     FROM users WHERE id = $1`,
    [userId]
  );
  if (!rows[0] || !rows[0].url) return null;
  return { ...rows[0], password: decryptSecret(rows[0].password) };
}

// POST /calls starts a call ({ call: { phoneNumber } }), DELETE /calls ends the active one.
async function callgate(phone, method, body, path = '/calls') {
  let res;
  try {
    res = await fetch(`${phone.url}/api/v1${path}`, {
      method,
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${phone.user || ''}:${phone.password || ''}`).toString('base64'),
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    throw new Error(`Cannot reach your phone at ${phone.url}. Is the Call Gateway app open, and is the phone on the office Wi-Fi?`);
  }
  if (method === 'DELETE' && res.status === 404) return res; // no active call: already ended on the phone
  if (res.status === 401) throw new Error('Your phone rejected the username/password. Use the ones shown in the Call Gateway app.');
  if (!res.ok) throw new Error(`Your phone answered with an error (HTTP ${res.status}).`);
  return res;
}

// Base address the phones post call events (and, with our Call Gateway app, recordings) to:
// CALLGATE_WEBHOOK_URL in .env. Our app (gateway-app/) accepts plain http on the office
// network, e.g. http://192.168.1.45:5000. The original CallGate app only accepts https://
// with a certificate Android trusts (not self-signed).
const webhookBase = (process.env.CALLGATE_WEBHOOK_URL || '').replace(/\/+$/, '');

const CALL_EVENTS = ['call:ringing', 'call:started', 'call:ended'];

// Has the phone post ringing/answered/ended events to this agent's webhook URL.
// Fixed ids make saving again replace each webhook instead of adding duplicates.
async function registerCallgateWebhooks(phone, hookToken, events = CALL_EVENTS) {
  if (!webhookBase) throw new Error('Call events are off: CALLGATE_WEBHOOK_URL is not set on the server.');
  const results = await Promise.all(events.map(async (event) => {
    let res;
    try {
      res = await fetch(`${phone.url}/api/v1/webhooks`, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${phone.user || ''}:${phone.password || ''}`).toString('base64'),
          'Content-Type': 'application/json',
        },
        // `agent`: shown in the Call Gateway app as who the phone is connected to.
        body: JSON.stringify({ id: `callcenter-${event}`, event, url: `${webhookBase}/api/callgate/webhook/${hookToken}`, agent: phone.agent || '' }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (err) {
      return { event, ok: false, error: `Cannot reach your phone at ${phone.url}.` };
    }
    if (res.ok) return { event, ok: true };
    if (res.status === 401) return { event, ok: false, error: 'Your phone rejected the username/password. Use the ones shown in the Call Gateway app.' };
    const data = await res.json().catch(() => ({}));
    return { event, ok: false, error: data.message || `HTTP ${res.status}` };
  }));
  const failed = results.filter((r) => !r.ok);
  if (failed.length === results.length) throw new Error(failed[0].error || 'The phone refused the call webhooks.');
  return results;
}

// Backwards-compatible single-event registration (used only by older callers).
const registerCallgateWebhook = (phone, hookToken, event = 'call:ended') =>
  registerCallgateWebhooks(phone, hookToken, [event]);

// Reachable + login accepted: listing webhooks needs auth and changes nothing on the phone.
// Our Call Gateway app also reports whether it can record (GET /status); the
// original CallGate app has no such endpoint, so recording is then unknown (null).
async function checkCallgate(phone) {
  await callgate(phone, 'GET', null, '/webhooks');
  try {
    const status = await (await callgate(phone, 'GET', null, '/status')).json();
    return { gatewayApp: true, recordingReady: !!status.recordingReady, android: status.android || null };
  } catch (err) {
    return { gatewayApp: false, recordingReady: null, android: null };
  }
}

// The SIM the agent's phone calls from: { slot, carrier, number }, null when Android asks for
// each call, undefined when the app is too old to say. Android before 5.1 can't tell apps its SIMs
// and always calls from the phone's default one: { isDefault: true }.
async function callSim(phone) {
  const { callSim: sim, android } = await (await callgate(phone, 'GET', null, '/status')).json();
  return sim === null && parseFloat(android) < 5.1 ? { isDefault: true } : sim;
}

// Gateway phones sit on the office network: only private IPv4 addresses, so the
// server can't be pointed at itself (127.x) or at the internet through "Check device".
const PRIVATE_IPV4 = /^(10\.\d+|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/;

// "192.168.1.50" or "http://192.168.1.50:8084" -> "http://192.168.1.50:8084" (defaultPort when none).
// null when blank (setting removed), false when it isn't a phone address on the office network.
function cleanPhoneUrl(raw, defaultPort) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `http://${s}`);
    if (u.username || u.password || u.pathname !== '/' || u.search || !PRIVATE_IPV4.test(u.hostname)) return false;
    return `${u.protocol}//${u.hostname}:${u.port || defaultPort}`;
  } catch (e) {
    return false;
  }
}

module.exports = { cleanPhoneUrl, getCallgate, callgate, checkCallgate, callSim, registerCallgateWebhook, registerCallgateWebhooks, CALL_EVENTS };
