// Agent distribution (Admin → Spreadsheets): presets of agents, and filling a
// spreadsheet's Agent column with them in equal blocks from the top.
// Mounted at /api/distribution behind authenticate + admin + manage_sheets.
const express = require('express');
const pool = require('../db/pool');
const { getTimezone } = require('../lib/timezone');
const rowOrder = require('../lib/rowOrder');
const { invalidateSheet } = require('../lib/sheetCache');
const { upsertCells, touchSpreadsheet, logActivity } = require('../lib/cells');
const { isAgentNameHeader, blockSizes } = require('../lib/distribution');

const router = express.Router();

const cleanName = (name) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
const idList = (raw) => (Array.isArray(raw) ? [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : null);

function nameTaken(err, res) {
  if (err.code !== '23505') return false;
  res.status(409).json({ error: 'A preset with that name already exists.' });
  return true;
}

// ---- Presets -----------------------------------------------------------------

router.get('/presets', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, name, user_ids FROM agent_presets ORDER BY lower(name)');
    res.json(rows);
  } catch (err) {
    console.error('List presets error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/presets', async (req, res) => {
  const name = cleanName(req.body.name);
  const userIds = idList(req.body.user_ids);
  if (!name) return res.status(400).json({ error: 'Give the preset a name.' });
  if (!userIds || !userIds.length) return res.status(400).json({ error: 'Pick at least one agent.' });
  try {
    const { rows: [preset] } = await pool.query(
      'INSERT INTO agent_presets (name, user_ids, updated_by) VALUES ($1, $2, $3) RETURNING id, name, user_ids',
      [name, userIds, req.user.id]
    );
    res.status(201).json(preset);
  } catch (err) {
    if (nameTaken(err, res)) return;
    console.error('Create preset error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Rename and/or change the agents of a preset.
router.put('/presets/:presetId', async (req, res) => {
  const name = req.body.name === undefined ? null : cleanName(req.body.name);
  const userIds = req.body.user_ids === undefined ? null : idList(req.body.user_ids);
  if (name === '') return res.status(400).json({ error: 'Give the preset a name.' });
  if (userIds && !userIds.length) return res.status(400).json({ error: 'Pick at least one agent.' });
  if (req.body.user_ids !== undefined && !userIds) return res.status(400).json({ error: 'user_ids must be a list.' });
  try {
    const { rows: [preset] } = await pool.query(
      `UPDATE agent_presets SET name = COALESCE($1, name), user_ids = COALESCE($2, user_ids), updated_by = $3, updated_at = NOW()
       WHERE id = $4 RETURNING id, name, user_ids`,
      [name, userIds, req.user.id, req.params.presetId]
    );
    if (!preset) return res.status(404).json({ error: 'Preset not found.' });
    res.json(preset);
  } catch (err) {
    if (nameTaken(err, res)) return;
    console.error('Update preset error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.delete('/presets/:presetId', async (req, res) => {
  try {
    const { rowCount } = await pool.query('DELETE FROM agent_presets WHERE id = $1', [req.params.presetId]);
    if (!rowCount) return res.status(404).json({ error: 'Preset not found.' });
    res.json({ message: 'Preset deleted.' });
  } catch (err) {
    console.error('Delete preset error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ---- Sheets and distributing -------------------------------------------------

// The tab's agent name column (null when it has none) and its data rows: row
// ids, top to bottom, of every row below the header with a value in any other
// column. Fully blank rows get no agent.
async function sheetTargets(spreadsheetId, sheetId) {
  const order = await rowOrder.getOrder(sheetId);
  if (!order.rids.length) return { agentCol: null, rids: [] };
  const { rows: header } = await pool.query(
    'SELECT col_index, value FROM cells WHERE spreadsheet_id = $1 AND sheet_id = $2 AND row_index = $3 ORDER BY col_index',
    [spreadsheetId, sheetId, order.rids[0]]
  );
  const col = header.find((h) => isAgentNameHeader(h.value));
  if (!col) return { agentCol: null, rids: [] };
  const { rows } = await pool.query(
    `SELECT DISTINCT row_index FROM cells
     WHERE spreadsheet_id = $1 AND sheet_id = $2 AND col_index <> $3 AND btrim(value) <> ''`,
    [spreadsheetId, sheetId, col.col_index]
  );
  const rids = rows.map((r) => r.row_index)
    .filter((rid) => (order.pos.get(rid) ?? 0) > 0) // not the header, not a deleted row
    .sort((a, b) => order.pos.get(a) - order.pos.get(b));
  return { agentCol: col.col_index, rids };
}

// The spreadsheet's latest distribution (activity log): { id, by, at } or null.
async function lastDistribution(db, spreadsheetId) {
  const { rows: [last] } = await db.query(
    `SELECT a.id, COALESCE(NULLIF(btrim(u.full_name), ''), u.username, 'someone') AS by, a.created_at AS at
     FROM activity_log a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.spreadsheet_id = $1 AND a.action = 'distribute_agents'
     ORDER BY a.id DESC LIMIT 1`,
    [spreadsheetId]
  );
  return last || null;
}

// The spreadsheet's campaign and its agents: { id, name, agent_ids } or null
// (no campaign: any agent may be picked).
async function sheetCampaign(db, spreadsheetId) {
  const { rows: [c] } = await db.query(
    `SELECT c.id, c.name,
            COALESCE((SELECT array_agg(ca.user_id) FROM campaign_agents ca WHERE ca.campaign_id = c.id), '{}') AS agent_ids
     FROM spreadsheets s JOIN campaigns c ON c.id = s.campaign_id
     WHERE s.id = $1`,
    [spreadsheetId]
  );
  return c || null;
}

// A spreadsheet's tabs, with their agent name column and row count, and its
// last distribution (the browser sends its id back to spot a newer one).
router.get('/spreadsheets/:id/sheets', async (req, res) => {
  try {
    const { rows: sheets } = await pool.query(
      'SELECT id, name FROM sheets WHERE spreadsheet_id = $1 ORDER BY position, id',
      [req.params.id]
    );
    const out = [];
    for (const s of sheets) {
      const { agentCol, rids } = await sheetTargets(req.params.id, s.id);
      out.push({ id: s.id, name: s.name, has_agent_column: agentCol !== null, rows: rids.length });
    }
    res.json({ sheets: out, last: await lastDistribution(pool, req.params.id), campaign: await sheetCampaign(pool, req.params.id) });
  } catch (err) {
    console.error('Distribution sheets error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Advisory lock namespace for "distributing this spreadsheet" (key 2 = its id).
const LOCK_NS = 7301;

// Body: { sheet_ids: [...], user_ids: [...] (agents in block order),
// seen_last_id: the last distribution the admin was shown (null for none),
// force: true to go ahead although someone distributed since }.
// Replaces the agent name on every data row of each tab; no other column changes.
// One distribution per spreadsheet at a time: a second admin gets 409 busy, and
// one who hasn't seen the latest distribution gets 409 conflict to confirm first.
router.post('/spreadsheets/:id/distribute', async (req, res) => {
  const sheetIds = idList(req.body.sheet_ids);
  const userIds = idList(req.body.user_ids);
  if (!sheetIds || !sheetIds.length) return res.status(400).json({ error: 'Pick at least one sheet.' });
  if (!userIds || !userIds.length) return res.status(400).json({ error: 'Pick at least one agent.' });
  const spreadsheetId = Number(req.params.id);
  const seenLastId = req.body.seen_last_id == null ? null : Number(req.body.seen_last_id);

  const client = await pool.connect();
  const fail = async (status, body) => { await client.query('ROLLBACK'); return res.status(status).json(body); };
  try {
    await client.query('BEGIN');
    const { rows: [{ ok }] } = await client.query('SELECT pg_try_advisory_xact_lock($1, $2) AS ok', [LOCK_NS, spreadsheetId]);
    if (!ok) return fail(409, { busy: true, error: 'Another admin is distributing this spreadsheet right now. Try again in a moment.' });
    const last = await lastDistribution(client, spreadsheetId);
    if (last && last.id !== seenLastId && req.body.force !== true) {
      return fail(409, { conflict: true, last, error: `${last.by} distributed this spreadsheet at ${new Date(last.at).toLocaleString('en-US', { timeZone: await getTimezone() })}.` });
    }

    const { rows: agents } = await pool.query(
      "SELECT id, COALESCE(NULLIF(btrim(full_name), ''), username) AS name FROM users WHERE id = ANY($1) AND role = 'agent'",
      [userIds]
    );
    const nameById = new Map(agents.map((a) => [a.id, a.name]));
    const names = userIds.filter((id) => nameById.has(id)).map((id) => nameById.get(id));
    if (names.length !== userIds.length) return fail(400, { error: 'Some picked users are not agents any more. Reload and pick again.' });
    // A campaign's spreadsheet goes only to that campaign's agents.
    const campaign = await sheetCampaign(client, spreadsheetId);
    if (campaign && userIds.some((id) => !campaign.agent_ids.includes(id))) {
      return fail(400, { error: `Only agents in the campaign "${campaign.name}" can get this spreadsheet's rows. Reload and pick again.` });
    }

    const { rows: sheets } = await pool.query(
      'SELECT id, name FROM sheets WHERE spreadsheet_id = $1 AND id = ANY($2)',
      [spreadsheetId, sheetIds]
    );
    if (sheets.length !== sheetIds.length) return fail(404, { error: 'Sheet not found in this spreadsheet.' });

    const plans = [];
    for (const s of sheets) {
      const { agentCol, rids } = await sheetTargets(spreadsheetId, s.id);
      if (agentCol === null) return fail(400, { error: `"${s.name}" has no Agent column.` });
      const sizes = blockSizes(rids.length, names.length);
      const cells = [];
      let at = 0;
      sizes.forEach((size, i) => {
        for (const rid of rids.slice(at, at + size)) cells.push({ row: rid, col: agentCol, value: names[i], formula: null });
        at += size;
      });
      plans.push({ sheet: s, cells, counts: names.map((n, i) => ({ agent: n, rows: sizes[i] })) });
    }

    for (const p of plans) {
      invalidateSheet(p.sheet.id);
      await upsertCells(client, spreadsheetId, p.sheet.id, p.cells, req.user.id, { skipBlank: false, history: true, source: 'distribution' });
    }
    await touchSpreadsheet(spreadsheetId, client);
    const total = plans.reduce((n, p) => n + p.cells.length, 0);
    await logActivity(spreadsheetId, req.user.id, 'distribute_agents', `${total} rows to ${names.join(', ')}`, client);
    await client.query('COMMIT');

    const { emitToSheet } = require('../socket'); // lazy: socket.js loads after routes
    for (const p of plans) {
      invalidateSheet(p.sheet.id);
      emitToSheet(p.sheet.id, 'sheet-reload', { reason: 'distribution', updatedBy: req.user.username });
    }
    res.json({ total, sheets: plans.map((p) => ({ id: p.sheet.id, name: p.sheet.name, counts: p.counts })) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Distribute error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Server error.' });
  } finally {
    client.release();
  }
});

module.exports = router;
