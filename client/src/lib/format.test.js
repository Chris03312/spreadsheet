import { phoneKey, sheetDate, isoDate } from './format';

test('phone numbers match however they are written', () => {
  expect(phoneKey('09171234567')).toBe(phoneKey('+63 917 123 4567'));
  expect(phoneKey('9171234567')).toBe(phoneKey('639171234567'));
  expect(phoneKey('09171234567')).not.toBe(phoneKey('09171234568'));
  expect(phoneKey('1002')).toBe('1002');
  expect(phoneKey('')).toBe('');
});

test('wrap-up dates go in and out of the sheet format', () => {
  expect(sheetDate('2026-11-27')).toBe('11/27/2026');
  expect(isoDate('11/27/2026')).toBe('2026-11-27');
  expect(isoDate('1/5/2026')).toBe('2026-01-05');
  expect(sheetDate('')).toBe('');
  expect(isoDate('soon')).toBe('');
});
