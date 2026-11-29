// node server/test/privileges.test.js
const assert = require('assert');
const { can, effective, cleanPrivileges } = require('../lib/privileges');

const admin = { role: 'admin', privileges: {} };
const agent = { role: 'agent', privileges: {} };

// Defaults keep today's behavior.
assert.strictEqual(can(admin, 'manage_users'), true);
assert.strictEqual(can(agent, 'edit_cells'), true);
assert.strictEqual(can(agent, 'insert_delete_rows'), false);
// Switched off / on by the System Administrator.
assert.strictEqual(can({ ...admin, privileges: { manage_users: false } }, 'manage_users'), false);
assert.strictEqual(can({ ...agent, privileges: { insert_delete_rows: true } }, 'insert_delete_rows'), true);
// Another role's privilege is never granted; the System Administrator has all.
assert.strictEqual(can(agent, 'manage_users'), false);
assert.strictEqual(can({ ...admin, is_system_admin: true, privileges: { manage_users: false } }, 'manage_users'), true);
// Only the role's keys, only booleans.
assert.deepStrictEqual(cleanPrivileges('agent', { export: false, manage_users: true, edit_cells: 'no' }), { export: false });
assert.deepStrictEqual(effective({ ...agent, privileges: { export: false } }), { edit_cells: true, export: false, insert_delete_rows: false });
assert.strictEqual(can(agent, 'export'), false); // agents didn't download before
// Agents without Edit cells: only the softphone's columns.
const { softphoneColumns } = require('../lib/leads');
const cols = softphoneColumns({ 0: 'Name', 1: 'Call Disposition', 2: 'Dialing Time', 3: 'Phone' }, { dialingTime: ['dialing time'], wrapUp: ['Call Disposition'] });
assert.deepStrictEqual([...cols].sort(), [1, 2]);
console.log('privileges: ok');
