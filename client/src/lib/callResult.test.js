import { callResultFor, isCompletePtp } from './callResult';

test('call result follows what the phone reported', () => {
  expect(callResultFor({ answered: true, rang: true, agentHungUp: true })).toBe('Talked - Hang_up_by_Agent');
  expect(callResultFor({ answered: true, rang: true, agentHungUp: false })).toBe('Talked - Hang_up_by_Contact');
  expect(callResultFor({ answered: false, rang: true })).toBe('Contact_Unanswered - No_Answer');
  expect(callResultFor({ answered: false, rang: false })).toBe('Contact_Unanswered - No_RingBack_Tone');
});

test('a complete PTP form marks the row', () => {
  const fields = [{ header: 'call disposition' }, { header: 'party' }, { header: 'remarks' }];
  const form = (...v) => (f) => v[fields.indexOf(f)];
  expect(isCompletePtp(fields, form('Right Party – Promise to Pay', 'PTP', 'will pay Friday'))).toBe(true);
  expect(isCompletePtp(fields, form('RPC - Promise to Pay', 'PTP', ''))).toBe(false); // a field left empty
  expect(isCompletePtp(fields, form('Right Party – No Promise to Pay', 'PTP', 'x'))).toBe(false);
  expect(isCompletePtp(fields, form('Right Party – Promise to Pay', 'RPC', 'x'))).toBe(false);
  expect(isCompletePtp([{ header: 'party' }], () => 'PTP')).toBe(false); // no disposition column
});
