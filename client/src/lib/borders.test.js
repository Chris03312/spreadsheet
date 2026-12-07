import { sharedLine, lineShares } from './borders';

test('a shared edge is one line: thicker, then solid, then darker', () => {
  const black3 = [3, '#000000', 0];
  const black2 = [2, '#000000', 0];
  const grey2 = [2, '#CCCCCC', 0];
  expect(sharedLine(null, null)).toBeNull();
  expect(sharedLine(grey2, null)).toBe(grey2);
  expect(sharedLine(null, grey2)).toBe(grey2);
  expect(sharedLine(grey2, black3)).toBe(black3);
  expect(sharedLine([3, '#CCCCCC', 0], black2)[0]).toBe(3);
  expect(sharedLine(black2, grey2)).toBe(black2);
  expect(sharedLine(grey2, black2)).toBe(black2);
  expect(sharedLine([2, '#000000', 1], grey2)).toBe(grey2);
});

test('the two cells together draw exactly the line width', () => {
  [1, 2, 3].forEach((w) => expect(lineShares([w, '#000000', 0]).reduce((a, b) => a + b)).toBe(w));
  expect(lineShares(null)).toEqual([0, 0]);
});
