const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const fs = require('fs');
const express = require('express');
const http = require('http');
const https = require('https');
const cors = require('cors');
const compression = require('compression');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set in .env — refusing to start.');
  process.exit(1);
}

const { authenticate, requireRole } = require('./middleware/auth');
const { initARI, streamRecording, isAriConnected } = require('./ari');
const { startScheduler } = require('./scheduler');
const { createSocketServer } = require('./socket');
const pool = require('./db/pool');
const { getAccess } = require('./lib/access');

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

app.use(compression());
app.use(cors({ origin: allowedOrigins }));
// Spreadsheet imports send every cell as JSON (100k rows ≈ 40MB).
app.use(express.json({ limit: '100mb' }));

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
app.use('/api/campaigns', authenticate, require('./routes/campaigns'));
app.use('/api/reports', authenticate, requireRole('admin'), require('./routes/reports'));
app.use('/api/admin/asterisk-config', require('./routes/asterisk-config').router);
const { statusRouter, smsRouter } = require('./routes/goip-status');
app.use('/api/goip/status', statusRouter);
app.use('/api/goip/sms', smsRouter);

// Stream a stored call recording from Asterisk. Only people who can open the
// spreadsheet the call was logged on may listen to it.
app.get('/api/recordings/:name(*)', authenticate, async (req, res) => {
  const name = String(req.params.name || '');
  if (!/^[A-Za-z0-9_\-/.]+$/.test(name) || name.includes('..')) {
    return res.status(400).json({ error: 'Invalid recording name' });
  }
  try {
    const { rows } = await pool.query(
      'SELECT spreadsheet_id FROM call_logs WHERE recording_url = $1 LIMIT 1',
      [name]
    );
    if (rows.length === 0 || !(await getAccess(req.user, rows[0].spreadsheet_id))) {
      return res.status(404).json({ error: 'Recording not found' });
    }
    streamRecording(name, res);
  } catch (err) {
    console.error('Recording lookup error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The built React app (npm run build in client/), when present. Deep links
// like /spreadsheet/12 get index.html; unknown /api paths still 404.
const buildDir = path.join(__dirname, '..', 'client', 'build');
if (fs.existsSync(path.join(buildDir, 'index.html'))) {
  app.use('/static', express.static(path.join(buildDir, 'static'), { maxAge: '1y', immutable: true }));
  app.use(express.static(buildDir, { index: false }));
  app.get(/^\/(?!api\/|socket\.io\/).*/, (req, res) => res.sendFile(path.join(buildDir, 'index.html')));
}

// Health endpoint: ARI connectivity + basic server status (no auth required).
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    uptime: process.uptime(),
    status: server.listening ? 'listening' : 'stopped',
    ari: { connected: isAriConnected() },
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server running on ${tls ? 'https' : 'http'} port ${PORT}`);
  // Start Asterisk ARI connection (non-blocking; runs in background)
  initARI(io);
  // Start the scheduled-callbacks poller (fires due callback origins).
  startScheduler();
});
