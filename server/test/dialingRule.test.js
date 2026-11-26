// node server/test/dialingRule.test.js
const assert = require('assert');
const { minutesAway } = require('../lib/dialingRule');

const now = new Date(2026, 10, 26, 1, 10, 0); // 01:10:00 local time
assert.strictEqual(minutesAway('01:12:00', now), 2);
assert.strictEqual(minutesAway('1:10', now), 0);
assert.strictEqual(minutesAway('01:20:00', now), 10);
assert.strictEqual(minutesAway('00:58:30', now), 11.5);
assert.strictEqual(minutesAway('23:59:00', now), 71, 'compared around midnight');
assert.strictEqual(minutesAway('2026-11-26 01:08:00', now), 2, 'full date and time');
assert.strictEqual(minutesAway('25:00', now), null);
assert.strictEqual(minutesAway('soon', now), null);
console.log('dialing rule tests passed');
