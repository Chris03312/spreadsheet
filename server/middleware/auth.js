const jwt = require('jsonwebtoken');
const pool = require('../db/pool');
const { getAccess, canManage } = require('../lib/access');

// Verifies the JWT, then checks the account still exists (a deleted user is
// locked out at once). Role and name come from the token: an admin's change
// to them applies at the user's next sign-in (see routes/auth.js).
async function userFromToken(token) {
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  const { rows } = await pool.query(
    'SELECT id, username, full_name, role, privileges, is_system_admin FROM users WHERE id = $1',
    [decoded.id]
  );
  if (!rows[0]) return null;
  return {
    ...rows[0],
    role: decoded.role || rows[0].role,
    full_name: decoded.full_name !== undefined ? decoded.full_name : rows[0].full_name,
  };
}

async function authenticate(req, res, next) {
  const header = req.headers.authorization;
  const token = header && header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Access denied. No token provided.' });
  }
  try {
    const user = await userFromToken(token);
    if (!user) return res.status(401).json({ error: 'Account no longer exists.' });
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid token.' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Not authenticated.' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions.' });
    }
    next();
  };
}

// Settings and admin accounts: only the System Administrator may change them
// (users.is_system_admin; checked in the database, so it applies at once).
async function isSystemAdminUser(userId) {
  const { rows } = await pool.query('SELECT is_system_admin FROM users WHERE id = $1', [userId]);
  return !!(rows[0] && rows[0].is_system_admin);
}

async function requireSystemAdmin(req, res, next) {
  try {
    if (!req.user || !(await isSystemAdminUser(req.user.id))) {
      return res.status(403).json({ error: 'Only the System Administrator can change these settings.' });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
}

// Reading stays open to admins; any change needs the System Administrator.
const changesNeedSystemAdmin = (req, res, next) => (req.method === 'GET' ? next() : requireSystemAdmin(req, res, next));

// Access to the spreadsheet in req.params.id. level:
//   'view'   – anyone who can open it (admin, owner, assigned agent)
//   'manage' – admin or owner (structure, tabs, rename, delete)
// Sets req.spreadsheetAccess.
function requireSpreadsheetAccess(level = 'view') {
  return async (req, res, next) => {
    try {
      const access = await getAccess(req.user, req.params.id);
      if (!access) return res.status(404).json({ error: 'Spreadsheet not found.' });
      if (level === 'manage' && !canManage(access)) {
        return res.status(403).json({ error: 'Only an admin or the file\'s owner can do this.' });
      }
      req.spreadsheetAccess = access;
      next();
    } catch (err) {
      console.error('Access check error:', err);
      res.status(500).json({ error: 'Server error checking access.' });
    }
  };
}

module.exports = { authenticate, requireRole, requireSpreadsheetAccess, userFromToken, requireSystemAdmin, changesNeedSystemAdmin, isSystemAdminUser };
