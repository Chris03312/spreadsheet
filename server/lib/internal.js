// Talk between this server's own processes, on this PC only (127.0.0.1):
//   main server (index.js: page, spreadsheets, browsers' live connection)
//   SMS service (sms-server.js) and calls service (call-server.js), see supervisor.js.
// Internal requests carry a key derived from JWT_SECRET, so nothing else on the PC can drive them.
const crypto = require('crypto');
const http = require('http');

const SMS_PORT = Number(process.env.SMS_PORT) || 5002;
const CALL_PORT = Number(process.env.CALL_PORT) || 5003;
const MAIN_INTERNAL_PORT = Number(process.env.MAIN_INTERNAL_PORT) || 5004;

const internalKey = () => crypto.createHash('sha256').update(`internal:${process.env.JWT_SECRET}`).digest('hex');

function internalOnly(req, res, next) {
  const given = Buffer.from(String(req.get('x-internal-key') || ''));
  const key = Buffer.from(internalKey());
  if (given.length !== key.length || !crypto.timingSafeEqual(given, key)) return res.status(403).end();
  next();
}

// GET (no body) or POST (body) to another process; throws with its error message.
async function request(port, path, body, timeoutMs = 20000) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Key': internalKey() },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status });
  return data;
}

const callService = (path, body) => request(CALL_PORT, path, body);
const toMain = (path, body) => request(MAIN_INTERNAL_PORT, path, body, 5000);

// Express handler passing a browser's or phone's request, untouched (mount before body parsers),
// to a service on this PC. While that service is down only its own requests fail, with `unavailable`.
function forward(port, unavailable) {
  return (req, res) => {
    const upstream = http.request({ host: '127.0.0.1', port, path: req.originalUrl, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    upstream.setTimeout(120000, () => upstream.destroy(new Error('timeout')));
    upstream.on('error', () => {
      if (res.headersSent) return res.end();
      res.status(503).json({ error: unavailable });
    });
    req.pipe(upstream);
  };
}

module.exports = { SMS_PORT, CALL_PORT, MAIN_INTERNAL_PORT, internalOnly, callService, toMain, forward };
