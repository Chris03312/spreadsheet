/**
 * The SMS service in its own process (started and restarted by supervisor.js),
 * so a crash in SMS never takes down spreadsheets or calls, and the other way round.
 * Listens on this PC only (127.0.0.1:SMS_PORT, default 5002); the main server
 * forwards the browser's /api/sms requests here (see index.js).
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set in .env — refusing to start.');
  process.exit(1);
}

const express = require('express');
const { authenticate } = require('./middleware/auth');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use('/api/sms', authenticate, require('./routes/sms'));
app.get('/health', (req, res) => res.json({ ok: true }));

const PORT = Number(process.env.SMS_PORT) || 5002;
app.listen(PORT, '127.0.0.1', () => console.log(`SMS service on 127.0.0.1:${PORT}`));
