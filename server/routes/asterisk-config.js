// Admin: Asterisk / GOIP configuration, stored in the database (settings.asterisk).
const express = require('express');
const { authenticate, requireRole } = require('../middleware/auth');
const { getAsteriskConfig, setSetting } = require('../lib/settings');
const { reconnectARI } = require('../ari');

const router = express.Router();

// All Asterisk config is admin-only (it contains credentials).
router.use(authenticate, requireRole('admin'));

const str = (v) => String(v ?? '').trim();

// GET /api/admin/asterisk-config
router.get('/', async (req, res) => {
  try {
    res.json(await getAsteriskConfig());
  } catch (err) {
    console.error('Load asterisk config error:', err);
    res.status(500).json({ error: 'Failed to load config.' });
  }
});

// PUT /api/admin/asterisk-config — saves and reconnects ARI with the new settings.
router.put('/', async (req, res) => {
  const { connection, goips } = req.body || {};
  if (!connection || typeof connection !== 'object') {
    return res.status(400).json({ error: 'connection is required.' });
  }
  if (!Array.isArray(goips)) {
    return res.status(400).json({ error: 'goips array is required.' });
  }

  const config = {
    connection: {
      ariUrl: str(connection.ariUrl),
      ariUser: str(connection.ariUser),
      ariPassword: String(connection.ariPassword || ''),
      ariContext: str(connection.ariContext) || 'softphone-app',
    },
    goips: goips
      .map((g, i) => ({
        enabled: !!g.enabled,
        trunkName: str(g.trunkName) || `goip-trunk-${i + 1}`,
        username: str(g.username),
        password: String(g.password || ''),
        ip: str(g.ip),
        simSlots: Math.max(1, parseInt(g.simSlots, 10) || 1),
        webUser: str(g.webUser),
        webPassword: String(g.webPassword || ''),
      }))
      .filter((g) => g.ip || g.username || g.password),
    updatedAt: new Date().toISOString(),
  };

  try {
    await setSetting('asterisk', config);
    reconnectARI();
    res.json({ ...(await getAsteriskConfig()), note: 'Config saved.' });
  } catch (err) {
    console.error('Save asterisk config error:', err);
    res.status(500).json({ error: 'Failed to save config.' });
  }
});

// POST /api/admin/asterisk-config/test — try the given (or saved) ARI credentials.
router.post('/test', async (req, res) => {
  const saved = (await getAsteriskConfig()).connection;
  let url = str(req.body.ariUrl || saved.ariUrl).replace(/\/+$/, '');
  const user = str(req.body.ariUser || saved.ariUser);
  const pass = String(req.body.ariPassword || saved.ariPassword || '');

  if (!url) return res.json({ ok: false, message: 'ARI URL is not set.' });
  if (!/^https?:\/\//i.test(url)) url = 'http://' + url;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(`${url}/ari/asterisk/info`, {
      headers: { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') },
      signal: controller.signal,
    });
    if (resp.ok) {
      const data = await resp.json().catch(() => ({}));
      const version = (data.system && data.system.version) || (data.asterisk && data.asterisk.version) || 'unknown';
      return res.json({ ok: true, message: `Connected to Asterisk ${version} at ${url}`, version });
    }
    const data = await resp.json().catch(() => ({}));
    const detail = data.message || data.error || '';
    return res.json({
      ok: false,
      status: resp.status,
      message: `HTTP ${resp.status}${detail ? `: ${detail}` : ''} — check that ARI is enabled and the credentials are correct.`,
    });
  } catch (err) {
    return res.json({
      ok: false,
      message: err.name === 'AbortError'
        ? `Connection timed out — ${url} is not reachable. Is Asterisk running and is port 8088 open?`
        : `Could not reach ${url}: ${err.message}. Check the IP/port and firewall.`,
    });
  } finally {
    clearTimeout(timeout);
  }
});

module.exports = { router };
