const express = require('express');
const net = require('net');
const { URL } = require('url');
const { authenticate, requireRole } = require('../middleware/auth');
const { getAsteriskConfig } = require('../lib/settings');

const router = express.Router();

router.use(authenticate, requireRole('admin'));

// Raw HTTP/1.0 request over a TCP socket.
// The GoIP web server emits non-standard response lines that Node's built-in
// `http` parser rejects ("Missing expected CR after response line"), so we
// write the request and split the response ourselves.
function rawRequest(host, port, head, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, host);
    let data = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('GOIP request timed out'));
    }, timeoutMs);

    sock.on('connect', () => {
      sock.write(head);
      if (payload) sock.write(payload);
    });
    sock.on('data', (chunk) => { data += chunk.toString('latin1'); });
    sock.on('end', () => {
      clearTimeout(timer);
      const headerEnd = data.indexOf('\r\n\r\n');
      const splitAt = headerEnd >= 0 ? headerEnd + 4 : data.lastIndexOf('\n') + 1;
      const headBlock = splitAt > 0 ? data.slice(0, splitAt) : data;
      const statusMatch = /^HTTP\/[\d.]+\s+(\d{3})/i.exec(headBlock);
      resolve({
        status: statusMatch ? parseInt(statusMatch[1], 10) : 0,
        body: splitAt > 0 ? data.slice(splitAt) : data,
        raw: data,
      });
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function authHeader(user, pass) {
  return user && pass ? `Authorization: Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}\r\n` : '';
}

function rawGet(host, port, path, user, pass, timeoutMs = 8000) {
  const head = `GET ${path} HTTP/1.0\r\nHost: ${host}\r\n${authHeader(user, pass)}Connection: close\r\n\r\n`;
  return rawRequest(host, port, head, null, timeoutMs);
}

function rawPost(host, port, path, user, pass, body, timeoutMs = 10000) {
  const payload = Buffer.from(body || '', 'latin1');
  const head = `POST ${path} HTTP/1.0\r\nHost: ${host}\r\n${authHeader(user, pass)}`
    + 'Content-Type: application/x-www-form-urlencoded\r\n'
    + `Content-Length: ${payload.length}\r\nConnection: close\r\n\r\n`;
  return rawRequest(host, port, head, payload, timeoutMs);
}

function formUrlEncode(fields) {
  return Object.entries(fields)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v ?? ''))}`)
    .join('&');
}

// Pull the text inside an id="..." cell: <td ... id="l1_gsm_sim">Y</td>
function cellToText(cellHtml) {
  const m = /<td[^>]*>(?:\s*&nbsp;\s*)?(.*?)<\/td>/is.exec(cellHtml || '');
  if (!m) return '';
  let text = m[1]
    .replace(/<[^>]*>/g, '') // strip tags (e.g. <font color="#FF0000">)
    .replace(/&nbsp;/g, ' ')
    .trim();
  return text;
}

function parseStatus(body) {
  // Slots are reported as l1..lN. Find the highest slot present so we don't assume a fixed count.
  let maxSlot = 0;
  const slotRe = /<\s*t[hd][^>]*id="l(\d+)_module_status_gsm"/g;
  let s;
  while ((s = slotRe.exec(body))) maxSlot = Math.max(maxSlot, parseInt(s[1], 10) || 0);

  const slots = [];
  for (let i = 1; i <= maxSlot; i++) {
    const cell = (id) => {
      const re = new RegExp(`<\\s*t[hd][^>]*id="${id}"[^>]*>(.*?)</t[hd]>`, 'is');
      const m = re.exec(body);
      return m ? cellToText(m[0]) : '';
    };

    const module = cell(`l${i}_module_status`);
    const sim = cell(`l${i}_gsm_sim`);
    const gsmReg = cell(`l${i}_gsm_status`);
    const voip = cell(`l${i}_status_line`);
    const state = cell(`l${i}_line_state`);
    const rssi = cell(`l${i}_gsm_signal`);
    const operator = cell(`l${i}_gsm_cur_oper`);
    const remain = cell(`l${i}_sim_remain`);

    // A row is present if any slot field exists.
    const present = module || sim || gsmReg || voip || state || rssi || operator || remain;
    if (!present) continue;

    slots.push({
      slot: i,
      module: normalizeYes(module),
      sim: normalizeYes(sim),
      gsmRegistered: normalizeYes(gsmReg),
      voip: normalizeYes(voip),
      state: state || 'UNKNOWN',
      rssi: toNumber(rssi),
      operator: operator || '',
      remaining: remain || '',
      ok: normalizeYes(sim) === 'YES' && normalizeYes(gsmReg) === 'YES',
    });
  }

  return slots;
}

function normalizeYes(v) {
  const t = String(v || '').trim().toUpperCase();
  if (t.startsWith('Y')) return 'YES';
  if (t.startsWith('N')) return 'NO';
  return t || 'UNKNOWN';
}

function toNumber(v) {
  const n = parseInt(String(v || '').replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
}


// Query a single GOIP gateway and return its parsed status.
async function queryGateway({ host, port, user, pass }) {
  const { status, body } = await rawGet(host, port, '/default/en_US/status.html', user, pass);
  if (status === 401 || status === 403) {
    throw new Error('Authentication failed with the configured GOIP web credentials.');
  }
  if (status !== 200) {
    throw new Error(`GOIP returned HTTP ${status}.`);
  }
  const slots = parseStatus(body);
  if (slots.length === 0) {
    throw new Error('Authentication failed — GOIP returned a login page or no status data.');
  }
  return {
    gateway: { host, port, available: true },
    totalSlots: slots.length,
    readySlots: slots.filter((s) => s.ok).length,
    updatedAt: new Date().toISOString(),
    error: null,
    slots,
  };
}

// Enabled gateways from Call Settings, as { host, port, user, pass }.
// The "ip" field may include a port ("10.0.0.5:8080"); the web UI defaults to 80.
async function configuredGateways() {
  const { goips } = await getAsteriskConfig();
  return goips
    .filter((g) => g.enabled && g.ip)
    .map((g) => {
      const [host, port] = g.ip.split(':');
      return { host, port: parseInt(port, 10) || 80, user: g.webUser, pass: g.webPassword };
    });
}

// POST /api/goip/status — live per-slot SIM status of every enabled gateway.
router.post('/', async (req, res) => {
  const gateways = await configuredGateways();
  if (gateways.length === 0) {
    return res.status(400).json({ error: 'No enabled GOIP gateways in Call Settings.' });
  }
  const results = await Promise.all(
    gateways.map(async (g) => {
      try {
        return { ...(await queryGateway(g)), key: g.host };
      } catch (err) {
        return {
          key: g.host,
          gateway: { host: g.host, port: g.port, available: false },
          totalSlots: 0,
          readySlots: 0,
          updatedAt: new Date().toISOString(),
          error: err.message,
          slots: [],
        };
      }
    })
  );
  res.json({ updatedAt: new Date().toISOString(), gateways: results });
});

// ---- SMS (any signed-in agent) ---------------------------------------------
// Sent through the first enabled gateway in Call Settings, never one the browser picks.
const smsRouter = express.Router();
smsRouter.use(authenticate);

// POST /api/goip/sms  Body: { to, message }
smsRouter.post('/', async (req, res) => {
  const dest = String(req.body.to || '').replace(/[^\d+]/g, '');
  const text = String(req.body.message || '').trim();
  if (!dest || !text) {
    return res.status(400).json({ error: 'to and message are required' });
  }
  const [gateway] = await configuredGateways();
  if (!gateway) {
    return res.status(503).json({ error: 'No GOIP gateway is configured for SMS.' });
  }
  try {
    const r = await rawPost(gateway.host, gateway.port, '/default/en_US/sms_send.html', gateway.user, gateway.pass,
      formUrlEncode({ SMS_Number: dest, SMS_Message: text.slice(0, 160) }));
    if (r.status === 401 || r.status === 403) {
      return res.status(502).json({ error: 'GOIP authentication failed. Check the gateway web credentials.' });
    }
    if (r.status !== 200) {
      return res.status(502).json({ error: `GOIP returned HTTP ${r.status}.` });
    }
    // Many GoIP units reply OK regardless; treat 200 as success.
    res.json({ sent: true, to: dest });
  } catch (err) {
    console.error('[GOIP SMS] send error:', err.message);
    res.status(502).json({ error: err.message });
  }
});

module.exports = { statusRouter: router, smsRouter };
