// node server/test/rateLimit.js — the per-address API limit.
const assert = require('assert');
const { rateLimit } = require('../lib/rateLimit');

const limit = rateLimit({ perMinute: 3 });
const call = (ip) => {
  let status = 200;
  const res = { setHeader() {}, status(s) { status = s; return { json() {} }; } };
  limit({ ip }, res, () => {});
  return status;
};
assert.deepStrictEqual([1, 2, 3, 4].map(() => call('10.0.0.1')), [200, 200, 200, 429], 'the 4th request in a minute is refused');
assert.strictEqual(call('10.0.0.2'), 200, 'other computers are counted separately');
console.log('Rate limit tests passed');
process.exit(0);
