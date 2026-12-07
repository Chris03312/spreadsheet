const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pool = require('../db/pool');
const { authenticate, requireRole, isSystemAdminUser } = require('../middleware/auth');
const { getCallgate, checkCallgate, callSim, registerCallgateWebhooks, cleanPhoneUrl } = require('../lib/callgate');
const { encryptSecret, decryptSecret } = require('../lib/crypto');
const { matchCampaigns } = require('../lib/campaignNames');
const { can, effective, cleanPrivileges, DENIED } = require('../lib/privileges');

const router = express.Router();
const ROLES = ['admin', 'agent'];
const USER_FIELDS = 'id, username, full_name, email, role, created_at, must_change_password, is_system_admin, privileges';
// What the browser gets: the account plus its resolved privileges (user.can).
const withCan = (user) => ({ ...user, can: effective(user) });
const cleanFullName = (v) => (v === undefined ? undefined : String(v ?? '').trim().slice(0, 100) || null);

// A session lasts 8 hours from sign-in. Refreshes rotate the tokens but keep
// the sign-in's end time, so only signing in again starts a new 8 hours.
const SESSION_HOURS = 8;

// Account changes by an admin (role, name) apply at the user's next sign-in:
// the role and name are fixed in the session at sign-in and carried through
// refreshes (refresh_tokens.profile). See middleware/auth.js.
function signToken(user, expiresAt) {
  const seconds = Math.max(1, Math.floor((new Date(expiresAt) - Date.now()) / 1000));
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role, full_name: user.full_name ?? null },
    process.env.JWT_SECRET,
    { expiresIn: seconds }
  );
}

const hashRefresh = (token) => crypto.createHash('sha256').update(token).digest('hex');

// expiresAt: the session's end (carried on refresh); null starts a new session.
async function issueRefreshToken(user, expiresAt) {
  const token = crypto.randomBytes(32).toString('hex');
  const { rows } = await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, profile)
     VALUES ($1, $2, COALESCE($5::timestamptz, NOW() + ($3 || ' hours')::interval), $4)
     RETURNING expires_at`,
    [user.id, hashRefresh(token), SESSION_HOURS, JSON.stringify({ role: user.role, full_name: user.full_name ?? null }), expiresAt ?? null]
  );
  return { token, expiresAt: rows[0].expires_at };
}

async function authPayload(user, expiresAt = null) {
  const refresh = await issueRefreshToken(user, expiresAt);
  return { user: withCan(user), token: signToken(user, refresh.expiresAt), refreshToken: refresh.token };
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
const cleanCallgateUrl = (raw) => cleanPhoneUrl(raw, 8084);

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
       RETURNING user_id, profile, expires_at`,
      [hashRefresh(token)]
    );
    if (!rows.length) return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    const result = await pool.query(`SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [rows[0].user_id]);
    if (!result.rows.length) return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    // Keep the role and name this session signed in with (sessions from before this change have none).
    res.json(await authPayload({ ...result.rows[0], ...(rows[0].profile || {}) }, rows[0].expires_at));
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
    res.json(withCan({ ...result.rows[0], role: req.user.role, full_name: req.user.full_name })); // this session's role and name
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// The signed-in user changes their own password (required after an admin set it).
// Body: { current_password, new_password }.
// shortcut: only the app screen enforces the change; the API doesn't block other calls until then.
router.post('/me/password', authenticate, async (req, res) => {
  try {
    const current = String(req.body.current_password ?? '');
    const next = String(req.body.new_password ?? '');
    if (next.length < 6) return res.status(400).json({ error: 'The new password must be at least 6 characters.' });
    if (next.length > 200) return res.status(400).json({ error: 'The new password is too long.' });
    const { rows } = await pool.query('SELECT password FROM users WHERE id = $1', [req.user.id]);
    if (!rows.length || !(await bcrypt.compare(current, rows[0].password))) {
      return res.status(400).json({ error: 'Your current password is wrong.' });
    }
    if (current === next) return res.status(400).json({ error: 'Pick a password different from the current one.' });
    await pool.query(
      `UPDATE users SET password = $1, must_change_password = false,
              password_enc = CASE WHEN role = 'agent' THEN $3 END WHERE id = $2`,
      [await bcrypt.hash(next, 10), req.user.id, encryptSecret(next)]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Change password error:', err);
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
  if (url === false) return res.status(400).json({ error: 'Enter the phone address on the office network, e.g. 192.168.1.50 or http://192.168.1.50:8084' });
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

// The SIM the dialer's calls go out on, asked from the agent's phone: { known, sim } (callSim in lib/callgate.js).
router.get('/me/callgate/sim', authenticate, async (req, res) => {
  try {
    const phone = await getCallgate(req.user.id);
    if (!phone) return res.json({ error: 'no phone is set up yet. Add yours in the softphone settings (gear icon).' });
    const sim = await callSim(phone);
    res.json({ known: sim !== undefined, sim: sim || null });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Check the phone in the form (unsaved values; blank password = the saved one) answers.
// Only office-network addresses are accepted (cleanPhoneUrl).
router.post('/me/callgate/check', authenticate, async (req, res) => {
  const url = cleanCallgateUrl(req.body.url);
  if (!url) return res.status(400).json({ error: 'Enter the phone address on the office network, e.g. 192.168.1.50 or http://192.168.1.50:8084' });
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
    res.json(result.rows.map(withCan));
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Update a user's role, full name and/or password (blank password = unchanged).
// The System Administrator's account is changed only by itself, and never deleted.
async function isSystemAdmin(userId) {
  const { rows } = await pool.query('SELECT is_system_admin FROM users WHERE id = $1', [userId]);
  return !!(rows[0] && rows[0].is_system_admin);
}

// An agent's current password, for the System Administrator only (Admin → Users → Edit → Show).
// { password: null } when it was set before passwords were kept (they appear after the next change).
router.get('/users/:userId/password', admin, async (req, res) => {
  try {
    if (!(await isSystemAdminUser(req.user.id))) {
      return res.status(403).json({ error: 'Only the System Administrator can see passwords.' });
    }
    const { rows: [target] } = await pool.query('SELECT username, role, password_enc FROM users WHERE id = $1', [req.params.userId]);
    if (!target) return res.status(404).json({ error: 'User not found.' });
    if (target.role !== 'agent') return res.status(403).json({ error: 'Only agent passwords can be shown.' });
    console.log(`[Auth] ${req.user.username} viewed the password of ${target.username}`);
    res.json({ password: target.password_enc ? decryptSecret(target.password_enc) : null });
  } catch (err) {
    console.error('Show password error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Clears an agent's phone (CallGate) setup so they set it up again. A new hook
// token stops the old phone's call events from still being accepted.
router.delete('/users/:userId/callgate', admin, async (req, res) => {
  try {
    if (!can(req.user, 'manage_users')) return res.status(403).json({ error: DENIED.manage_users });
    const { rowCount } = await pool.query(
      `UPDATE users SET callgate_url = NULL, callgate_user = NULL, callgate_password = NULL,
              callgate_hook_token = replace(gen_random_uuid()::text, '-', '')
       WHERE id = $1 AND role = 'agent'`,
      [req.params.userId]
    );
    if (!rowCount) return res.status(404).json({ error: 'Agent not found.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('Reset phone error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/users/:userId', admin, async (req, res) => {
  try {
    if (Number(req.params.userId) !== req.user.id && await isSystemAdmin(req.params.userId)) {
      return res.status(403).json({ error: 'Only the System Administrator can change this account.' });
    }
    const ownAccount = Number(req.params.userId) === req.user.id;
    if (!ownAccount && !can(req.user, 'manage_users')) return res.status(403).json({ error: DENIED.manage_users });
    if (req.body.privileges !== undefined && !req.user.is_system_admin) {
      return res.status(403).json({ error: 'Only the System Administrator can change privileges.' });
    }
    // Admin accounts (other than your own) and making someone an admin: System Administrator only.
    if (!(await isSystemAdminUser(req.user.id))) {
      const { rows: [target] } = await pool.query('SELECT role FROM users WHERE id = $1', [req.params.userId]);
      const otherAdmin = target && target.role === 'admin' && Number(req.params.userId) !== req.user.id;
      const promoting = req.body.role === 'admin' && !(target && target.role === 'admin');
      if (otherAdmin || promoting) {
        return res.status(403).json({ error: 'Only the System Administrator can change admin accounts.' });
      }
    }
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
      // An admin-set password is temporary: the user picks their own at next sign-in
      // (except the System Administrator).
      const changed = await pool.query(
        `UPDATE users SET password = $1, must_change_password = NOT is_system_admin,
                password_enc = CASE WHEN role = 'agent' THEN $3 END WHERE id = $2`,
        [await bcrypt.hash(newPassword, 10), req.params.userId, encryptSecret(newPassword)]
      );
      if (!changed.rowCount) return res.status(404).json({ error: 'User not found.' });
      // Signed-in sessions of that user end at their next token refresh.
      await pool.query('DELETE FROM refresh_tokens WHERE user_id = $1', [req.params.userId]);
    }
    if (role !== undefined && Number(req.params.userId) === req.user.id && role !== 'admin') {
      return res.status(400).json({ error: 'You cannot remove your own admin role.' });
    }
    // Privileges are kept per role: only the (new) role's switches are stored.
    let privileges = null;
    if (req.body.privileges !== undefined) {
      const { rows: [target] } = await pool.query('SELECT role FROM users WHERE id = $1', [req.params.userId]);
      if (!target) return res.status(404).json({ error: 'User not found.' });
      privileges = JSON.stringify(cleanPrivileges(role || target.role, req.body.privileges));
    }
    const result = await pool.query(
      `UPDATE users
       SET role = COALESCE($1, role),
           full_name = CASE WHEN $3 THEN $4 ELSE full_name END,
           privileges = COALESCE($5::jsonb, privileges)
       WHERE id = $2
       RETURNING ${USER_FIELDS}`,
      [role ?? null, req.params.userId, fullName !== undefined, fullName ?? null, privileges]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found.' });
    // Only agents are assigned to campaigns: an agent made admin leaves theirs.
    if (result.rows[0].role !== 'agent') await pool.query('DELETE FROM campaign_agents WHERE user_id = $1', [req.params.userId]);
    res.json(withCan(result.rows[0]));
  } catch (err) {
    if (duplicateError(err, res)) return;
    console.error('Update user error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/admin/create-user', admin, async (req, res) => {
  try {
    if (!can(req.user, 'manage_users')) return res.status(403).json({ error: DENIED.manage_users });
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
    if (role === 'admin' && !(await isSystemAdminUser(req.user.id))) {
      return res.status(403).json({ error: 'Only the System Administrator can add admins.' });
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (username, full_name, email, password, role, must_change_password, password_enc)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${USER_FIELDS}`,
      // Change password at first sign-in: on unless the form unticked it.
      [String(username).trim(), cleanFullName(req.body.full_name) ?? null, optionalEmail(req.body.email), hashedPassword, role, req.body.must_change_password !== false,
        role === 'agent' ? encryptSecret(String(password)) : null]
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
const FIRST_LOGIN = { '': true, yes: true, y: true, true: true, '1': true, no: false, n: false, false: false, '0': false };
router.post('/admin/import-users', admin, async (req, res) => {
  if (!can(req.user, 'manage_users')) return res.status(403).json({ error: DENIED.manage_users });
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
  let canAddAdmins;
  try {
    canAddAdmins = await isSystemAdminUser(req.user.id);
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
    // First Login: yes (or blank) = change the password at first sign-in, no = keep it.
    const firstLoginRaw = String((u && u.first_login) ?? '').trim().toLowerCase();
    const firstLogin = FIRST_LOGIN[firstLoginRaw];
    let reason = null;
    if (!username) reason = 'Username is empty.';
    else if (username.length > 100) reason = 'Username is too long.';
    else if (seen.has(username.toLowerCase())) reason = 'Same username twice in the file.';
    else if (!ROLES.includes(role)) reason = 'Role must be agent or admin.';
    else if (role === 'admin' && !canAddAdmins) reason = 'Only the System Administrator can add admins.';
    else if (password.length < 6) reason = 'Password must be at least 6 characters.';
    else if (role === 'agent' && !fullName) reason = 'Agents need a full name.';
    else if (unknown.length) reason = `No campaign named ${unknown.map((n) => `"${n}"`).join(', ')}.`;
    else if (firstLogin === undefined) reason = 'First Login must be yes or no.';
    if (reason) skipped.push({ row, username, reason });
    else { seen.add(username.toLowerCase()); valid.push({ row, username, fullName, role, password, campaignIds, firstLogin }); }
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
          `INSERT INTO users (username, full_name, password, role, must_change_password, password_enc) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT DO NOTHING RETURNING ${USER_FIELDS}`,
          [v.username, v.fullName, hashed, v.role, v.firstLogin, v.role === 'agent' ? encryptSecret(v.password) : null]
        );
        if (rows[0] && v.campaignIds.length && v.role === 'agent') { // only agents work campaigns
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
    if (!can(req.user, 'manage_users')) return res.status(403).json({ error: DENIED.manage_users });
    if (Number(req.params.userId) === req.user.id) {
      return res.status(400).json({ error: 'Cannot delete your own account.' });
    }
    if (await isSystemAdmin(req.params.userId)) {
      return res.status(403).json({ error: 'The System Administrator account cannot be deleted.' });
    }
    if (!(await isSystemAdminUser(req.user.id))) {
      const { rows: [target] } = await pool.query('SELECT role FROM users WHERE id = $1', [req.params.userId]);
      if (target && target.role === 'admin') return res.status(403).json({ error: 'Only the System Administrator can delete admin accounts.' });
    }
    const result = await pool.query('DELETE FROM users WHERE id = $1 RETURNING id', [req.params.userId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found.' });
    res.json({ message: 'User deleted successfully.' });
  } catch (err) {
    console.error('Delete user error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
