import { displayValue, cellLook, applyPatch, applyRemote, isOn, stepDecimals, formatSample, NUMBER_FORMATS, CUSTOM_FORMATS } from './sheetStyles';

test('number formats apply to numbers only', () => {
  expect(displayValue('1234.5', { extra: { ct: { fa: '#,##0.00' } } })).toBe('1,234.50');
  expect(displayValue('0.25', { extra: { ct: { fa: '0.00%' } } })).toBe('25.00%');
  expect(displayValue('09171234567', { extra: { ct: { fa: '#,##0' } } })).toBe('09171234567'); // phone stays text
  expect(displayValue('abc', { extra: { ct: { fa: '0.00' } } })).toBe('abc');
  expect(displayValue('12', null)).toBe('12');
});

test('formats read numbers, dates and times saved as text', () => {
  const show = (v, fa) => displayValue(v, { extra: { ct: { fa } } });
  const fa = Object.fromEntries(NUMBER_FORMATS.flat().map((f) => [f.label, f.fa]));
  expect(show('1,000.12', fa.Currency)).toBe('₱1,000.12');
  expect(show('₱1,000.12', fa.Number)).toBe('1,000.12');
  expect(show('-1000.12', fa.Accounting)).toBe('₱ (1,000.12)');
  expect(show('(1,000.12)', fa.Financial)).toBe('(1,000.12)');
  expect(show('10.12%', fa.Percent)).toBe('10.12%');
  expect(show('1000.12', fa['Currency rounded'])).toBe('₱1,000');
  expect(show('1010', fa.Scientific)).toBe('1.01E+03');
  expect(show('2008-09-26', fa.Date)).toBe('9/26/2008');
  expect(show('9/26/08', 'yyyy-mm-dd')).toBe('2008-09-26');
  expect(show('15:59', fa.Time)).toBe('3:59:00 PM');
  expect(show('12:05 AM', 'hh:mm')).toBe('00:05');
  expect(show('9/26/2008 3:59 PM', fa['Date time'])).toBe('9/26/2008 15:59:00');
  expect(show('24:01:00', fa.Duration)).toBe('24:01:00');
  // Not numbers or dates: shown as they are.
  ['', '13/40/2026', '9171234567', '09171234567', 'abc'].forEach((v) => expect(show(v, fa.Date)).toBe(v));
  ['', '0917', '1,00', '(5', '9/26/2008'].forEach((v) => expect(show(v, fa.Number)).toBe(v));
});

test('every offered format works and fits what the server stores', () => {
  [...NUMBER_FORMATS.flat().map((f) => f.fa), ...Object.values(CUSTOM_FORMATS).flat()].forEach((f) => {
    expect(f.length).toBeLessThanOrEqual(60);
    expect(formatSample(f)).toBeTruthy();
  });
  expect(formatSample('quick')).toBeNull();
});

test('cell look maps the stored style to Glide options', () => {
  expect(cellLook(null, true)).toEqual({ contentAlign: 'right' });
  const look = cellLook({ bold: true, color: '#f00', background: '#0f0', extra: { fs: 16, ht: 0, tb: 2 } }, false);
  expect(look.themeOverride).toEqual({ textDark: '#f00', bgCell: '#0f0', baseFontStyle: 'bold 18px' });
  expect(look.contentAlign).toBe('center');
  expect(look.allowWrapping).toBe(true);
  // The "done" highlight wins over the fill.
  expect(cellLook({ background: '#0f0', highlighted: true }, false).themeOverride.bgCell).toBe('#d1fae5');
});

test('toolbar patches keep the rest of the style', () => {
  const s = applyPatch({ bold: true, color: '#f00', extra: { fs: 16 } }, { italic: true, extra: { un: 1 } });
  expect(s).toEqual({ bold: true, italic: true, color: '#f00', background: '', extra: { fs: 16, un: 1 } });
  expect(applyPatch(s, { extra: { fs: null, un: null } }).extra).toBeNull();
  expect(isOn(s, 'un')).toBe(true);
  expect(isOn(s, 'cl')).toBe(false);
});

test('live changes from others', () => {
  expect(applyRemote({ bold: true }, { remove: true })).toBeNull();
  expect(applyRemote({ bold: true }, { highlighted: true, highlightColor: '#ff0' })).toMatchObject({ bold: true, highlighted: true, highlight_color: '#ff0' });
  expect(applyRemote({ highlighted: true }, { bold: true, italic: false, color: '', background: '', extra: null })).toMatchObject({ bold: true, highlighted: true });
});

test('stepDecimals adds and removes decimal places', () => {
  expect(stepDecimals('#,##0.00', 1)).toBe('#,##0.000');
  expect(stepDecimals('#,##0.00', -1)).toBe('#,##0.0');
  expect(stepDecimals('#,##0.0', -1)).toBe('#,##0');
  expect(stepDecimals('#,##0', -1)).toBe('#,##0');
  expect(stepDecimals('0.00%', 1)).toBe('0.000%');
  expect(stepDecimals('"₱"#,##0.00', -1)).toBe('"₱"#,##0.0');
  expect(stepDecimals('#,##0.00;(#,##0.00)', 1)).toBe('#,##0.000;(#,##0.000)');
  expect(stepDecimals('0.00E+00', -1)).toBe('0.0E+00');
  expect(stepDecimals('General', 1)).toBe('0.0');
  expect(stepDecimals('yyyy-mm-dd', 1)).toBe('yyyy-mm-dd');
  expect(stepDecimals('@', 1)).toBe('@');
});
