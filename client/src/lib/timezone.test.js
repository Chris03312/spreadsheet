import { setTimezone, officeInput, fromOfficeInput, officeHour } from './timezone';
import { clockTime, shortDate, sheetDate } from './format';

const at = new Date('2026-12-07T16:05:00Z');

test('times show in the office timezone, whatever the computer uses', () => {
  expect(clockTime(at)).toBe('00:05:00'); // Philippine time by default, and midnight is 00
  expect(shortDate(at)).toBe('12/8/2026');
  setTimezone('America/New_York');
  expect(clockTime(at)).toBe('11:05:00');
  expect(shortDate(at)).toBe('12/7/2026');
  expect(sheetDate('2026-12-07')).toBe('12/7/2026'); // a picked date is never moved
  setTimezone('Not/AZone');
  expect(clockTime(at)).toBe('11:05:00');
});

test('office times typed or picked become the right moment', () => {
  setTimezone('Asia/Manila');
  expect(officeInput(at)).toBe('2026-12-08T00:05');
  expect(fromOfficeInput('2026-12-08T00:05').toISOString()).toBe('2026-12-07T16:05:00.000Z');
  expect(officeHour(9, 1, at).toISOString()).toBe('2026-12-09T01:00:00.000Z');
  setTimezone('America/New_York');
  expect(fromOfficeInput('2026-03-08T01:30').toISOString()).toBe('2026-03-08T06:30:00.000Z'); // before the clocks change
  expect(fromOfficeInput('2026-03-08T03:30').toISOString()).toBe('2026-03-08T07:30:00.000Z'); // after
});
