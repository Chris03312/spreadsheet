// Per-agent call statistics (admin only). Mounted behind authenticate + admin.
const express = require('express');
const pool = require('../db/pool');

const router = express.Router();

// GET /api/reports/agents?from=&to=&spreadsheetId=
async function agentStats(query) {
  const { from, to, spreadsheetId } = query;
  const where = ['1=1'];
  const params = [];
  if (from) { params.push(from); where.push(`cl.ended_at >= $${params.length}::timestamptz`); }
  if (to) { params.push(to); where.push(`cl.ended_at < ($${params.length}::date + 1)`); }
  if (spreadsheetId) { params.push(Number(spreadsheetId)); where.push(`cl.spreadsheet_id = $${params.length}`); }

  const result = await pool.query(
    `SELECT
       u.id AS user_id,
       COALESCE(u.username, '(unknown)') AS username,
       COUNT(cl.id)::int AS total_calls,
       COALESCE(SUM(CASE WHEN cl.call_state = 'completed' THEN 1 ELSE 0 END), 0)::int AS completed,
       COALESCE(SUM(CASE WHEN cl.call_state IN ('no_answer','failed') THEN 1 ELSE 0 END), 0)::int AS missed,
       COALESCE(SUM(CASE WHEN cl.direction = 'outbound' THEN 1 ELSE 0 END), 0)::int AS outbound,
       COALESCE(SUM(CASE WHEN cl.direction = 'inbound' THEN 1 ELSE 0 END), 0)::int AS inbound,
       COALESCE(SUM(cl.talk_duration), 0)::int AS talk_time_sec,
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

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

router.get('/agents', async (req, res) => {
  try {
    res.json(await agentStats(req.query));
  } catch (err) {
    console.error('Error computing agent report:', err.message);
    res.status(500).json({ error: 'Failed to compute agent report' });
  }
});

router.get('/agents/csv', async (req, res) => {
  try {
    const rows = await agentStats(req.query);
    let csv = 'user,total_calls,completed,missed,outbound,inbound,talk_time_sec,avg_talk_sec\n';
    for (const r of rows) {
      const avg = r.total_calls ? Math.round(r.talk_time_sec / r.total_calls) : 0;
      csv += `${csvCell(r.username)},${r.total_calls},${r.completed},${r.missed},${r.outbound},${r.inbound},${r.talk_time_sec},${avg}\n`;
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="agent-report.csv"');
    res.send(csv);
  } catch (err) {
    console.error('Error exporting agent report:', err.message);
    res.status(500).json({ error: 'Failed to export agent report' });
  }
});

module.exports = router;
