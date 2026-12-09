// Which SIM number an SMS blast is checked under (no database): node server/test/sendingNumber.test.js
const assert = require('assert');
const { sendingNumber } = require('../routes/sms');

const A = '09171111111';
const B = '09182222222';
const sim = (slot, number, sending) => ({ slot, number, sending });

// Two SIMs, one saved number.
assert.strictEqual(sendingNumber({ sim1: A, sim2: null }, [sim(1, null, true), sim(2, null)]), A, 'sending SIM 1 with its number saved');
assert.strictEqual(sendingNumber({ sim1: A, sim2: null }, [sim(1, null), sim(2, null, true)]), null, "blank sending SIM 2 never borrows SIM 1's number");
assert.strictEqual(sendingNumber({ sim1: A, sim2: null }, [sim(1, null), sim(2, B, true)]), B, 'blank but the phone reads it');
assert.strictEqual(sendingNumber({ sim1: A, sim2: B }, [sim(1, null), sim(2, null, true)]), B, 'saved number of the sending slot');

// One SIM in the phone: the one saved number is its number, whichever box.
assert.strictEqual(sendingNumber({ sim1: A, sim2: null }, [sim(2, null)]), A, 'typed in SIM 1, card in slot 2');
assert.strictEqual(sendingNumber({ sim1: null, sim2: B }, [sim(1, null, true)]), B, 'typed in SIM 2, card in slot 1');
assert.strictEqual(sendingNumber({ sim1: null, sim2: null }, [sim(1, null, true)]), null, 'nothing saved or read');

// The phone can't list its SIMs: SIM 1, else SIM 2.
assert.strictEqual(sendingNumber({ sim1: A, sim2: B }, []), A);
assert.strictEqual(sendingNumber({ sim1: null, sim2: B }, null), B);
console.log('sending number tests passed');
