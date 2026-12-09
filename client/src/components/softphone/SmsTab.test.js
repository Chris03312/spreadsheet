import { parseNumbers, blastTime, awaitingSim, loadDraft, saveDraft, seriesStatus } from './SmsTab';

test('contact numbers: semicolons, new lines or both', () => {
  const two = ['09171234567', '09181234567'];
  ['09171234567;\n09181234567;', '09171234567;\r\n09181234567;\r\n', '09171234567; 09181234567', '09171234567\n09181234567', '09171234567,09181234567']
    .forEach((text) => expect(parseNumbers(text)).toEqual(two));
  expect(parseNumbers('09171234567;\n+63 917 123 4567;\n12345;')).toEqual(['09171234567']); // repeat and invalid skipped
});

test('estimated time of a blast: the delay of every number added up', () => {
  expect(blastTime(1, 3)).toBe('3 seconds');
  expect(blastTime(20, 3)).toBe('1 minute');
  expect(blastTime(25, 3)).toBe('1 minute 15 seconds');
  expect(blastTime(500, 5)).toBe('41 minutes 40 seconds');
  expect(blastTime(1200, 3)).toBe('1 hour');
  expect(blastTime(1500, 3)).toBe('1 hour 15 minutes');
});

test('a finished blast is followed until the SIM reports every number', () => {
  expect(awaitingSim({ running: false, total: 2, handed: 2, sent: 1, failed: 0 })).toBe(true); // last one still "sending"
  expect(awaitingSim({ running: false, total: 2, handed: 2, sent: 1, failed: 1 })).toBe(false);
  expect(awaitingSim({ running: false, total: 9, handed: 2, sent: 2, failed: 0 })).toBe(false); // cancelled
  expect(awaitingSim({ running: true, total: 2, handed: 1, sent: 0, failed: 0 })).toBe(false);
  expect(awaitingSim(null)).toBe(false);
});

test('an unsent SMS is kept per account', () => {
  const draft = { message: 'Hi', templateId: '7', numbersText: '09171234567;', delaySec: 5 };
  saveDraft('smsDraft:a', draft);
  expect(loadDraft('smsDraft:a')).toEqual(draft);
  const empty = { message: '', templateId: '', numbersText: '', delaySec: 3 };
  expect(loadDraft('smsDraft:b')).toEqual(empty);
  sessionStorage.setItem('smsDraft:b', 'not json');
  expect(loadDraft('smsDraft:b')).toEqual(empty);
});

test('series status in the send confirmation: listed series send, unknown ones need approval', () => {
  const [value, tone] = [(g) => seriesStatus(g)[0], (g) => seriesStatus(g)[1]];
  const unknown = (status) => ({ ok: status === 'approved', number: '09051112222', kind: null, request: status ? { status } : null });
  expect(seriesStatus(null)).toEqual(['Checking…', 'wait', '']);
  expect(value({ ok: true, number: '09381112222', kind: 'bad' })).toBe('Allowed (bad series 0938)');
  expect(value({ ok: true, number: '09171112222', kind: 'good' })).toBe('Allowed (good series 0917)');
  expect(tone({ ok: true, number: '09381112222', kind: 'bad' })).toBe('ok');
  expect(value(unknown('approved'))).toBe('Approved for today (unknown series 0905)');
  expect(tone(unknown('approved'))).toBe('ok');
  expect(value(unknown('pending'))).toBe('Waiting for approval (unknown series 0905)');
  expect(tone(unknown('pending'))).toBe('wait');
  expect(value(unknown('rejected'))).toBe('Rejected (unknown series 0905)');
  expect(value(unknown('revoked'))).toBe('Approval revoked (unknown series 0905)');
  expect(value(unknown(null))).toBe('Needs approval (unknown series 0905)');
  ['rejected', 'revoked', null].forEach((s) => expect(tone(unknown(s))).toBe('no'));
  expect(seriesStatus({ ok: false, number: null, kind: null, message: 'The phone has no SIM card' })).toEqual(["Can't tell", 'no', 'The phone has no SIM card']);
});
