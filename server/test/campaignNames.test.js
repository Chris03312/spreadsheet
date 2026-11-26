// node server/test/campaignNames.test.js
const assert = require('assert');
const { splitCampaignNames, matchCampaigns } = require('../lib/campaignNames');

assert.deepStrictEqual(splitCampaignNames('MPL, MEC'), ['MPL', 'MEC']);
assert.deepStrictEqual(splitCampaignNames(' MPL;mec ;  MPL,, '), ['MPL', 'mec'], 'semicolons, spaces, duplicates');
assert.deepStrictEqual(splitCampaignNames(''), []);
assert.deepStrictEqual(splitCampaignNames(undefined), []);

const campaigns = [{ id: 1, name: 'MPL' }, { id: 2, name: 'MEC' }, { id: 11, name: 'Hard  Phone' }];
assert.deepStrictEqual(matchCampaigns('mpl, MEC', campaigns), { ids: [1, 2], unknown: [] }, 'case-insensitive');
assert.deepStrictEqual(matchCampaigns('hard phone', campaigns), { ids: [11], unknown: [] }, 'extra spaces ignored');
assert.deepStrictEqual(matchCampaigns('MPL, MXX', campaigns), { ids: [1], unknown: ['MXX'] }, 'unknown names reported');
assert.deepStrictEqual(matchCampaigns('', campaigns), { ids: [], unknown: [] }, 'no campaigns is fine');
console.log('campaign name tests passed');
