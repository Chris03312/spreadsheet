// Dialing Time rule: an agent may only enter a Dialing Time within N minutes of
// the real current time (Admin → Call Settings, 0 = off), so call times can't
// be faked. Times are compared in the server's local time zone (set the server
// to the office's zone, e.g. Asia/Manila, as the Linux guide does).
const pool = require('../db/pool');
const { ridsForRead } = require('./rowOrder');
const { getSetting } = require('./settings');

const headerKey = (v) => String(v ?? '').replace(/[\s ]+/g, ' ').trim().toLowerCase();

// Minutes between `value` and `now`; null when it isn't a time at all.
// "HH:MM" / "HH:MM:SS" are times of day (compared around midnight too);
// values with a full date ("2026-11-25 23:12:37") are compared as instants.
function minutesAway(value, now = new Date()) {
  const s = String(value).trim();
  const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (t) {
    const [h, m, sec] = [Number(t[1]), Number(t[2]), Number(t[3] || 0)];
    if (h > 23 || m > 59 || sec > 59) return null;
    const given = h * 60 + m + sec / 60;
    const current = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const diff = Math.abs(given - current);
    return Math.min(diff, 1440 - diff);
  }
  if (/\d{4}/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) return Math.abs(d - now) / 60000;
  }
  return null;
}

/**
 * Splits an agent's cell edits into the ones to save and the ones to refuse.
 * cells: [{ row, col, value }]. Returns { allowed, refused, windowMinutes }.
 */
async function applyDialingRule(spreadsheetId, sheetId, cells) {
  const rules = await getSetting('call_rules', {});
  const windowMinutes = Number(rules && rules.dialingTimeWindowMinutes) || 0;
  if (windowMinutes <= 0) return { allowed: cells, refused: [], windowMinutes };
  const fragments = ((await getSetting('call_columns', {})).dialingTime || []).filter(Boolean);
  if (!fragments.length) return { allowed: cells, refused: [], windowMinutes };

  // cells are by position; the header is the row at position 0 (lib/rowOrder.js).
  const [headerRid] = await ridsForRead(sheetId, [0]);
  const { rows } = await pool.query(
    'SELECT col_index, value FROM cells WHERE spreadsheet_id = $1 AND sheet_id = $2 AND row_index = $3',
    [spreadsheetId, sheetId, headerRid ?? -1]
  );
  const dialCols = new Set(rows.filter((r) => fragments.some((f) => headerKey(r.value).includes(f))).map((r) => r.col_index));
  if (!dialCols.size) return { allowed: cells, refused: [], windowMinutes };

  const allowed = [];
  const refused = [];
  const now = new Date();
  for (const c of cells) {
    const value = String(c.value ?? '');
    if (Number(c.row) > 0 && dialCols.has(Number(c.col)) && value.trim() !== '') {
      const away = minutesAway(value, now);
      if (away === null || away > windowMinutes) {
        refused.push(c);
        continue;
      }
    }
    allowed.push(c);
  }
  return { allowed, refused, windowMinutes };
}

module.exports = { applyDialingRule, minutesAway };
