// Per-user privileges, switched on/off by the System Administrator (Admin →
// Users → Edit). users.privileges stores only what was changed; anything not
// stored uses the role's default below, so existing accounts keep working as
// before. The System Administrator always has every privilege.
const DEFAULTS = {
  admin: { manage_users: true, manage_campaigns: true, manage_sheets: true, view_reports: true },
  agent: { edit_cells: true, export: false, insert_delete_rows: false },
};

// What a 403 says for each privilege.
const DENIED = {
  manage_users: 'You don’t have the privilege to manage users.',
  manage_campaigns: 'You don’t have the privilege to manage campaigns.',
  manage_sheets: 'You don’t have the privilege to upload, delete or move spreadsheets.',
  view_reports: 'You don’t have the privilege to see reports and activity.',
  edit_cells: 'View only: you can look at this sheet and make calls, but not change it.',
  export: 'You don’t have the privilege to download sheets.',
  insert_delete_rows: 'You don’t have the privilege to insert or delete rows.',
};

/** user: { role, privileges, is_system_admin }. Unknown keys for the role are false. */
function can(user, key) {
  if (!user) return false;
  if (user.is_system_admin) return true;
  const defaults = DEFAULTS[user.role] || {};
  if (!(key in defaults)) return false;
  const set = user.privileges || {};
  return typeof set[key] === 'boolean' ? set[key] : defaults[key];
}

/** Every privilege of the user's role, resolved (sent to the browser as user.can). */
function effective(user) {
  return Object.fromEntries(Object.keys(DEFAULTS[user && user.role] || {}).map((k) => [k, can(user, k)]));
}

/** Keeps only this role's keys with true/false values. */
function cleanPrivileges(role, raw) {
  const defaults = DEFAULTS[role] || {};
  const out = {};
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(defaults)) if (typeof raw[k] === 'boolean') out[k] = raw[k];
  }
  return out;
}

/** Route guard: 403 unless the signed-in user has `key`. */
function requirePrivilege(key) {
  return (req, res, next) => (can(req.user, key) ? next() : res.status(403).json({ error: DENIED[key] }));
}

/**
 * Route guard for sheet changes other than typing (formatting, merges, rows,
 * layout, comments). View-only agents (Edit cells off) are refused; the
 * softphone still saves call results through the cells route. Runs after
 * requireSpreadsheetAccess, which sets req.spreadsheetAccess.
 */
function requireSheetEdit(req, res, next) {
  if (req.spreadsheetAccess === 'agent' && !can(req.user, 'edit_cells')) return res.status(403).json({ error: DENIED.edit_cells });
  next();
}

module.exports = { DEFAULTS, DENIED, can, effective, cleanPrivileges, requirePrivilege, requireSheetEdit };
