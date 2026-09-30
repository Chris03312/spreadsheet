// End-to-end smoke test against a RUNNING server + its database.
//   PORT=5055 node server/index.js      (in one terminal)
//   BASE=http://localhost:5055 npm run test:smoke
// Creates throwaway users/campaigns/spreadsheets prefixed "smoke_" and deletes them after.
const assert = require('assert');
const { io } = require('socket.io-client');
const pool = require('../db/pool');

const BASE = process.env.BASE || 'http://localhost:5000';
const tag = `smoke_${Date.now()}`;

async function api(token, method, path, body, extra = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  return { status: res.status, data };
}

async function register(name, fullName) {
  const r = await api(null, 'POST', '/api/auth/register', { username: name, password: 'secret123', full_name: fullName });
  assert.strictEqual(r.status, 201, `register ${name}: ${JSON.stringify(r.data)}`);
  assert.strictEqual(r.data.user.role, 'agent', 'new accounts are agents');
  return r.data;
}

// Cells as { 'r:c': value } plus the visibleRows the server reported.
async function cellsOf(token, id, sheet) {
  const r = await api(token, 'GET', `/api/spreadsheets/${id}/sheets/${sheet}/cells`);
  if (r.status !== 200) return { status: r.status };
  const grid = {};
  r.data.cells.forEach((c) => { grid[`${c.row_index}:${c.col_index}`] = c.value; });
  return { status: 200, grid, visibleRows: r.data.visibleRows, agentCol: r.data.agentCol };
}

const firstSheet = async (token, id) => (await api(token, 'GET', `/api/spreadsheets/${id}/sheets`)).data[0].id;
const edit = (token, base, cells, extra) => api(token, 'PUT', `${base}/cells`, { cells }, extra);

async function joined(token, spreadsheetId, sheetId) {
  const s = io(BASE, { auth: { token }, transports: ['websocket'] });
  await new Promise((resolve) => {
    s.on('access-granted', resolve);
    s.emit('join-spreadsheet', { spreadsheetId, sheetId });
  });
  s.got = [];
  s.onAny((event, data) => s.got.push({ event, data }));
  return s;
}

async function main() {
  const admin = (await api(null, 'POST', '/api/auth/register', { username: `${tag}_admin`, password: 'secret123' })).data;
  await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [admin.user.id]);
  const agentA = await register(`${tag}_ann`, 'Ann Agent');
  const agentB = await register(`${tag}_ben`, 'Ben Agent');
  const outsider = await register(`${tag}_cy`, 'Cy Outsider');
  const [A, U, B, C] = [admin.token, agentA.token, agentB.token, outsider.token];

  // ---- Logins required ----
  assert.strictEqual((await api(null, 'GET', '/api/spreadsheets/1/call-logs')).status, 401, 'call logs need login');
  assert.strictEqual((await api(null, 'GET', '/api/recordings/x')).status, 401, 'recordings need login');

  // ---- Campaigns + agent assignment ----
  assert.strictEqual((await api(U, 'POST', '/api/campaigns', { name: `${tag}_X` })).status, 403, 'only admins create campaigns');
  const camp = (await api(A, 'POST', '/api/campaigns', { name: `${tag}_Loans` })).data;
  assert.strictEqual((await api(A, 'PUT', `/api/campaigns/${camp.id}/agents`, { user_ids: [agentA.user.id, agentB.user.id] })).status, 200);
  assert.deepStrictEqual((await api(U, 'GET', '/api/campaigns')).data.map((c) => c.id), [camp.id], 'agents list only their campaigns');
  assert.strictEqual((await api(C, 'GET', '/api/campaigns')).data.length, 0);
  assert.strictEqual((await api(A, 'POST', '/api/spreadsheets', { name: `${tag} nocamp` })).status, 400, 'admin files need a campaign');

  // Admin uploads a lead list with an Agent column.
  const leads = [['Name', 'Phone', 'Agent'], ['L1', '111', 'Ann Agent'], ['L2', '222', 'ben agent'], ['L3', '333', ' ann agent '], ['L4', '444', '']];
  const up = await api(A, 'POST', `/api/spreadsheets/upload?campaign_id=${camp.id}`, {
    name: `${tag} Leads`,
    sheets: [{ name: 'Leads', cells: leads.flatMap((r, i) => r.map((v, c) => ({ row: i, col: c, value: v }))) }],
  });
  assert.strictEqual(up.status, 201, JSON.stringify(up.data));
  const sp = up.data;
  const sheet = await firstSheet(A, sp.id);
  const base = `/api/spreadsheets/${sp.id}/sheets/${sheet}`;

  // ---- Row visibility ----
  const seenA = await cellsOf(U, sp.id, sheet);
  assert.deepStrictEqual(seenA.visibleRows, [0, 1, 3], 'agent sees header + rows with their full name (case/space-insensitive)');
  assert.strictEqual(seenA.agentCol, 2);
  assert.ok(!('2:0' in seenA.grid) && !('4:0' in seenA.grid), "no other agents' or unassigned rows");
  assert.deepStrictEqual((await cellsOf(B, sp.id, sheet)).visibleRows, [0, 2]);
  assert.strictEqual((await cellsOf(C, sp.id, sheet)).status, 404, 'agent outside the campaign cannot open it');
  assert.strictEqual((await cellsOf(A, sp.id, sheet)).visibleRows, null, 'admin sees every row');
  assert.ok(!(await api(C, 'GET', '/api/spreadsheets')).data.some((s) => s.id === sp.id), 'not listed for outsiders');

  // ---- What agents may change ----
  assert.strictEqual((await edit(U, base, [{ row_index: 1, col_index: 1, value: '999' }])).status, 200, 'edit own row');
  assert.strictEqual((await edit(U, base, [{ row_index: 2, col_index: 1, value: 'x' }])).status, 403, "not another agent's row");
  assert.strictEqual((await edit(U, base, [{ row_index: 1, col_index: 2, value: 'Ben Agent' }])).status, 403, 'not the Agent column');
  assert.strictEqual((await edit(U, base, [{ row_index: 0, col_index: 0, value: 'x' }])).status, 403, 'not the header');
  assert.strictEqual((await api(U, 'POST', `${base}/structure`, { axis: 'row', index: 1, count: 1 })).status, 403, 'no row insert/delete');
  assert.strictEqual((await api(U, 'POST', `/api/spreadsheets/${sp.id}/sheets`, { name: 'x' })).status, 403, 'no new tabs');
  assert.strictEqual((await api(U, 'POST', `/api/spreadsheets/${sp.id}/comments`, { sheet_id: sheet, row_index: 2, col_index: 0, comment: 'x' })).status, 403, "no comments on others' rows");
  assert.strictEqual((await api(U, 'POST', `/api/spreadsheets/${sp.id}/comments`, { sheet_id: sheet, row_index: 1, col_index: 0, comment: 'called' })).status, 201);
  assert.strictEqual((await api(B, 'GET', `/api/spreadsheets/${sp.id}/comments?sheet_id=${sheet}`)).data.length, 0, "comments on Ann's rows hidden from Ben");

  // ---- Live updates only reach viewers of that row ----
  const [sa, sb, sadm] = await Promise.all([joined(U, sp.id, sheet), joined(B, sp.id, sheet), joined(A, sp.id, sheet)]);
  await edit(U, base, [{ row_index: 3, col_index: 1, value: '321' }], { 'X-Socket-Id': sa.id });
  await new Promise((r) => setTimeout(r, 300));
  const changed = (s) => s.got.filter((g) => g.event === 'cells-batch-changed');
  assert.strictEqual(changed(sadm).length, 1, 'admin sees the edit live');
  assert.strictEqual(changed(sb).length, 0, "Ben never receives Ann's rows");
  assert.strictEqual(changed(sa).length, 0, 'sender gets no echo');

  // Admin reassigns L4 to Ben: everyone reloads and Ben now sees it.
  await edit(A, base, [{ row_index: 4, col_index: 2, value: 'Ben Agent' }]);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(sb.got.some((g) => g.event === 'sheet-reload'), 'reassignment triggers reload');
  assert.deepStrictEqual((await cellsOf(B, sp.id, sheet)).visibleRows, [0, 2, 4]);
  [sa, sb, sadm].forEach((s) => s.close());

  // Admin structure change still shifts rows (and what agents see follows).
  assert.strictEqual((await api(A, 'POST', `${base}/structure`, { axis: 'row', index: 1, count: 1 })).status, 200);
  assert.deepStrictEqual((await cellsOf(U, sp.id, sheet)).visibleRows, [0, 2, 4], "Ann's rows moved down one");

  // ---- Sheet without an Agent column: whole sheet, cells only ----
  const plain = (await api(A, 'POST', '/api/spreadsheets', { name: `${tag} Plain`, campaign_id: camp.id })).data;
  const plainSheet = await firstSheet(A, plain.id);
  await edit(A, `/api/spreadsheets/${plain.id}/sheets/${plainSheet}`, [{ row_index: 0, col_index: 0, value: 'Note' }, { row_index: 5, col_index: 0, value: 'hi' }]);
  assert.strictEqual((await cellsOf(U, plain.id, plainSheet)).visibleRows, null, 'no Agent column = all rows');
  assert.strictEqual((await edit(U, `/api/spreadsheets/${plain.id}/sheets/${plainSheet}`, [{ row_index: 5, col_index: 0, value: 'ok' }])).status, 200);

  // ---- Agents' own files: private, but admins see them ----
  const mine = (await api(U, 'POST', '/api/spreadsheets', { name: `${tag} Ann notes` })).data;
  assert.ok(mine && mine.id, 'agents can create their own file');
  assert.strictEqual((await api(B, 'GET', `/api/spreadsheets/${mine.id}`)).status, 404, "other agents can't open it");
  assert.ok((await api(A, 'GET', '/api/spreadsheets')).data.some((s) => s.id === mine.id), 'admin lists agent files');
  const mineSheet = await firstSheet(A, mine.id);
  assert.strictEqual((await edit(A, `/api/spreadsheets/${mine.id}/sheets/${mineSheet}`, [{ row_index: 0, col_index: 0, value: 'admin was here' }])).status, 200, 'admin can edit agent files');
  assert.strictEqual((await api(U, 'POST', `/api/spreadsheets/${mine.id}/sheets`, { name: 'Tab 2' })).status, 201, 'owners manage their own file');

  // ---- Dropdowns: campaign list replaces universal for the same column ----
  const dd = (body) => api(A, 'PUT', '/api/spreadsheets/dropdowns', body);
  await dd({ column_header: `${tag} Result`, options: ['a', 'b'] });
  await dd({ campaign_id: camp.id, column_header: `${tag} result`, options: ['x'] });
  const eff = (await api(U, 'GET', `/api/spreadsheets/${sp.id}/dropdowns`)).data.find((d) => d.column_header.toLowerCase() === `${tag} result`);
  assert.deepStrictEqual(eff.options, ['x'], 'campaign overrides universal');
  assert.strictEqual((await api(U, 'GET', '/api/spreadsheets/dropdowns')).status, 403, 'only admins edit dropdowns');
  assert.strictEqual((await api(A, 'DELETE', `/api/campaigns/${camp.id}`)).status, 409, 'campaign in use cannot be deleted');

  // ---- Users: full name, extension, deletion ----
  assert.strictEqual((await api(A, 'PUT', `/api/auth/users/${agentA.user.id}`, { sip_extension: '7101', full_name: 'Ann A. Agent' })).status, 200);
  assert.strictEqual((await api(A, 'PUT', `/api/auth/users/${agentB.user.id}`, { sip_extension: '7101' })).status, 409, 'extension is unique');
  assert.strictEqual((await api(A, 'PUT', `/api/auth/users/${agentB.user.id}`, { role: 'viewer' })).status, 400, 'old roles are gone');
  assert.strictEqual((await api(U, 'GET', '/api/auth/me')).data.full_name, 'Ann A. Agent');
  assert.strictEqual((await api(B, 'POST', '/api/scheduled-calls/batch-dial', { spreadsheetId: sp.id, sheetId: sheet, rows: [{ phone_number: '123' }] })).status, 400, 'no extension = cannot dial');
  const cols = await api(U, 'GET', '/api/settings/call-columns');
  assert.ok(Array.isArray(cols.data.agent), 'agent column names configurable');
  assert.strictEqual((await api(U, 'GET', '/api/admin/asterisk-config')).status, 403);

  await api(A, 'DELETE', `/api/auth/users/${outsider.user.id}`);
  assert.strictEqual((await api(C, 'GET', '/api/spreadsheets')).status, 401, 'deleted user token rejected');

  console.log('smoke test passed');
}

main()
  .catch((err) => {
    console.error('SMOKE TEST FAILED:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.query('DELETE FROM spreadsheets WHERE name LIKE $1', [`${tag}%`]);
    await pool.query('DELETE FROM column_dropdowns WHERE column_header ILIKE $1', [`${tag}%`]);
    await pool.query('DELETE FROM campaigns WHERE name LIKE $1', [`${tag}%`]);
    await pool.query('DELETE FROM users WHERE username LIKE $1', [`${tag}%`]);
    await pool.end();
  });
