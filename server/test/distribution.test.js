const assert = require('assert');
const { isAgentNameHeader, blockSizes } = require('../lib/distribution');

for (const h of ['Agent', 'AGENT', ' agent ', 'AGENT NAME', 'Agent Name', 'AGENT_NAME', 'Agent_Name', ' agent  name ']) assert.ok(isAgentNameHeader(h), h);
for (const h of ['Assigned Agent', 'Agent ID', 'AGENT NAME 2', 'Agents', '', null]) assert.ok(!isAgentNameHeader(h), String(h));

assert.deepStrictEqual(blockSizes(600, 3), [200, 200, 200]);
assert.deepStrictEqual(blockSizes(10, 3), [4, 3, 3]);
assert.deepStrictEqual(blockSizes(2, 3), [1, 1, 0]);
assert.deepStrictEqual(blockSizes(5, 0), []);

console.log('distribution tests passed');
