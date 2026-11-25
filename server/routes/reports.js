// Call statistics for admins: per-agent, per-campaign and the live floor.
// Mounted behind authenticate + admin in index.js.
const express = require('express');
const pool = require('../db/pool');
const { getActiveCalls } = require('../softphone');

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
