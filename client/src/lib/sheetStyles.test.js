import { displayValue, cellLook, applyPatch, applyRemote, isOn, stepDecimals } from './sheetStyles';

test('number formats apply to numbers only', () => {
  expect(displayValue('1234.5', { extra: { ct: { fa: '#,##0.00' } } })).toBe('1,234.50');
  expect(displayValue('0.25', { extra: { ct: { fa: '0.00%' } } })).toBe('25.00%');
  expect(displayValue('09171234567', { extra: { ct: { fa: '#,##0' } } })).toBe('09171234567'); // phone stays text
  expect(displayValue('abc', { extra: { ct: { fa: '0.00' } } })).toBe('abc');
  expect(displayValue('12', null)).toBe('12');
});

test('cell look maps the stored style to Glide options', () => {
  expect(cellLook(null, true)).toEqual({ contentAlign: 'right' });
  const look = cellLook({ bold: true, color: '#f00', background: '#0f0', extra: { fs: 16, ht: 0, tb: 2 } }, false);
  expect(look.themeOverride).toEqual({ textDark: '#f00', bgCell: '#0f0', baseFontStyle: 'bold 16px' });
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
  expect(stepDecimals('General', 1)).toBe('0.0');
  expect(stepDecimals('yyyy-mm-dd', 1)).toBe('yyyy-mm-dd');
  expect(stepDecimals('@', 1)).toBe('@');
});
