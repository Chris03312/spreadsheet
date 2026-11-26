// Call statistics for admins: per-agent, per-campaign and the live floor.
// Mounted behind authenticate + admin in index.js.
const express = require('express');
const pool = require('../db/pool');
const rowOrder = require('../lib/rowOrder');
const { getActiveCalls } = require('../softphone');
const { getSetting, setSetting } = require('../lib/settings');

const router = express.Router();

function rangeWhere(query, alias = 'cl') {
  const where = ['1=1'];
  const params = [];
  if (query.from) { params.push(query.from); where.push(`${alias}.ended_at >= $${params.length}::timestamptz`); }
  if (query.to) { params.push(query.to); where.push(`${alias}.ended_at < ($${params.length}::date + 1)`); }
  if (query.spreadsheetId) { params.push(Number(query.spreadsheetId)); where.push(`${alias}.spreadsheet_id = $${params.length}`); }
  return { where, params };
}

async function agentStats(query) {
  const { where, params } = rangeWhere(query);
  const result = await pool.query(
    `SELECT
       u.id AS user_id,
       COALESCE(u.username, '(unknown)') AS username,
       COUNT(cl.id)::int AS total_calls,
       COALESCE(SUM(CASE WHEN cl.call_state = 'completed' THEN 1 ELSE 0 END), 0)::int AS completed,
       COALESCE(SUM(CASE WHEN cl.call_state IN ('no_answer','failed','busy') THEN 1 ELSE 0 END), 0)::int AS missed,
       COALESCE(SUM(CASE WHEN cl.direction = 'outbound' THEN 1 ELSE 0 END), 0)::int AS outbound,
       COALESCE(SUM(CASE WHEN cl.direction = 'inbound' THEN 1 ELSE 0 END), 0)::int AS inbound,
       COALESCE(SUM(cl.talk_duration), 0)::int AS talk_time_sec,
       COALESCE(ROUND(AVG(NULLIF(cl.talk_duration, 0))), 0)::int AS avg_talk_sec,
       MIN(cl.ended_at) AS first_call,
       MAX(cl.ended_at) AS last_call
     FROM call_logs cl
     LEFT JOIN users u ON cl.user_id = u.id
     WHERE ${where.join(' AND ')}
     GROUP BY u.id, u.username
     ORDER BY total_calls DESC`,
    params
  );
  return result.rows;
}

async function campaignStats(query) {
  const { where, params } = rangeWhere(query);
  const result = await pool.query(
    `SELECT
       c.id AS campaign_id,
       COALESCE(c.name, 'No campaign') AS campaign_name,
       COUNT(cl.id)::int AS total_calls,
       COALESCE(SUM(CASE WHEN cl.call_state = 'completed' THEN 1 ELSE 0 END), 0)::int AS completed,
       COALESCE(SUM(CASE WHEN cl.call_state IN ('no_answer','failed','busy') THEN 1 ELSE 0 END), 0)::int AS missed,
       COALESCE(SUM(cl.talk_duration), 0)::int AS talk_time_sec,
       COUNT(DISTINCT cl.user_id)::int AS agents,
       MAX(cl.ended_at) AS last_call
     FROM call_logs cl
     LEFT JOIN spreadsheets s ON s.id = cl.spreadsheet_id
     LEFT JOIN campaigns c ON c.id = s.campaign_id
     WHERE ${where.join(' AND ')}
     GROUP BY c.id, c.name
     ORDER BY total_calls DESC`,
    params
  );
  return result.rows;
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csv(rows, columns, fileName, res) {
  let text = columns.join(',') + '\n';
  for (const row of rows) text += columns.map((c) => csvCell(row[c])).join(',') + '\n';
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.send(text);
}

router.get('/agents', async (req, res) => {
  try {
    res.json(await agentStats(req.query));
  } catch (err) {
    console.error('Error computing agent report:', err.message);
    res.status(500).json({ error: 'Failed to compute agent report.' });
  }
});

router.get('/agents/csv', async (req, res) => {
  try {
    const rows = await agentStats(req.query);
    csv(rows, ['username', 'total_calls', 'completed', 'missed', 'outbound', 'inbound', 'talk_time_sec', 'avg_talk_sec', 'first_call', 'last_call'], 'agent-report.csv', res);
  } catch (err) {
    console.error('Error exporting agent report:', err.message);
    res.status(500).json({ error: 'Failed to export agent report.' });
  }
});

router.get('/campaigns', async (req, res) => {
  try {
    res.json(await campaignStats(req.query));
  } catch (err) {
    console.error('Error computing campaign report:', err.message);
    res.status(500).json({ error: 'Failed to compute campaign report.' });
  }
});

router.get('/campaigns/csv', async (req, res) => {
  try {
    const rows = await campaignStats(req.query);
    csv(rows, ['campaign_name', 'agents', 'total_calls', 'completed', 'missed', 'talk_time_sec', 'last_call'], 'campaign-report.csv', res);
  } catch (err) {
    console.error('Error exporting campaign report:', err.message);
    res.status(500).json({ error: 'Failed to export campaign report.' });
  }
});

// ---- Extract (e.g. HARDPHONE) ----------------------------------------------
// Rows from every tab of every spreadsheet in a campaign whose name contains
// `match`, keeping only rows with a value in the `require` column, as the
// chosen columns. Columns are matched by header text, ignoring case and spacing.
const headerKey = (v) => String(v ?? '').replace(/[\s ]+/g, ' ').trim().toLowerCase();
const likePattern = (s) => `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Every cell of the matching spreadsheets' tabs, grouped per tab:
// [{ spreadsheet, tab, header: Map(col -> text), rows: Map(row -> Map(col -> value)) }].
async function matchingTabs(campaignId, match) {
  const { rows: stored } = await pool.query(
    `SELECT sp.name AS spreadsheet, sh.id AS sheet_id, sh.name AS tab, sh.position,
            c.row_index, c.col_index, c.value, c.updated_at
     FROM spreadsheets sp
     JOIN sheets sh ON sh.spreadsheet_id = sp.id
     JOIN cells c ON c.sheet_id = sh.id AND c.spreadsheet_id = sp.id
     WHERE sp.campaign_id = $1 AND sp.name ILIKE $2
     ORDER BY sp.name, sh.position, c.row_index, c.col_index`,
    [campaignId, likePattern(match)]
  );
  // Cells are stored by row id: put them in screen order (row 0 = the header row).
  const rows = (await rowOrder.withPositions(stored))
    .filter((r) => r.row_index >= 0)
    .sort((a, b) => a.spreadsheet.localeCompare(b.spreadsheet) || a.position - b.position || a.sheet_id - b.sheet_id
      || a.row_index - b.row_index || a.col_index - b.col_index);
  const tabs = new Map();
  for (const r of rows) {
    if (!tabs.has(r.sheet_id)) tabs.set(r.sheet_id, { spreadsheet: r.spreadsheet, tab: r.tab, header: new Map(), rows: new Map(), at: new Map() });
    const t = tabs.get(r.sheet_id);
    if (r.row_index === 0) t.header.set(r.col_index, String(r.value || '').trim());
    else {
      if (!t.rows.has(r.row_index)) t.rows.set(r.row_index, new Map());
      t.rows.get(r.row_index).set(r.col_index, r.value || '');
      t.at.set(`${r.row_index}:${r.col_index}`, r.updated_at); // for the date range
    }
  }
  return [...tabs.values()];
}

const extractParams = (q) => ({
  campaignId: Number(q.campaign_id),
  match: String(q.match || '').trim(),
});

// GET ?campaign_id=&match= → the column names found (for the picker).
router.get('/extract/headers', async (req, res) => {
  const { campaignId, match } = extractParams(req.query);
  if (!Number.isInteger(campaignId) || !match) return res.status(400).json({ error: 'Choose a campaign and a name to match.' });
  try {
    const tabs = await matchingTabs(campaignId, match);
    const seen = new Map(); // key -> first spelling
    tabs.forEach((t) => t.header.forEach((text) => { if (text && !seen.has(headerKey(text))) seen.set(headerKey(text), text); }));
    res.json({
      spreadsheets: new Set(tabs.map((t) => t.spreadsheet)).size,
      tabs: tabs.length,
      headers: [...seen.values()],
    });
  } catch (err) {
    console.error('Extract headers error:', err.message);
    res.status(500).json({ error: 'Failed to read the spreadsheets.' });
  }
});

// GET ?campaign_id=&match=&require=&columns=a|b|c[&from=YYYY-MM-DD&to=YYYY-MM-DD]
// → { columns, rows } with Spreadsheet, Tab and Row first. Only rows with a value
// in `require`; with from/to, only rows whose `require` cell was last saved in that range.
router.get('/extract', async (req, res) => {
  const { campaignId, match } = extractParams(req.query);
  const required = headerKey(req.query.require);
  const columns = String(req.query.columns || '').split('|').map((c) => c.trim()).filter(Boolean);
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? new Date(`${v}T00:00:00`) : null); // server's local day
  const from = day(req.query.from);
  const toDay = day(req.query.to);
  const until = toDay ? new Date(toDay.getTime() + 86400000) : null;
  if (!Number.isInteger(campaignId) || !match || !required || !columns.length) {
    return res.status(400).json({ error: 'Choose a campaign, a name to match, a required column and at least one column.' });
  }
  try {
    const tabs = await matchingTabs(campaignId, match);
    const out = [];
    for (const t of tabs) {
      const colOf = new Map();
      t.header.forEach((text, col) => { if (!colOf.has(headerKey(text))) colOf.set(headerKey(text), col); });
      const requiredCol = colOf.get(required);
      if (requiredCol === undefined) continue; // this tab has no such column
      const picked = columns.map((c) => colOf.get(headerKey(c)));
      t.rows.forEach((cells, row) => {
        if (!String(cells.get(requiredCol) || '').trim()) return;
        const at = t.at.get(`${row}:${requiredCol}`);
        if ((from && !(at >= from)) || (until && !(at < until))) return;
        out.push([t.spreadsheet, t.tab, row + 1, ...picked.map((col) => (col === undefined ? '' : cells.get(col) || ''))]);
      });
    }
    res.json({ columns: ['Spreadsheet', 'Tab', 'Row', ...columns], rows: out });
  } catch (err) {
    console.error('Extract error:', err.message);
    res.status(500).json({ error: 'Failed to build the extract.' });
  }
});

// Saved extract options, shared by all admins:
// [{ name, campaignId, match, required, columns: [] }].
router.get('/extract/presets', async (req, res) => {
  try {
    res.json(await getSetting('extract_presets', []));
  } catch (err) {
    res.status(500).json({ error: 'Failed to load saved reports.' });
  }
});

router.put('/extract/presets', async (req, res) => {
  const list = Array.isArray(req.body) ? req.body : null;
  const text = (v, max) => String(v ?? '').trim().slice(0, max);
  if (!list || list.length > 100) return res.status(400).json({ error: 'Send a list of up to 100 saved reports.' });
  const clean = list
    .map((p) => ({
      name: text(p && p.name, 80),
      campaignId: Number(p && p.campaignId) || null,
      match: text(p && p.match, 100),
      required: text(p && p.required, 200),
      columns: (Array.isArray(p && p.columns) ? p.columns : []).map((c) => text(c, 200)).filter(Boolean).slice(0, 300),
    }))
    .filter((p) => p.name && p.columns.length);
  try {
    res.json(await setSetting('extract_presets', clean));
  } catch (err) {
    console.error('Save extract presets error:', err.message);
    res.status(500).json({ error: 'Failed to save.' });
  }
});

// Activity across all spreadsheets, newest first: cell changes (cell_history)
// plus sheet events (activity_log: rows/columns inserted or deleted, tabs added,
// renamed or deleted, versions restored, formatting, comments, create/duplicate).
// GET ?user_id=&spreadsheet_id=&type=edit|reverted|sheet&before=<ISO time> → up to 100.
const ACTIVITY_PAGE = 100;
router.get('/activity', async (req, res) => {
  const type = String(req.query.type || '');
  const userId = Number(req.query.user_id) || null;
  const spreadsheetId = Number(req.query.spreadsheet_id) || null;
  const before = req.query.before && !Number.isNaN(Date.parse(req.query.before)) ? new Date(req.query.before) : null;
  // Same filters for both sources: $1 user, $2 spreadsheet, $3 before.
  const common = (a) => `($1::int IS NULL OR ${a}.user_id = $1) AND ($2::int IS NULL OR ${a}.spreadsheet_id = $2)
                         AND ($3::timestamp IS NULL OR ${a}.created_at < $3)`;
  const params = [userId, spreadsheetId, before];
  try {
    const [cells, events] = await Promise.all([
      type === 'sheet' ? { rows: [] } : pool.query(
        `SELECT 'cell' AS kind, h.id, h.spreadsheet_id, h.sheet_id, h.row_index, h.col_index, h.old_value, h.new_value, h.note, h.created_at,
                sp.name AS spreadsheet, sh.name AS tab, u.username, u.full_name
         FROM cell_history h
         JOIN spreadsheets sp ON sp.id = h.spreadsheet_id
         LEFT JOIN sheets sh ON sh.id = h.sheet_id
         LEFT JOIN users u ON u.id = h.user_id
         WHERE ${common('h')}
           ${type === 'reverted' ? 'AND h.note IS NOT NULL' : type === 'edit' ? 'AND h.note IS NULL' : ''}
         ORDER BY h.created_at DESC LIMIT ${ACTIVITY_PAGE}`,
        params
      ),
      type === 'edit' || type === 'reverted' ? { rows: [] } : pool.query(
        `SELECT 'event' AS kind, a.id, a.spreadsheet_id, a.action, a.detail, a.created_at,
                sp.name AS spreadsheet, u.username, u.full_name
         FROM activity_log a
         JOIN spreadsheets sp ON sp.id = a.spreadsheet_id
         LEFT JOIN users u ON u.id = a.user_id
         WHERE ${common('a')} AND a.action <> ''
         ORDER BY a.created_at DESC LIMIT ${ACTIVITY_PAGE}`,
        params
      ),
    ]);
    // shortcut: events in the same millisecond as a page's last one can be skipped by "Show older"; fine for a feed.
    const rows = [...(await rowOrder.withPositions(cells.rows)), ...events.rows] // cell rows as people see them
      .sort((x, y) => new Date(y.created_at) - new Date(x.created_at))
      .slice(0, ACTIVITY_PAGE);
    res.json(rows);
  } catch (err) {
    console.error('Activity error:', err.message);
    res.status(500).json({ error: 'Failed to load activity.' });
  }
});

// Live floor: every agent plus today's totals and any call happening now.
router.get('/live', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT u.id AS user_id, u.username, u.full_name, u.role,
              COUNT(cl.id)::int AS calls_today,
              COALESCE(SUM(CASE WHEN cl.call_state = 'completed' THEN 1 ELSE 0 END), 0)::int AS completed_today,
              COALESCE(SUM(cl.talk_duration), 0)::int AS talk_time_today,
              MAX(cl.ended_at) AS last_call
       FROM users u
       LEFT JOIN call_logs cl
         ON cl.user_id = u.id AND cl.ended_at >= CURRENT_DATE
       WHERE u.role = 'agent'
       GROUP BY u.id, u.username, u.full_name, u.role
       ORDER BY u.username`
    );
    const active = new Map(getActiveCalls().map((c) => [c.userId, c]));
    const agents = rows.map((r) => {
      const call = active.get(r.user_id) || null;
      return {
        ...r,
        status: call ? call.status : 'idle',
        active_call: call,
      };
    });
    res.json({
      generated_at: new Date().toISOString(),
      active_count: agents.filter((a) => a.status !== 'idle').length,
      agents,
    });
  } catch (err) {
    console.error('Error loading live floor:', err.message);
    res.status(500).json({ error: 'Failed to load live floor.' });
  }
});

module.exports = router;
