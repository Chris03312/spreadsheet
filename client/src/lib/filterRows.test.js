import { lowerBound, toReal, toView, shownBetween } from './filterRows';

test('no filter: view rows are real rows', () => {
  expect(toReal(null, 7)).toBe(7);
  expect(toView(null, 7)).toBe(7);
  expect(shownBetween(null, 3, 8)).toEqual({ first: 3, count: 5 });
});

test('filtered: maps both ways and reports hidden rows', () => {
  const shown = [0, 4, 5, 6, 9, 20];
  expect(toReal(shown, 0)).toBe(0);
  expect(toReal(shown, 4)).toBe(9);
  expect(toReal(shown, 6)).toBe(-1);
  expect(toView(shown, 9)).toBe(4);
  expect(toView(shown, 7)).toBe(-1);
  expect(lowerBound(shown, 7)).toBe(4);
  // a merge over real rows 4..8 shows as view rows 1..3 (7 and 8 are hidden)
  expect(shownBetween(shown, 4, 9)).toEqual({ first: 1, count: 3 });
  expect(shownBetween(shown, 2, 5)).toEqual({ first: -1, count: 0 }); // its top row is hidden
});

test('sorted: rows out of order still map both ways', () => {
  const shown = [0, 9, 3, 4, 1];
  expect(toView(shown, 3)).toBe(2);
  expect(toView(shown, 1)).toBe(4);
  expect(toView(shown, 2)).toBe(-1);
  expect(shownBetween(shown, 3, 6)).toEqual({ first: 2, count: 2 }); // 3, 4 next to each other; 5 hidden
});
