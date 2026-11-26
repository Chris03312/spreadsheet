// node server/test/leads.test.js
const assert = require('assert');
const { leadColumns, buildLeads, isMine } = require('../lib/leads');

const headers = { 0: 'Customer Name', 1: ' Mobile Number ', 2: 'Call Result', 3: 'Assigned Agent', 4: 'Notes' };

// Fallback fragments when Call Settings are empty.
assert.deepStrictEqual(leadColumns(headers, {}), { phone: [1], outcome: [2], name: [0], assignee: [3] });
// Admin-configured fragments win over the fallbacks.
assert.deepStrictEqual(leadColumns(headers, { phone: ['notes'], outcome: [] }).phone, [4]);

const cols = leadColumns(headers, {});
const cells = [
  { row_index: 1, col_index: 0, value: 'Ana' }, { row_index: 1, col_index: 1, value: '0917' }, { row_index: 1, col_index: 3, value: 'Juan Cruz' },
  { row_index: 2, col_index: 4, value: 'only a note' }, // no queue column -> skipped
  { row_index: 3, col_index: 1, value: '0918' }, { row_index: 3, col_index: 2, value: 'Answered' },
];
assert.deepStrictEqual(buildLeads(cells, cols), [
  { row: 1, phone: '0917', name: 'Ana', outcome: '', owner: 'juan cruz' },
  { row: 3, phone: '0918', name: '', outcome: 'Answered', owner: '' },
]);

assert.strictEqual(isMine('juan cruz', { full_name: 'Juan Cruz', username: 'jc' }), true);
assert.strictEqual(isMine('juan cruz', { full_name: 'Maria', username: 'maria' }), false);
assert.strictEqual(isMine('', { full_name: 'Juan Cruz' }), false);
console.log('leads tests passed');
