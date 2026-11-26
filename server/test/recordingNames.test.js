// node server/test/recordingNames.test.js
const assert = require('assert');
const { namePart, isRecordingName } = require('../lib/recordings');

assert.strictEqual(namePart('Christian Catalan'), 'Christian-Catalan');
assert.strictEqual(namePart('AGT-0001-CHRISTIAN.C'), 'AGT-0001-CHRISTIAN-C', 'dots become dashes');
assert.strictEqual(namePart('José  Peña'), 'Jose-Pena', 'accents dropped, spaces collapsed');
assert.strictEqual(namePart('  ../evil/name  '), 'evil-name', 'no path characters');
assert.strictEqual(namePart(null), '');
assert.ok(namePart('x'.repeat(200)).length <= 60);
// A full readable name is still a valid recording name for the player route.
assert.ok(isRecordingName(`${namePart('Christian Catalan')}_${namePart('MARIVIC ALVARADO')}_09917805826_20261126-221504.m4a`));
assert.ok(isRecordingName('admin_09918933458_20261125-221128-2.m4a'));

console.log('recordingNames tests passed');
