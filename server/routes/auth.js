const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db/pool');
const { authenticate, requireRole } = require('../middleware/auth');
const { getAsteriskConfig } = require('../lib/settings');

const router = express.Router();
const ROLES = ['admin', 'agent'];
const USER_FIELDS = 'id, username, full_name, email, role, sip_extension, created_at';
// Full name is what a spreadsheet's Agent column is matched against.
const cleanFullName = (v) => (v === undefined ? undefined : String(v ?? '').trim().slice(0, 100) || null);

function signToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );
}

// '' / null clears the extension; otherwise digits only.
function cleanExtension(ext) {
  if (ext === undefined) return undefined;
  const s = String(ext ?? '').trim();
  if (!s) return null;
  return /^\d{2,10}$/.test(s) ? s : false;
}

// Email is optional; blank means none.
const optionalEmail = (email) => String(email ?? '').trim() || null;

function duplicateError(err, res) {
  if (err.code !== '23505') return false;
  const what = /sip_extension/.test(err.constraint || '') ? 'That extension is already assigned to another user.' : 'Username or email already exists.';
  res.status(409).json({ error: what });
  return true;
}

// Self-registration: new accounts can only see spreadsheets an admin or owner
// shares with them (plus their own uploads).
router.post('/register', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (username, full_name, email, password, role) VALUES ($1, $2, $3, $4, 'agent') RETURNING ${USER_FIELDS}`,
      [String(username).trim(), cleanFullName(req.body.full_name) ?? null, optionalEmail(req.body.email), hashedPassword]
    );
    const user = result.rows[0];
    res.status(201).json({ user, token: signToken(user) });
  } catch (err) {
    if (duplicateError(err, res)) return;
    console.error('Register error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    const result = await pool.query(
      `SELECT ${USER_FIELDS}, password FROM users WHERE username = $1 OR email = $1`,
      [username]
    );
    const found = result.rows[0];
    if (!found || !(await bcrypt.compare(password, found.password))) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }
    const { password: _hash, ...user } = found;
    res.json({ user, token: signToken(user) });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.get('/me', authenticate, async (req, res) => {
  try {
    const result = await pool.query(`SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [req.user.id]);
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// The logged-in agent's browser-phone login (their own only). `host` is the
// Asterisk server; null means "same server as this page" (ARI on localhost).
router.get('/me/sip', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT sip_extension, sip_secret FROM users WHERE id = $1', [req.user.id]);
    const me = rows[0];
    if (!me || !me.sip_extension) return res.status(404).json({ error: 'No phone extension is assigned to your account.' });
    const { ariUrl } = (await getAsteriskConfig()).connection;
    let host = null;
    try { host = new URL(/^https?:\/\//i.test(ariUrl) ? ariUrl : `http://${ariUrl}`).hostname; } catch (e) { /* not set */ }
    if (!host || ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) host = null;
    res.json({ extension: me.sip_extension, username: `agent-${me.sip_extension}`, secret: me.sip_secret, host });
  } catch (err) {
    console.error('SIP login error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ---- Admin user management ----

const admin = [authenticate, requireRole('admin')];

router.get('/users', admin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ${USER_FIELDS},
              ARRAY(SELECT c.name FROM campaign_agents ca JOIN campaigns c ON c.id = ca.campaign_id
                    WHERE ca.user_id = users.id ORDER BY c.name) AS campaigns
       FROM users ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Update a user's role, full name and/or phone extension.
router.put('/users/:userId', admin, async (req, res) => {
  try {
    const { role } = req.body;
    const ext = cleanExtension(req.body.sip_extension);
    const fullName = cleanFullName(req.body.full_name);
    if (role !== undefined && !ROLES.includes(role)) {
      return res.status(400).json({ error: 'Invalid role.' });
    }
    if (ext === false) {
      return res.status(400).json({ error: 'Extension must be 2–10 digits.' });
    }
    if (role !== undefined && Number(req.params.userId) === req.user.id && role !== 'admin') {
      return res.status(400).json({ error: 'You cannot remove your own admin role.' });
    }
    const result = await pool.query(
      `UPDATE users
       SET role = COALESCE($1, role),
           sip_extension = CASE WHEN $2 THEN $3 ELSE sip_extension END,
           full_name = CASE WHEN $5 THEN $6 ELSE full_name END
       WHERE id = $4
       RETURNING ${USER_FIELDS}`,
      [role ?? null, ext !== undefined, ext ?? null, req.params.userId, fullName !== undefined, fullName ?? null]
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
    const ext = cleanExtension(req.body.sip_extension);
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (!ROLES.includes(role)) {
      return res.status(400).json({ error: 'Invalid role.' });
    }
    if (ext === false) {
      return res.status(400).json({ error: 'Extension must be 2–10 digits.' });
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (username, full_name, email, password, role, sip_extension)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${USER_FIELDS}`,
      [String(username).trim(), cleanFullName(req.body.full_name) ?? null, optionalEmail(req.body.email), hashedPassword, role, ext ?? null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (duplicateError(err, res)) return;
    console.error('Admin create user error:', err);
    res.status(500).json({ error: 'Server error.' });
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
