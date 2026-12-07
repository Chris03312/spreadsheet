const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const fs = require('fs');
const express = require('express');
const http = require('http');
const https = require('https');
const cors = require('cors');
const { rateLimit } = require('./lib/rateLimit');
const compression = require('compression');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set in .env — refusing to start.');
  process.exit(1);
}

const { authenticate, requireRole } = require('./middleware/auth');
const { SMS_PORT, CALL_PORT, MAIN_INTERNAL_PORT, internalOnly, forward } = require('./lib/internal');
const { startMonitor } = require('./monitor');
const { startRetention } = require('./retention');
const { createSocketServer } = require('./socket');

const app = express();
// HTTPS when a certificate is set in .env (production: browsers only allow the
// softphone's microphone on https pages); plain HTTP otherwise (development).
const tls = process.env.SSL_CERT && process.env.SSL_KEY
  ? { cert: fs.readFileSync(process.env.SSL_CERT), key: fs.readFileSync(process.env.SSL_KEY) }
  : null;
const server = tls ? https.createServer(tls, app) : http.createServer(app);

// Comma-separated list in .env, e.g. the machine's LAN addresses so phones
// and other PCs on the same network can connect too.
const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:3000').split(',').map((s) => s.trim());

app.disable('x-powered-by');
app.use(compression());
app.use(cors({ origin: allowedOrigins }));
// Basic hardening on every response: no MIME sniffing, no framing by other sites, no referrer leaks.
// CSP: the page may only run its own scripts (blocks injected <script> and inline handlers),
// talk to this server (and its socket), and play recordings fetched as blobs.
const CSP = [
  "default-src 'self'", "script-src 'self'", "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "media-src 'self' blob:", "font-src 'self' data:", "connect-src 'self' ws: wss:",
  "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'",
].join('; ');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (tls) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});
// API rate limit per computer (RATE_LIMIT_PER_MIN, default 1200 = 20 a second). A browser tab
// uses about 1 a second; this stops scripts hammering the server, not people working.
app.use('/api', rateLimit({ perMinute: parseInt(process.env.RATE_LIMIT_PER_MIN, 10) || 1200 }));
// JSON bodies are parsed on the main thread, which also answers everyone's
// edits, so they are kept small. The one big body, a spreadsheet upload
// (100k rows ≈ 40 MB), is skipped here and parsed in a worker thread instead
// (routes/spreadsheets.js → lib/importJob.js).
// SMS (sms-server.js) and calls (call-server.js) run in their own processes: their requests are
// passed through untouched (before the JSON parser), so if one is down or restarting only it
// answers 503; the rest carries on. Phones post call events and recordings to /api/callgate.
const CALLS_DOWN = 'Calling is restarting or unavailable. Try again in a moment; spreadsheets and SMS still work.';
app.use('/api/sms', forward(SMS_PORT, 'SMS is restarting or unavailable. Calls and spreadsheets still work; try SMS again in a moment.'));
app.use('/api/callgate', forward(CALL_PORT, CALLS_DOWN));

const jsonBody = express.json({ limit: '10mb' });
app.use((req, res, next) => (req.path === '/api/spreadsheets/upload' ? next() : jsonBody(req, res, next)));

const io = createSocketServer(server, allowedOrigins);
// Routes broadcast live updates through req.app.get('io').
app.set('io', io);

app.use('/api/auth', require('./routes/auth'));

// Spreadsheet API. Order matters: /dropdowns is mounted before the routers
// that match /:id.
app.use('/api/spreadsheets/dropdowns', authenticate, require('./routes/dropdowns'));
app.use(
  '/api/spreadsheets',
  authenticate,
  require('./routes/spreadsheets'),
  require('./routes/sheets'),
  require('./routes/comments'),
  require('./routes/calls')
);

app.use('/api/scheduled-calls', require('./routes/scheduled-calls'));
app.use('/api/settings', authenticate, require('./routes/settings'));
app.use('/api/dnc', authenticate, requireRole('admin'), require('./routes/dnc'));
app.use('/api/recordings', authenticate, require('./routes/recordings'));
app.use('/api/jobs', authenticate, require('./routes/jobs'));
app.use('/api/campaigns', authenticate, require('./routes/campaigns'));
app.use('/api/distribution', authenticate, requireRole('admin'), require('./lib/privileges').requirePrivilege('manage_sheets'), require('./routes/distribution'));
app.use('/api/reports', authenticate, requireRole('admin'), require('./lib/privileges').requirePrivilege('view_reports'), require('./routes/reports'));

// The built React app. Deep links like /spreadsheet/12 get index.html;
// unknown /api paths still 404. Run `npm run build` before starting the server.
const buildDir = path.join(__dirname, '..', 'client', 'build');
const hasBuild = fs.existsSync(path.join(buildDir, 'index.html'));
if (hasBuild) {
  app.use('/static', express.static(path.join(buildDir, 'static'), { maxAge: '1y', immutable: true }));
  app.use(express.static(buildDir, { index: false }));
  app.get(/^\/(?!api\/|socket\.io\/).*/, (req, res) => res.sendFile(path.join(buildDir, 'index.html')));
} else {
  app.get('/', (req, res) => {
    res.status(503).send('Client build not found. Run "npm run build" and restart the server.');
  });
}

// Health endpoint: basic server status (no auth required).
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    uptime: process.uptime(),
    status: server.listening ? 'listening' : 'stopped',
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server running on ${tls ? 'https' : 'http'} port ${PORT}`);
  if (!hasBuild) {
    console.warn('No client build found. Run "npm run build" to serve the app from this server.');
  }
  // Monitor and retention (callback dialing runs in call-server.js). BACKGROUND_TASKS=off for a second
  // copy of the server (the load test), so callbacks are never dialed twice.
  if (process.env.BACKGROUND_TASKS === 'off') return;
  startMonitor();
  startRetention();
});

// Gateway phones can't trust a self-signed HTTPS certificate, so with HTTPS on,
// GATEWAY_HTTP_PORT opens a plain-HTTP port that serves only the phones'
// call-event and recording endpoints (each guarded by its secret token).
// Point CALLGATE_WEBHOOK_URL at it, e.g. http://192.168.3.36:8085.
const GATEWAY_HTTP_PORT = Number(process.env.GATEWAY_HTTP_PORT) || 0;
if (GATEWAY_HTTP_PORT) {
  const gateway = express();
  gateway.use('/api/callgate', forward(CALL_PORT, CALLS_DOWN));
  http.createServer(gateway).listen(GATEWAY_HTTP_PORT, () => {
    console.log(`Gateway phones: http port ${GATEWAY_HTTP_PORT} (call events and recordings only)`);
  });
}

// Call events from the calls service (call-server.js) to the agent's browsers. This PC only.
const internalApp = express();
internalApp.use(express.json({ limit: '1mb' }));
internalApp.post('/internal/emit', internalOnly, (req, res) => {
  const { room, event, payload } = req.body || {};
  if (!/^call:user:\d+$/.test(room || '') || typeof event !== 'string' || !event.startsWith('call:')) return res.status(400).end();
  io.to(room).emit(event, payload);
  res.status(204).end();
});
http.createServer(internalApp).listen(MAIN_INTERNAL_PORT, '127.0.0.1');
