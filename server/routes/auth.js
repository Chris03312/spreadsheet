const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pool = require('../db/pool');
const { authenticate, requireRole } = require('../middleware/auth');
const { checkCallgate, registerCallgateWebhooks } = require('../lib/callgate');
const { encryptSecret, decryptSecret } = require('../lib/crypto');
const { matchCampaigns } = require('../lib/campaignNames');

const router = express.Router();
const ROLES = ['admin', 'agent'];
const USER_FIELDS = 'id, username, full_name, email, role, created_at';
const cleanFullName = (v) => (v === undefined ? undefined : String(v ?? '').trim().slice(0, 100) || null);

// Access tokens are short; the browser silently refreshes them with a
// long-lived, rotating refresh token kept in the sessions map.
const ACCESS_TTL = '8h';
const REFRESH_DAYS = 30;

// Account changes by an admin (role, name) apply at the user's next sign-in:
// the role and name are fixed in the session at sign-in and carried through
// refreshes (refresh_tokens.profile). See middleware/auth.js.
function signToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role, full_name: user.full_name ?? null },
    process.env.JWT_SECRET,
    { expiresIn: ACCESS_TTL }
  );
}

const hashRefresh = (token) => crypto.createHash('sha256').update(token).digest('hex');

async function issueRefreshToken(user) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, profile)
     VALUES ($1, $2, NOW() + ($3 || ' days')::interval, $4)`,
    [user.id, hashRefresh(token), REFRESH_DAYS, JSON.stringify({ role: user.role, full_name: user.full_name ?? null })]
  );
  return token;
}

async function authPayload(user) {
  return { user, token: signToken(user), refreshToken: await issueRefreshToken(user) };
}

// Simple in-memory login throttle. One server process is enough for this app;
// restarting clears the counters.
const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX = 10;

function loginKey(req, username) {
  return `${req.ip || 'unknown'}:${String(username || '').toLowerCase()}`;
}

function retryAfter(req, username) {
  const entry = loginAttempts.get(loginKey(req, username));
  if (!entry || entry.count < LOGIN_MAX) return 0;
  const left = LOGIN_WINDOW_MS - (Date.now() - entry.first);
  if (left <= 0) {
    loginAttempts.delete(loginKey(req, username));
    return 0;
  }
  return Math.ceil(left / 1000);
}

function recordFailure(req, username) {
  const key = loginKey(req, username);
  const entry = loginAttempts.get(key);
  if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) {
    loginAttempts.set(key, { count: 1, first: Date.now() });
  } else {
    entry.count += 1;
  }
}

function clearFailures(req, username) {
  loginAttempts.delete(loginKey(req, username));
}

// '' -> null (off); "192.168.1.50" -> "http://192.168.1.50:8084" (the app's port); false if invalid.
function cleanCallgateUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `http://${s}`);
    if (u.username || u.password || u.pathname !== '/' || u.search) return false;
    return `${u.protocol}//${u.hostname}:${u.port || 8084}`;
  } catch (e) {
    return false;
  }
}

// Email is optional; blank means none.
const optionalEmail = (email) => String(email ?? '').trim() || null;

function duplicateError(err, res) {
  if (err.code !== '23505') return false;
  res.status(409).json({ error: 'Username or email already exists.' });
  return true;
}

// No self-registration: only admins create accounts (Admin → Users).

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    const wait = retryAfter(req, username);
    if (wait > 0) {
      res.setHeader('Retry-After', String(wait));
      return res.status(429).json({ error: `Too many sign-in attempts. Try again in ${Math.ceil(wait / 60)} minute(s).` });
    }
    const result = await pool.query(
      `SELECT ${USER_FIELDS}, password FROM users WHERE username = $1 OR email = $1`,
      [username]
    );
    const found = result.rows[0];
    if (!found || !(await bcrypt.compare(password, found.password))) {
      recordFailure(req, username);
      return res.status(401).json({ error: 'Invalid credentials.' });
    }
    clearFailures(req, username);
    const { password: _hash, ...user } = found;
    res.json(await authPayload(user));
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Exchange a valid refresh token for a new access + refresh pair. Tokens are
// single-use: the old row is deleted before the new one is issued.
router.post('/refresh', async (req, res) => {
  try {
    const token = String(req.body.refreshToken || '');
    if (!/^[a-f0-9]{64}$/.test(token)) return res.status(401).json({ error: 'Invalid session.' });
    // Delete-and-return is atomic, so two tabs racing the same token cannot
    // both rotate it into a valid session.
    const { rows } = await pool.query(
      `DELETE FROM refresh_tokens
       WHERE token_hash = $1 AND expires_at > NOW()
       RETURNING user_id, profile`,
      [hashRefresh(token)]
    );
    if (!rows.length) return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    const result = await pool.query(`SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [rows[0].user_id]);
    if (!result.rows.length) return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    // Keep the role and name this session signed in with (sessions from before this change have none).
    res.json(await authPayload({ ...result.rows[0], ...(rows[0].profile || {}) }));
  } catch (err) {
    console.error('Refresh error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Revoke the current refresh token (best effort; the access token expires quickly).
router.post('/logout', async (req, res) => {
  try {
    const token = String(req.body.refreshToken || '');
    if (/^[a-f0-9]{64}$/.test(token)) {
      await pool.query('DELETE FROM refresh_tokens WHERE token_hash = $1', [hashRefresh(token)]);
    }
    res.status(204).end();
  } catch (err) {
    console.error('Logout error:', err);
    res.status(204).end();
  }
});

router.get('/me', authenticate, async (req, res) => {
  try {
    const result = await pool.query(`SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [req.user.id]);
    res.json({ ...result.rows[0], role: req.user.role, full_name: req.user.full_name }); // this session's role and name
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// The logged-in agent's CallGate phone. The password is never sent back;
// saving with a blank password keeps the stored one.
router.get('/me/callgate', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT callgate_url, callgate_user, callgate_password FROM users WHERE id = $1', [req.user.id]);
    const me = rows[0] || {};
    res.json({ url: me.callgate_url || '', username: me.callgate_user || '', hasPassword: !!me.callgate_password });
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Body: { url, username, password }. A blank url turns CallGate off.
router.put('/me/callgate', authenticate, async (req, res) => {
  const url = cleanCallgateUrl(req.body.url);
  if (url === false) return res.status(400).json({ error: 'Enter the phone address, e.g. 192.168.1.50 or http://192.168.1.50:8084' });
  const username = String(req.body.username ?? '').trim().slice(0, 100) || null;
  const plainPassword = String(req.body.password ?? '').slice(0, 200);
  const password = plainPassword ? encryptSecret(plainPassword) : '';
  try {
    const { rows } = await pool.query(
      `UPDATE users SET callgate_url = $1, callgate_user = $2,
              callgate_password = CASE WHEN $3 = '' THEN callgate_password ELSE $3 END
       WHERE id = $4 RETURNING callgate_url, callgate_user, callgate_password, callgate_hook_token,
                 COALESCE(NULLIF(full_name, ''), username) AS agent`,
      [url, username, password, req.user.id]
    );
    const me = rows[0];
    // Saved either way; `webhook` says whether the phone will report call events.
    let webhook = null;
    if (me.callgate_url) {
      webhook = await registerCallgateWebhooks(
        { url: me.callgate_url, user: me.callgate_user, password: plainPassword || decryptSecret(me.callgate_password), agent: me.agent },
        me.callgate_hook_token
      ).then(() => 'ok', (err) => err.message);
    }
    res.json({ url: me.callgate_url || '', username: me.callgate_user || '', hasPassword: !!me.callgate_password, webhook });
  } catch (err) {
    console.error('Save CallGate error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Check the phone in the form (unsaved values; blank password = the saved one) answers.
// shortcut: any agent can make the server probe a LAN address; fine on a trusted office LAN.
router.post('/me/callgate/check', authenticate, async (req, res) => {
  const url = cleanCallgateUrl(req.body.url);
  if (!url) return res.status(400).json({ error: 'Enter the phone address, e.g. 192.168.1.50 or http://192.168.1.50:8084' });
  try {
    let password = String(req.body.password ?? '');
    if (!password) {
      const { rows } = await pool.query('SELECT callgate_password FROM users WHERE id = $1', [req.user.id]);
      password = decryptSecret(rows[0] && rows[0].callgate_password);
    }
    const info = await checkCallgate({ url, user: String(req.body.username ?? '').trim(), password });
    res.json({ ok: true, url, ...info });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ---- Admin user management ----

const admin = [authenticate, requireRole('admin')];

router.get('/users', admin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ${USER_FIELDS},
              ARRAY(SELECT c.name FROM campaign_agents ca JOIN campaigns c ON c.id = ca.campaign_id
                    WHERE ca.user_id = users.id ORDER BY c.name) AS campaigns,
              COALESCE(callgate_url, '') <> '' AS has_phone
       FROM users ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Update a user's role, full name and/or password (blank password = unchanged).
router.put('/users/:userId', admin, async (req, res) => {
  try {
    const { role } = req.body;
    const fullName = cleanFullName(req.body.full_name);
    const newPassword = req.body.password ? String(req.body.password) : '';
    if (role !== undefined && !ROLES.includes(role)) {
      return res.status(400).json({ error: 'Invalid role.' });
    }
    if (newPassword && newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (newPassword) {
      const changed = await pool.query('UPDATE users SET password = $1 WHERE id = $2', [await bcrypt.hash(newPassword, 10), req.params.userId]);
      if (!changed.rowCount) return res.status(404).json({ error: 'User not found.' });
      // Signed-in sessions of that user end at their next token refresh.
      await pool.query('DELETE FROM refresh_tokens WHERE user_id = $1', [req.params.userId]);
    }
    if (role !== undefined && Number(req.params.userId) === req.user.id && role !== 'admin') {
      return res.status(400).json({ error: 'You cannot remove your own admin role.' });
    }
    const result = await pool.query(
      `UPDATE users
       SET role = COALESCE($1, role),
           full_name = CASE WHEN $3 THEN $4 ELSE full_name END
       WHERE id = $2
       RETURNING ${USER_FIELDS}`,
      [role ?? null, req.params.userId, fullName !== undefined, fullName ?? null]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found.' });
    res.json(result.rows[0]);
  } catch (err) {
    if (duplicateError(err, res)) return;
    console.error('Update user error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/admin/create-user', admin, async (req, res) => {
  try {
    const { username, password, role } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (!ROLES.includes(role)) {
      return res.status(400).json({ error: 'Invalid role.' });
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (username, full_name, email, password, role)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${USER_FIELDS}`,
      [String(username).trim(), cleanFullName(req.body.full_name) ?? null, optionalEmail(req.body.email), hashedPassword, role]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (duplicateError(err, res)) return;
    console.error('Admin create user error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Bulk create from an import file. Body: { users: [{ username, full_name, role, password, campaigns }] }.
// `campaigns` (optional) lists existing campaign names ("MPL, MEC"); the user is
// added to each. Rows are checked like the single create form; an unknown
// campaign name skips the row; existing usernames are skipped (never
// overwritten). Returns { created: [user], skipped: [{ row, username, reason }] }.
const IMPORT_MAX_USERS = 500;
router.post('/admin/import-users', admin, async (req, res) => {
  const list = Array.isArray(req.body && req.body.users) ? req.body.users : null;
  if (!list || !list.length) return res.status(400).json({ error: 'The file has no users.' });
  if (list.length > IMPORT_MAX_USERS) return res.status(400).json({ error: `Import at most ${IMPORT_MAX_USERS} users at a time.` });

  let campaigns;
  try {
    campaigns = (await pool.query('SELECT id, name FROM campaigns')).rows;
  } catch (err) {
    console.error('Import users error:', err);
    return res.status(500).json({ error: 'Server error while importing.' });
  }
  const skipped = [];
  const valid = [];
  const seen = new Set();
  list.forEach((u, i) => {
    const row = i + 2; // row 1 is the header
    const username = String((u && u.username) ?? '').trim();
    const fullName = cleanFullName(u && u.full_name) ?? null;
    const role = String((u && u.role) || 'agent').trim().toLowerCase();
    const password = String((u && u.password) ?? '');
    const { ids: campaignIds, unknown } = matchCampaigns(u && u.campaigns, campaigns);
    let reason = null;
    if (!username) reason = 'Username is empty.';
    else if (username.length > 100) reason = 'Username is too long.';
    else if (seen.has(username.toLowerCase())) reason = 'Same username twice in the file.';
    else if (!ROLES.includes(role)) reason = 'Role must be agent or admin.';
    else if (password.length < 6) reason = 'Password must be at least 6 characters.';
    else if (role === 'agent' && !fullName) reason = 'Agents need a full name.';
    else if (unknown.length) reason = `No campaign named ${unknown.map((n) => `"${n}"`).join(', ')}.`;
    if (reason) skipped.push({ row, username, reason });
    else { seen.add(username.toLowerCase()); valid.push({ row, username, fullName, role, password, campaignIds }); }
  });

  try {
    const { rows: existing } = await pool.query('SELECT lower(username) AS u FROM users WHERE lower(username) = ANY($1)', [valid.map((v) => v.username.toLowerCase())]);
    const taken = new Set(existing.map((e) => e.u));
    const created = [];
    // shortcut: bcryptjs hashes one password at a time (~0.1s each, yields between rounds), so 500 users take about a minute.
    for (const v of valid) {
      if (taken.has(v.username.toLowerCase())) { skipped.push({ row: v.row, username: v.username, reason: 'Username already exists.' }); continue; }
      const hashed = await bcrypt.hash(v.password, 10);
      // The user and their campaigns are saved together, or not at all.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(
          `INSERT INTO users (username, full_name, password, role) VALUES ($1, $2, $3, $4)
           ON CONFLICT DO NOTHING RETURNING ${USER_FIELDS}`,
          [v.username, v.fullName, hashed, v.role]
        );
        if (rows[0] && v.campaignIds.length) {
          await client.query(
            'INSERT INTO campaign_agents (campaign_id, user_id) SELECT unnest($1::int[]), $2 ON CONFLICT DO NOTHING',
            [v.campaignIds, rows[0].id]
          );
        }
        await client.query('COMMIT');
        if (rows[0]) created.push({ ...rows[0], campaigns: campaigns.filter((c) => v.campaignIds.includes(c.id)).map((c) => c.name) });
        else skipped.push({ row: v.row, username: v.username, reason: 'Username already exists.' });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }
    skipped.sort((a, b) => a.row - b.row);
    res.json({ created, skipped });
  } catch (err) {
    console.error('Import users error:', err);
    res.status(500).json({ error: 'Server error while importing.' });
  }
});

router.delete('/users/:userId', admin, async (req, res) => {
  try {
    if (Number(req.params.userId) === req.user.id) {
      return res.status(400).json({ error: 'Cannot delete your own account.' });
    }
    const result = await pool.query('DELETE FROM users WHERE id = $1 RETURNING id', [req.params.userId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found.' });
    res.json({ message: 'User deleted successfully.' });
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
