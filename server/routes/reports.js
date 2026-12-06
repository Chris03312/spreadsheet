// Admin reports: Extract to Excel, activity and the live floor.
// Mounted behind authenticate + admin in index.js.
const express = require('express');
const pool = require('../db/pool');
const path = require('path');
const { Worker } = require('worker_threads');
const rowOrder = require('../lib/rowOrder');
const { headerKey, matchingTabs } = require('../lib/extract');
const { getActiveCalls } = require('../softphone');
const { getSetting, setSetting } = require('../lib/settings');

const router = express.Router();

// ---- Extract to Excel --------------------------------------------------------
// Rows from the ticked tabs of a campaign's spreadsheets (lib/extract.js). The
// rows are built in a worker thread with its own memory cap, so a big report
// never freezes or crashes the server for the agents.
const MAX_EXTRACTS = 2; // at once
const EXTRACT_MEMORY_MB = 2048;
let extractsRunning = 0;

// Resolves with the extract as a JSON string ({ columns, rows }).
function runExtractWorker(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, '..', 'workers', 'extractWorker.js'), {
      workerData: data,
      resourceLimits: { maxOldGenerationSizeMb: EXTRACT_MEMORY_MB },
    });
    let settled = false;
    worker.once('message', (msg) => {
      settled = true;
      if (msg.ok) resolve(msg.json);
      else reject(new Error(msg.message));
    });
    worker.once('error', (err) => { if (!settled) { settled = true; reject(err); } });
    worker.once('exit', (code) => { if (!settled) { settled = true; reject(new Error(`Extract worker stopped (code ${code})`)); } });
  });
}

// sheets=1,2,3 limits it to those tabs; uploaded_from/uploaded_to to spreadsheets uploaded those days.
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const extractParams = (q) => {
  const ids = String(q.sheets || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return {
    campaignId: Number(q.campaign_id),
    sheetIds: ids.length ? ids : null,
    upFrom: isDay(q.uploaded_from) ? q.uploaded_from : null,
    upTo: isDay(q.uploaded_to) ? q.uploaded_to : null,
  };
};

// GET ?campaign_id=[&uploaded_from=&uploaded_to=] → the column names found (for the picker) and the
// spreadsheets with their tabs ({ id, name, tabs: [{ id, name, headers }] }) to pick from.
router.get('/extract/headers', async (req, res) => {
  const params = extractParams(req.query);
  if (!Number.isInteger(params.campaignId)) return res.status(400).json({ error: 'Choose a campaign.' });
  try {
    const tabs = await matchingTabs({ ...params, sheetIds: null });
    const list = new Map();
    tabs.forEach((t) => {
      if (!list.has(t.spreadsheetId)) list.set(t.spreadsheetId, { id: t.spreadsheetId, name: t.spreadsheet, tabs: [] });
      list.get(t.spreadsheetId).tabs.push({ id: t.sheetId, name: t.tab, headers: [...t.header.values()].filter(Boolean) });
    });
    const seen = new Map(); // key -> first spelling
    tabs.forEach((t) => t.header.forEach((text) => { if (text && !seen.has(headerKey(text))) seen.set(headerKey(text), text); }));
    res.json({
      spreadsheets: new Set(tabs.map((t) => t.spreadsheet)).size,
      tabs: tabs.length,
      headers: [...seen.values()],
      list: [...list.values()],
    });
  } catch (err) {
    console.error('Extract headers error:', err.message);
    res.status(500).json({ error: 'Failed to read the spreadsheets.' });
  }
});

// GET ?campaign_id=&require=&columns=a|b|c[&sheets=1,2][&uploaded_from=&uploaded_to=][&from=YYYY-MM-DD&to=YYYY-MM-DD]
// → { columns, rows }: only the chosen columns, in that order. Only rows with a value
// in `require`; with from/to, only rows whose `require` cell was last saved in that range.
router.get('/extract', async (req, res) => {
  const params = extractParams(req.query);
  const columns = String(req.query.columns || '').split('|').map((c) => c.trim()).filter(Boolean);
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? new Date(`${v}T00:00:00`).getTime() : null); // server's local day
  const from = day(req.query.from);
  const toDay = day(req.query.to);
  const until = toDay ? toDay + 86400000 : null;
  if (!Number.isInteger(params.campaignId) || !headerKey(req.query.require) || !columns.length) {
    return res.status(400).json({ error: 'Choose a campaign, a required column and at least one column.' });
  }
  if (extractsRunning >= MAX_EXTRACTS) {
    return res.status(429).json({ error: 'Other reports are being built right now. Try again in a moment.' });
  }
  extractsRunning += 1;
  try {
    const json = await runExtractWorker({ params, require: String(req.query.require), columns, from, until });
    res.type('application/json').send(json);
  } catch (err) {
    console.error('Extract error:', err.message);
    res.status(500).json({ error: /memory/i.test(err.message)
      ? 'This report is too big. Tick fewer tabs or columns, or set a date range.'
      : 'Failed to build the extract.' });
  } finally {
    extractsRunning -= 1;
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
// GET ?user_id=&spreadsheet_id=&type=edit|reverted|sheet&q=<text>&before=<ISO time> → up to 100.
// q: matches the values, the detail, the tab or spreadsheet name, or the person.
const ACTIVITY_PAGE = 100;
router.get('/activity', async (req, res) => {
  const type = String(req.query.type || '');
  const userId = Number(req.query.user_id) || null;
  const spreadsheetId = Number(req.query.spreadsheet_id) || null;
  const before = req.query.before && !Number.isNaN(Date.parse(req.query.before)) ? new Date(req.query.before) : null;
  const q = String(req.query.q || '').trim().slice(0, 200);
  // Same filters for both sources: $1 user, $2 spreadsheet, $3 before, $4 search text (ILIKE pattern).
  const common = (a) => `($1::int IS NULL OR ${a}.user_id = $1) AND ($2::int IS NULL OR ${a}.spreadsheet_id = $2)
                         AND ($3::timestamp IS NULL OR ${a}.created_at < $3)`;
  const like = (...cols) => `($4::text IS NULL OR ${cols.map((c) => `${c} ILIKE $4`).join(' OR ')})`;
  const escaped = q.replace(/[\\%_]/g, (m) => `\\${m}`); // % and _ typed are literal, not wildcards
  const params = [userId, spreadsheetId, before, q ? `%${escaped}%` : null];
  try {
    const [cells, events] = await Promise.all([
      type === 'sheet' ? { rows: [] } : pool.query(
        `SELECT 'cell' AS kind, h.id, h.spreadsheet_id, h.sheet_id, h.row_index, h.col_index, h.old_value, h.new_value, h.note, h.source, h.created_at,
                sp.name AS spreadsheet, sh.name AS tab, u.username, u.full_name
         FROM cell_history h
         JOIN spreadsheets sp ON sp.id = h.spreadsheet_id
         LEFT JOIN sheets sh ON sh.id = h.sheet_id
         LEFT JOIN users u ON u.id = h.user_id
         WHERE ${common('h')} AND ${like('h.old_value', 'h.new_value', 'h.source', 'sh.name', 'sp.name', 'u.username', 'u.full_name')}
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
         WHERE ${common('a')} AND a.action <> '' AND ${like('a.detail', 'a.action', 'sp.name', 'u.username', 'u.full_name')}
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
              MAX(cl.ended_at) AS last_call,
              ARRAY(SELECT c.name FROM campaign_agents ca JOIN campaigns c ON c.id = ca.campaign_id
                    WHERE ca.user_id = u.id ORDER BY c.name) AS campaigns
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
