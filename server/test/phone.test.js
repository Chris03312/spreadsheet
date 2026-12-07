// node server/test/phone.test.js
const assert = require('assert');
const { normalizePhone, dialableNumber } = require('../lib/phone');

const ok = {
  '09171234567': '09171234567',
  '+639171234567': '09171234567',
  '639171234567': '09171234567',
  '9171234567': '09171234567', // Excel dropped the leading 0
  '0917 123 4567': '09171234567',
  '+63 917-123-4567': '09171234567',
  '(0917) 123.4567': '09171234567',
  1002: '1002', // agent extension
};
const bad = ['', '0917123456', '091712345678', '08171234567', '+6309171234567', '+1 555 123 4567', '0288881234', 'abc', null, '1234567'];

Object.entries(ok).forEach(([input, want]) => assert.strictEqual(normalizePhone(input), want, input));
bad.forEach((input) => assert.strictEqual(normalizePhone(input), null, String(input)));
// The dialer sends what was typed, without separators.
Object.entries({
  '+639171234567': '+639171234567', '639171234567': '639171234567', '09171234567': '09171234567',
  '+63 917-123-4567': '+639171234567', '639171234567;': '639171234567', '09171234567;': '09171234567',
  9171234567: '09171234567', // Excel dropped the leading 0
  '0288881234': '0288881234', '+1 555 123 4567': '+15551234567', '*143#': '*143#', 1002: '1002', abc: '',
}).forEach(([input, want]) => assert.strictEqual(dialableNumber(input), want, input));
console.log('phone tests passed');
