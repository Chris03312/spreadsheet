const pool = require('../db/pool');

// Who can open a spreadsheet (agent-centric model):
//   'admin' – admins, on every spreadsheet (including agents' own files)
//   'owner' – whoever created it (an agent's own file is private to them + admins)
//   'agent' – an admin-created spreadsheet in a campaign the agent is assigned to;
//             in sheets with an Agent column they only see their own rows (lib/rows.js)
//   null    – no access (or not found)
async function getAccess(user, spreadsheetId) {
  const id = Number(spreadsheetId);
  if (!Number.isInteger(id)) return null;

  const { rows } = await pool.query(
    `SELECT s.created_by,
            (s.created_by IS NULL OR cu.role = 'admin') AS admin_made,
            EXISTS (SELECT 1 FROM campaign_agents ca
                    WHERE ca.campaign_id = s.campaign_id AND ca.user_id = $2) AS assigned
     FROM spreadsheets s
     LEFT JOIN users cu ON cu.id = s.created_by
     WHERE s.id = $1`,
    [id, user.id]
  );
  if (rows.length === 0) return null;
  const s = rows[0];
  if (user.role === 'admin') return 'admin';
  if (s.created_by === user.id) return 'owner';
  if (s.admin_made && s.assigned) return 'agent';
  return null;
}

// Admins and owners manage a spreadsheet: structure, tabs, rename, delete.
const canManage = (access) => access === 'admin' || access === 'owner';

module.exports = { getAccess, canManage };
