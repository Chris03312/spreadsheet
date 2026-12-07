// node server/test/dialingRule.test.js
const assert = require('assert');
const { minutesAway } = require('../lib/dialingRule');

const now = new Date('2026-11-25T17:10:00Z'); // 01:10:00 on the 26th in the Philippines (the default)
assert.strictEqual(minutesAway('12:12:00', now, 'America/New_York'), 2, 'the office timezone decides');
assert.strictEqual(minutesAway('2026-11-25 12:08:00', now, 'America/New_York'), 2);
assert.strictEqual(minutesAway('2026-11-25T17:08:00Z', now, 'America/New_York'), 2);
assert.strictEqual(minutesAway('01:12:00', now), 2);
assert.strictEqual(minutesAway('1:10', now), 0);
assert.strictEqual(minutesAway('01:20:00', now), 10);
assert.strictEqual(minutesAway('00:58:30', now), 11.5);
assert.strictEqual(minutesAway('23:59:00', now), 71, 'compared around midnight');
assert.strictEqual(minutesAway('2026-11-26 01:08:00', now), 2, 'full date and time');
assert.strictEqual(minutesAway('25:00', now), null);
assert.strictEqual(minutesAway('soon', now), null);
console.log('dialing rule tests passed');
